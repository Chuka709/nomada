import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Inject,
  Logger,
  Query,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { ClickHouseStates } from './clickhouse-states';
import { StateStore, StateUnavailableError, type RawState } from './state-store';
import { toUnitState, type UnitState } from './unit-state';

/** Fastify-ийн reply-ийн хэрэгтэй хэсэг (fastify нь шууд хамаарал биш). */
interface ReplyHeaders {
  header(name: string, value: string): unknown;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Cursor: сүүлийн unit_id (base64url) — клиентэд тунгалаг биш ч утгагүй; keyset (OFFSET байхгүй).
const encodeCursor = (unitId: string): string => Buffer.from(unitId, 'utf8').toString('base64url');
function decodeCursor(cursor: string): string {
  const id = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!UUID.test(id)) throw new BadRequestException('after: буруу cursor');
  return id;
}

const ListQuery = z.object({
  group_id: z
    .string()
    .transform((v) => v.toLowerCase())
    .pipe(z.string().regex(UUID))
    .optional(),
  after: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

// ACL-ийн ганц тодорхойлолт (app.visible_unit_ids) + сонгосон бүлэг ба дэд бүлгүүд. Харах эрхгүй бүлэг,
// өөр tenant-ийн бүлэг → хоосон (байгаа эсэхийг задруулахгүй).
const PAGE_SQL = `WITH RECURSIVE g AS (
    SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = $3::uuid
    UNION
    SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1
  )
  SELECT v.unit_id::text AS id
    FROM app.visible_unit_ids($2) v
   WHERE ($3::uuid IS NULL OR EXISTS (
           SELECT 1 FROM unit_group_members m JOIN g ON g.id = m.group_id
            WHERE m.tenant_id = $1 AND m.unit_id = v.unit_id))
     AND ($4::uuid IS NULL OR v.unit_id > $4::uuid)
   ORDER BY v.unit_id
   LIMIT $5`;

@Controller('v1/states')
export class StatesController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(StateStore) private readonly store: StateStore,
    @Inject(ClickHouseStates) private readonly history: ClickHouseStates,
  ) {}

  private readonly log = new Logger(StatesController.name);

  /**
   * Valkey → унтарсан бол ClickHouse (docs/12: «Сүүлийн төлөв удаан (ClickHouse-аас)»). Хариуны
   * `X-State-Source` header нь эх сурвалжийг заана. Хоёулаа унтарсан бол 503.
   */
  private async states(tenantId: string, unitIds: readonly string[], res: ReplyHeaders): Promise<RawState[]> {
    try {
      const raw = await this.store.getMany(tenantId, unitIds);
      res.header('X-State-Source', 'valkey');
      return raw;
    } catch (err) {
      if (!(err instanceof StateUnavailableError)) throw err;
    }
    try {
      const raw = await this.history.getMany(tenantId, unitIds);
      res.header('X-State-Source', 'clickhouse');
      return raw;
    } catch (err) {
      if (err instanceof StateUnavailableError) {
        this.log.warn(`Valkey ба ClickHouse хоёулаа боломжгүй: ${(err.cause as Error | undefined)?.message ?? err.message}`);
        throw new ServiceUnavailableException();
      }
      throw err;
    }
  }

  /** OpenAPI `listStates`: хэрэглэгчийн харах эрхтэй машинуудын сүүлийн төлөв (газрын зургийн эхний төлөв). */
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ReplyHeaders,
  ): Promise<{ data: UnitState[]; next_cursor: string | null }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const parsed = ListQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const { group_id: groupId, after, limit } = parsed.data;
    const afterId = after === undefined ? null : decodeCursor(after);

    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<{ id: string }>(PAGE_SQL, [p.tenantId, p.userId, groupId ?? null, afterId, limit + 1]),
    );
    const page = rows.slice(0, limit).map((r) => r.id);
    const raw = await this.states(p.tenantId, page, res);
    const now = Date.now();
    const last = page.at(-1);
    return {
      data: page.map((id, i) => toUnitState(id, raw[i] ?? { pos: null, seenMs: null }, now)),
      next_cursor: rows.length > limit && last !== undefined ? encodeCursor(last) : null,
    };
  }
}
