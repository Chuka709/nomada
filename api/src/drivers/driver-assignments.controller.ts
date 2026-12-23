import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { lockAssignments, need, parse, pathId, requireDriver } from './shared';

// OpenAPI `listDriverAssignments`, `assignDriver`, `endDriverAssignment` (M04): жолооч–машины оноолт ба түүх.
// Нэг жолооч нэг үед нэг машинд, нэг машин нэг жолоочтой; давхцвал сүүлд хийсэн нь хүчинтэй (app.assign_driver),
// өөрчлөлт бүр driver_assignment_log-д. Харагдах машины оноолт л харагдана, өөрчлөгдөнө.

/** Нөхөж бүртгэх хамгийн хол хугацаа. */
const MAX_BACK_DAYS = 90;

const LIST_SQL = `SELECT a.id::text AS id, a.started_at, a.ended_at, a.source, a.started_at::text AS started_ts,
         json_build_object('id', d.id, 'name', d.name,
           'phone', CASE WHEN d.id IN (SELECT driver_id FROM app.visible_driver_ids($2)) THEN d.phone END,
           'photo_id', d.photo_id) AS driver,
         json_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number) AS unit
    FROM driver_assignments a
    JOIN drivers d ON d.tenant_id = a.tenant_id AND d.id = a.driver_id
    JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
   WHERE a.tenant_id = $1
     AND a.unit_id IN (SELECT unit_id FROM app.visible_unit_ids($2))
     AND ($3::uuid IS NULL OR a.driver_id = $3)
     AND ($4::uuid IS NULL OR a.unit_id = $4)
     AND (NOT $5::boolean OR a.ended_at IS NULL)
     AND ($6::timestamptz IS NULL OR (a.started_at, a.id) < ($6::timestamptz, $7::uuid))
     AND ($8::uuid IS NULL OR a.id = $8)
   ORDER BY a.started_at DESC, a.id DESC
   LIMIT $9`;
const UNIT_SQL = 'SELECT 1 FROM app.visible_unit_ids($1) WHERE unit_id = $2::uuid';
// Шинэ оноолт дарах хуучнуудаас хэрэглэгчид харагдахгүй машинд хамаарах нь (устгасан машиныг тооцохгүй).
const HIDDEN_SQL = `SELECT 1 FROM driver_assignments a
    JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id AND u.status <> 'deleted'
   WHERE a.tenant_id = $1 AND a.driver_id = $3::uuid AND (a.ended_at IS NULL OR a.ended_at > COALESCE($4::timestamptz, now()))
     AND a.unit_id NOT IN (SELECT unit_id FROM app.visible_unit_ids($2))
   LIMIT 1`;
const ASSIGN_SQL = `SELECT app.assign_driver($1::uuid, $2::uuid, $3::timestamptz, $4::uuid, 'manual')::text AS id`;
const REPLACED_SQL = `SELECT json_build_object('id', d.id, 'name', d.name) AS driver,
         json_build_object('id', u.id, 'name', u.name) AS unit
    FROM driver_assignment_log l
    JOIN drivers d ON d.tenant_id = l.tenant_id AND d.id = l.driver_id
    JOIN units u ON u.tenant_id = l.tenant_id AND u.id = l.unit_id
   WHERE l.tenant_id = $1 AND l.action = 'replaced' AND l.replaced_by = $2::uuid
   ORDER BY l.id`;
const END_SQL = 'SELECT app.end_driver_assignment($1::uuid, $2::uuid) AS ended';

const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const ListQuery = z.object({
  driver_id: z.uuid({ error: 'driver_id: UUID биш' }).optional(),
  unit_id: z.uuid({ error: 'unit_id: UUID биш' }).optional(),
  current: flag.default(false),
  after: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
});
const AssignBody = z.strictObject({
  driver_id: z.uuid({ error: 'driver_id: UUID биш' }),
  unit_id: z.uuid({ error: 'unit_id: UUID биш' }),
  started_at: z.iso.datetime({ offset: true, error: 'started_at: ISO 8601' }).optional(),
});

interface Row {
  id: string;
  started_at: Date;
  ended_at: Date | null;
  source: 'manual' | 'app';
  started_ts: string;
  driver: { id: string; name: string; phone: string | null; photo_id: string | null };
  unit: { id: string; name: string; plate_number: string | null };
}
export interface AssignmentView extends Omit<Row, 'started_at' | 'ended_at' | 'started_ts'> {
  started_at: string;
  ended_at: string | null;
}
interface Named {
  id: string;
  name: string;
}
const view = (r: Row): AssignmentView => ({
  id: r.id,
  driver: r.driver,
  unit: r.unit,
  started_at: r.started_at.toISOString(),
  ended_at: r.ended_at?.toISOString() ?? null,
  source: r.source,
});

const Cursor = z.tuple([z.string().regex(/^\d{4}-\d\d-\d\d [\d:.+-]+$/), z.uuid()]);
const encodeCursor = (r: Row): string => Buffer.from(JSON.stringify([r.started_ts, r.id]), 'utf8').toString('base64url');
function decodeCursor(cursor: string): z.infer<typeof Cursor> {
  try {
    const r = Cursor.safeParse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    if (r.success && !Number.isNaN(Date.parse(r.data[0]))) return r.data;
  } catch {
    // доор
  }
  throw new BadRequestException('after: буруу cursor');
}

@Controller('v1/driver-assignments')
export class DriverAssignmentsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: AssignmentView[]; next_cursor: string | null }> {
    need(p, 'drivers.view');
    const q = parse(ListQuery, query);
    const after = q.after === undefined ? null : decodeCursor(q.after);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Row>(LIST_SQL, [
        p.tenantId,
        p.userId,
        q.driver_id ?? null,
        q.unit_id ?? null,
        q.current,
        after?.[0] ?? null,
        after?.[1] ?? null,
        null,
        q.limit + 1,
      ]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { data: page.map(view), next_cursor: rows.length > q.limit && last ? encodeCursor(last) : null };
  }

  @Post()
  @HttpCode(201)
  async assign(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
  ): Promise<AssignmentView & { replaced: { driver: Named; unit: Named }[] }> {
    need(p, 'drivers.manage');
    const b = parse(AssignBody, body);
    const started = b.started_at ?? null;
    if (started !== null) {
      const back = Date.now() - Date.parse(started);
      if (back < 0) throw new BadRequestException('started_at: ирээдүйн цаг байж болохгүй');
      if (back > MAX_BACK_DAYS * 86_400_000) {
        throw new BadRequestException(`started_at: ${String(MAX_BACK_DAYS)} хоногоос өмнөх байж болохгүй`);
      }
    }
    return this.db.withTenant(p.tenantId, async (tx) => {
      await lockAssignments(tx, p.tenantId);
      await requireDriver(tx, p, b.driver_id);
      if ((await tx.query(UNIT_SQL, [p.userId, b.unit_id])).length === 0) throw new NotFoundException();
      if ((await tx.query(HIDDEN_SQL, [p.tenantId, p.userId, b.driver_id, started])).length > 0) {
        throw new ConflictException('Жолооч танд харагдахгүй машинд оноогдсон байна');
      }
      const [made] = await tx
        .query<{ id: string }>(ASSIGN_SQL, [b.driver_id, b.unit_id, started, p.userId])
        .catch((err: unknown) => {
          if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'P0002') {
            throw new ConflictException('Ажлаас гарсан жолоочийг оноохгүй');
          }
          throw err;
        });
      if (!made) throw new Error('оноолт үүссэнгүй');
      const [row] = await tx.query<Row>(LIST_SQL, [
        p.tenantId, p.userId, null, null, false, null, null, made.id, 1,
      ]);
      if (!row) throw new Error('оноолт олдсонгүй');
      const replaced = await tx.query<{ driver: Named; unit: Named }>(REPLACED_SQL, [p.tenantId, made.id]);
      return { ...view(row), replaced };
    });
  }

  @Post(':assignment_id/end')
  @HttpCode(200)
  async end(@CurrentPrincipal() p: Principal, @Param('assignment_id') raw: string): Promise<AssignmentView> {
    need(p, 'drivers.manage');
    const id = pathId(raw);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const find = [p.tenantId, p.userId, null, null, false, null, null, id, 1];
      if ((await tx.query<Row>(LIST_SQL, find)).length === 0) throw new NotFoundException();
      const [r] = await tx.query<{ ended: boolean }>(END_SQL, [id, p.userId]);
      if (!r?.ended) throw new ConflictException('Оноолт аль хэдийн дууссан');
      const [row] = await tx.query<Row>(LIST_SQL, find);
      if (!row) throw new NotFoundException();
      return view(row);
    });
  }
}
