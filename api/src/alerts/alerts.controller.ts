import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { AllowApiKey, reads } from '../auth/api-key';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import type { SensorKind } from '../sensors/sensor';
import { Step, Uuid } from './rule-schema';

// OpenAPI `listAlerts` … `setAlertAssignee` (M02, ADR-0019 §6): анхааруулгын төв. Мөрийг stream бичнэ; энд харах
// (`positions.view`), хүлээн авах, хариуцуулах, тайлбар бичих (`geofences.edit`). Машин бүрийн эрхээр шүүнэ.

export const MAX_ACKNOWLEDGE = 200;
export const MAX_ACTIONS = 200;
export const COUNT_CAP = 100;
/** Маршрутын мэдэгдэлд дүрэм байхгүй. Гэрээнд `rule_id` заавал тул `null` биш, тэг UUID (нэмэлт өөрчлөлт хэвээр). */
const NO_RULE = '00000000-0000-0000-0000-000000000000';

const Instant = z.iso.datetime({ offset: true, error: 'цаг: ISO-8601 (UTC) байна' });
const ListQuery = z.strictObject({
  status: z.enum(['new', 'acknowledged', 'all'], { error: 'status: new | acknowledged | all' }).default('all'),
  severity: z.enum(['info', 'warning', 'critical'], { error: 'severity: info | warning | critical' }).optional(),
  unit_id: Uuid.optional(),
  rule_id: Uuid.optional(),
  from: Instant.optional(),
  to: Instant.optional(),
  assignee: z.enum(['me'], { error: 'assignee: me' }).optional(),
  after: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const GroupQuery = ListQuery.extend({
  // PostgreSQL «+08:00»-ийг эсрэгээр ойлгодог: зөвхөн нэр.
  timezone: z
    .string()
    .max(64)
    .regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/, 'timezone: IANA нэр байна')
    .optional(),
});
const AcknowledgeBody = z.strictObject({
  ids: z
    .array(Uuid)
    .min(1, 'ids: хоосон байна')
    .max(MAX_ACKNOWLEDGE, `ids: ${String(MAX_ACKNOWLEDGE)}-аас олон байж болохгүй`),
});
const CommentBody = z.strictObject({
  comment: z.string().trim().min(1, 'comment: хоосон байна').max(1000, 'comment: 1000 тэмдэгтээс урт байж болохгүй'),
});
const StepBody = z.strictObject({ step: Step, done: z.boolean() });
const AssigneeBody = z.strictObject({ user_id: Uuid.nullable() });

const PEOPLE = `JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
    LEFT JOIN users ack ON ack.tenant_id = a.tenant_id AND ack.id = a.acknowledged_by
    LEFT JOIN users asg ON asg.tenant_id = a.tenant_id AND asg.id = a.assignee_id`;
const FROM = `FROM alerts a
    JOIN app.visible_unit_ids($2) v ON v.unit_id = a.unit_id
    ${PEOPLE}`;
const COLS = `a.id::text AS id, a.rule_id::text AS rule_id, a.route_id::text AS route_id, a.rule_name, a.severity, a.started_at, a.fired_at, a.ended_at,
    a.latitude, a.longitude, a.max_speed_kmh, a.sensors, a.message, a.late, a.recompute_id IS NOT NULL AS recomputed, a.acknowledged_at,
    a.acknowledged_by::text AS ack_id, ack.display_name AS ack_name,
    a.assignee_id::text AS asg_id, asg.display_name AS asg_name,
    u.id::text AS unit_id, u.name AS unit_name, u.plate_number, u.type AS unit_type, u.icon, u.color`;
const WHERE = `a.tenant_id = $1 AND a.superseded_at IS NULL
     AND ($3 = 'all' OR (a.acknowledged_at IS NULL) = ($3 = 'new'))
     AND ($4::text IS NULL OR a.severity = $4)
     AND ($5::uuid IS NULL OR a.unit_id = $5)
     AND ($6::uuid IS NULL OR a.rule_id = $6)
     AND ($7::timestamptz IS NULL OR a.fired_at >= $7)
     AND ($8::timestamptz IS NULL OR a.fired_at < $8)
     AND (NOT $9::boolean OR a.assignee_id = $2)`;
const LIST_SQL = `SELECT ${COLS} ${FROM}
   WHERE ${WHERE}
     AND ($10::timestamptz IS NULL OR (a.fired_at, a.id) < ($10, $11::uuid))
   ORDER BY a.fired_at DESC, a.id DESC LIMIT $12`;
const ZONE_SQL = `SELECT coalesce((SELECT name FROM pg_timezone_names WHERE name = $2), timezone) AS zone FROM tenants WHERE id = $1`;
// Нэг машин, дүрэм, түвшин, өдөр — нэг бүлэг. Бүлэг өдрөөс хальдаггүй тул дараагийн хуудас cursor-ийн өдрөөс хойшхыг уншихгүй.
const GROUPS_SQL = `WITH hit AS (
    SELECT a.id, a.fired_at, a.unit_id, a.severity, a.acknowledged_at, coalesce(a.rule_id, a.id) AS rule,
           (a.fired_at AT TIME ZONE $13)::date AS day
      FROM alerts a JOIN app.visible_unit_ids($2) v ON v.unit_id = a.unit_id
     WHERE ${WHERE}
       AND ($10::timestamptz IS NULL
            OR a.fired_at < ((($10::timestamptz AT TIME ZONE $13)::date + 1)::timestamp AT TIME ZONE $13))
  ), g AS (
    SELECT (array_agg(id ORDER BY fired_at DESC, id DESC))[1] AS id, max(fired_at) AS last_at, min(fired_at) AS first_at,
           count(*)::int AS n, (count(*) FILTER (WHERE acknowledged_at IS NULL))::int AS fresh
      FROM hit GROUP BY unit_id, rule, severity, day
  ), page AS (
    SELECT * FROM g WHERE $10::timestamptz IS NULL OR (last_at, id) < ($10, $11::uuid)
     ORDER BY last_at DESC, id DESC LIMIT $12
  ) SELECT ${COLS}, page.first_at, page.n, page.fresh FROM page
    -- LIMIT 1: мөр бүрийг түлхүүрээр нь; үгүй бол бүх хуваалтыг дахин уншина.
    CROSS JOIN LATERAL (SELECT * FROM alerts x WHERE x.tenant_id = $1 AND x.id = page.id AND x.fired_at = page.last_at LIMIT 1) a
    ${PEOPLE}
   ORDER BY a.fired_at DESC, a.id DESC`;
const GET_SQL = `SELECT ${COLS}, a.rule_version, a.superseded_at, rv.rule, coalesce(r.steps, '{}') AS steps ${FROM}
    LEFT JOIN alert_rules r ON r.tenant_id = a.tenant_id AND r.id = a.rule_id
    LEFT JOIN alert_rule_versions rv ON rv.tenant_id = a.tenant_id AND rv.rule_id = a.rule_id AND rv.version = a.rule_version
   WHERE a.tenant_id = $1 AND a.id = $3::uuid`;
const ACTIONS_SQL = `SELECT x.id::text AS id, x.type, x.created_at, x.comment, x.step_done, x.user_id::text AS user_id,
      u.display_name AS user_name, x.assignee_id::text AS asg_id, g.display_name AS asg_name
    FROM alert_actions x
    JOIN users u ON u.tenant_id = x.tenant_id AND u.id = x.user_id
    LEFT JOIN users g ON g.tenant_id = x.tenant_id AND g.id = x.assignee_id
   WHERE x.tenant_id = $1 AND x.alert_id = $2::uuid ORDER BY x.created_at, x.id`;
// Дэлгэцийн тэмдэг: сүүлийн 24 цагийн, хараагүй, анхаарах шаардлагатай (мэдээлэл түвшний биш). Дахин тооцсон нь мэдэгддэггүй.
const COUNT_SQL = `SELECT count(*)::int AS n FROM (
    SELECT 1 FROM alerts a JOIN app.visible_unit_ids($2) v ON v.unit_id = a.unit_id
     WHERE a.tenant_id = $1 AND a.acknowledged_at IS NULL AND a.severity <> 'info'
       AND a.recompute_id IS NULL AND a.superseded_at IS NULL
       AND a.fired_at > now() - interval '24 hours'
     LIMIT ${String(COUNT_CAP)}) x`;
// Өөр хүн надад оноосон, түүнээс хойш би хүлээн аваагүй, тайлбар бичээгүй.
const ASSIGNED_SQL = `SELECT count(*)::int AS n FROM (
    SELECT 1 FROM alerts a JOIN app.visible_unit_ids($2) v ON v.unit_id = a.unit_id
      CROSS JOIN LATERAL (SELECT x.created_at, x.user_id FROM alert_actions x
                           WHERE x.tenant_id = $1 AND x.alert_id = a.id AND x.type = 'assigned'
                           ORDER BY x.created_at DESC, x.id DESC LIMIT 1) s
     WHERE a.tenant_id = $1 AND a.assignee_id = $2 AND a.superseded_at IS NULL AND s.user_id <> $2
       AND NOT EXISTS (SELECT 1 FROM alert_actions x
                        WHERE x.tenant_id = $1 AND x.alert_id = a.id AND x.user_id = $2
                          AND x.type IN ('acknowledged', 'commented') AND x.created_at >= s.created_at)
     LIMIT ${String(COUNT_CAP)}) x`;
const ACKNOWLEDGE_SQL = `WITH hit AS (
    UPDATE alerts a SET acknowledged_at = now(), acknowledged_by = $2
     WHERE a.tenant_id = $1 AND a.id = ANY($3::uuid[]) AND a.acknowledged_at IS NULL AND a.superseded_at IS NULL
       AND a.unit_id IN (SELECT v.unit_id FROM app.visible_unit_ids($2) v)
    RETURNING a.id, a.started_at
  ), log AS (
    INSERT INTO alert_actions (tenant_id, alert_id, alert_started_at, type, user_id)
      SELECT $1, id, started_at, 'acknowledged', $2 FROM hit
  ) SELECT id::text AS id FROM hit`;
const LOCK_SQL = `SELECT a.started_at, a.unit_id::text AS unit_id, a.assignee_id::text AS assignee_id,
      (SELECT count(*)::int FROM alert_actions x WHERE x.tenant_id = a.tenant_id AND x.alert_id = a.id) AS actions
    FROM alerts a
   WHERE a.tenant_id = $1 AND a.id = $3::uuid AND a.superseded_at IS NULL AND a.unit_id IN (SELECT v.unit_id FROM app.visible_unit_ids($2) v)
     FOR UPDATE OF a`;
const ACTION_SQL = `INSERT INTO alert_actions (tenant_id, alert_id, alert_started_at, type, user_id, assignee_id, comment, step_done)
  VALUES ($1, $2::uuid, $3, $4, $5::uuid, $6::uuid, $7, $8)`;
const ASSIGN_SQL = 'UPDATE alerts SET assignee_id = $4::uuid WHERE tenant_id = $1 AND id = $2::uuid AND started_at = $3';
// Тухайн машиныг харж чадах идэвхтэй хүмүүс (app.visible_unit_ids-тэй ижил дүрэм, машинаас нь эхэлж).
const ASSIGNEES_SQL = `WITH RECURSIVE g AS (
    SELECT group_id AS id FROM unit_group_members WHERE tenant_id = $1 AND unit_id = $2::uuid
    UNION
    SELECT ug.parent_id FROM unit_groups ug JOIN g ON ug.id = g.id WHERE ug.tenant_id = $1 AND ug.parent_id IS NOT NULL
  )
  SELECT u.id::text AS id, u.display_name AS name FROM users u
   WHERE u.tenant_id = $1 AND u.status = 'active' AND u.kind = 'staff'
     AND EXISTS (SELECT 1 FROM role_permissions rp
                  WHERE rp.tenant_id = $1 AND rp.role_id = u.role_id AND rp.permission = 'positions.view')
     AND (u.unit_access = 'all' OR EXISTS (SELECT 1 FROM user_unit_groups x JOIN g ON g.id = x.group_id
                                            WHERE x.tenant_id = $1 AND x.user_id = u.id))
   ORDER BY u.display_name, u.id LIMIT 500`;

// Хэнд, ямар сувгаар мэдэгдсэн. Хариу арга хэмжээ авдаггүй хэрэглэгч зөвхөн өөрийнхөө мөрийг харна.
const DELIVERIES_SQL = `SELECT d.channel, d.status, d.fallback, d.error, coalesce(d.finished_at, d.created_at) AS at,
      coalesce(u.display_name, w.name) AS recipient
    FROM alert_deliveries d
    LEFT JOIN users u ON u.tenant_id = d.tenant_id AND u.id = d.user_id
    LEFT JOIN webhooks w ON w.tenant_id = d.tenant_id AND w.id = d.webhook_id
   WHERE d.tenant_id = $1 AND d.alert_id = $2::uuid AND d.event = 'triggered' AND ($3 OR d.user_id = $4)
   ORDER BY d.created_at, d.id LIMIT 100`;

/** `alerts.sensors`: мэдэгдэх мөчийн нэр, нэгж, хязгаар ба хамгийн их хазайсан утга (stream бичнэ). */
interface AlertSensor {
  name: string;
  kind: SensorKind;
  unit: string;
  op: 'above' | 'below';
  limit: number;
  value: number;
}
interface GroupRow extends AlertRow {
  first_at: Date;
  n: number;
  fresh: number;
}
interface AlertGroup {
  latest: AlertView;
  count: number;
  new_count: number;
  first_at: string;
}
interface AlertRow {
  id: string;
  rule_id: string | null;
  route_id: string | null;
  rule_name: string;
  severity: string;
  started_at: Date;
  fired_at: Date;
  ended_at: Date | null;
  latitude: number | null;
  longitude: number | null;
  max_speed_kmh: number | null;
  sensors: AlertSensor[] | null;
  message: string | null;
  late: boolean;
  /** Дүрмийг өнгөрсөн хугацаанд дахин тооцоход үүссэн: хэнд ч мэдэгдээгүй. */
  recomputed: boolean;
  acknowledged_at: Date | null;
  ack_id: string | null;
  ack_name: string | null;
  asg_id: string | null;
  asg_name: string | null;
  unit_id: string;
  unit_name: string;
  plate_number: string | null;
  unit_type: string;
  icon: string | null;
  color: string | null;
}
interface DetailRow extends AlertRow {
  rule_version: number | null;
  superseded_at: Date | null;
  rule: { match?: unknown; conditions?: unknown } | null;
  steps: string[];
}
interface ActionRow {
  id: string;
  type: string;
  created_at: Date;
  comment: string | null;
  step_done: boolean | null;
  user_id: string;
  user_name: string;
  asg_id: string | null;
  asg_name: string | null;
}
interface DeliveryRow {
  channel: string;
  status: string;
  fallback: boolean;
  error: string | null;
  at: Date;
  recipient: string;
}
interface Person {
  id: string;
  name: string;
}
interface AlertView {
  id: string;
  rule_id: string;
  route_id: string | null;
  rule_name: string;
  severity: string;
  unit: { id: string; name: string; plate_number: string | null; type: string; icon: string | null; color: string | null };
  started_at: string;
  fired_at: string;
  ended_at: string | null;
  location: { lat: number; lon: number } | null;
  max_speed_kmh: number | null;
  sensors: AlertSensor[];
  message: string | null;
  late: boolean;
  /** Дүрмийг өнгөрсөн хугацаанд дахин тооцоход үүссэн: хэнд ч мэдэгдээгүй. */
  recomputed: boolean;
  acknowledged_at: string | null;
  acknowledged_by: Person | null;
  assignee: Person | null;
}
interface AlertDetail extends AlertView {
  rule_version: number;
  superseded_at: string | null;
  match: unknown;
  conditions: unknown;
  can_act: boolean;
  /** Дүрмийн одоогийн алхмууд, дараа нь хасагдсан ч хийсэн гэж тэмдэглэснүүд. */
  steps: { text: string; done: { at: string; user: Person } | null }[];
  deliveries: (Omit<DeliveryRow, 'at'> & { at: string })[];
  actions: {
    id: string;
    type: string;
    at: string;
    user: Person;
    assignee: Person | null;
    comment: string | null;
    step_done: boolean | null;
  }[];
}

const person = (id: string | null, name: string | null): Person | null => (id === null ? null : { id, name: name ?? '' });
const view = (r: AlertRow): AlertView => ({
  id: r.id,
  rule_id: r.rule_id ?? NO_RULE,
  route_id: r.route_id,
  rule_name: r.rule_name,
  severity: r.severity,
  unit: {
    id: r.unit_id,
    name: r.unit_name,
    plate_number: r.plate_number,
    type: r.unit_type,
    icon: r.icon,
    color: r.color,
  },
  started_at: r.started_at.toISOString(),
  fired_at: r.fired_at.toISOString(),
  ended_at: r.ended_at?.toISOString() ?? null,
  location: r.latitude === null || r.longitude === null ? null : { lat: r.latitude, lon: r.longitude },
  max_speed_kmh: r.max_speed_kmh === null ? null : Math.round(r.max_speed_kmh * 10) / 10,
  sensors: r.sensors ?? [],
  message: r.message,
  late: r.late,
  recomputed: r.recomputed,
  acknowledged_at: r.acknowledged_at?.toISOString() ?? null,
  acknowledged_by: person(r.ack_id, r.ack_name),
  assignee: person(r.asg_id, r.asg_name),
});

const canAct = (p: Principal): boolean => p.permissions.includes('geofences.edit');
function assertRead(p: Principal): void {
  if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
}
function assertAct(p: Principal): void {
  assertRead(p);
  if (!canAct(p)) throw new ForbiddenException();
}
function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function alertId(raw: string): string {
  const r = Uuid.safeParse(raw);
  if (!r.success) throw new BadRequestException('alert_id: UUID биш');
  return r.data;
}

/** `WHERE`-ийн $1–$9, хуудасны $10–$12. */
const filters = (p: Principal, q: z.infer<typeof ListQuery>): unknown[] => [
  p.tenantId,
  p.userId,
  q.status,
  q.severity ?? null,
  q.unit_id ?? null,
  q.rule_id ?? null,
  q.from ?? null,
  q.to ?? null,
  q.assignee === 'me',
  ...(q.after === undefined ? [null, null] : decodeCursor(q.after)),
  q.limit + 1,
];
const encodeCursor = (r: AlertRow): string =>
  Buffer.from(JSON.stringify([r.fired_at.toISOString(), r.id]), 'utf8').toString('base64url');
function decodeCursor(cursor: string): [string, string] {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const r = z.tuple([z.iso.datetime(), Uuid]).safeParse(v);
    if (r.success) return r.data;
  } catch {
    // доор
  }
  throw new BadRequestException('after: буруу cursor');
}

/** Алхам бүрийн сүүлийн тэмдэглэгээ. `actions` цагийн дарааллаар. */
function steps(current: readonly string[], actions: readonly ActionRow[]): AlertDetail['steps'] {
  const done = new Map<string, { at: string; user: Person }>();
  for (const a of actions) {
    if (a.step_done === null || a.comment === null) continue;
    if (a.step_done) done.set(a.comment, { at: a.created_at.toISOString(), user: { id: a.user_id, name: a.user_name } });
    else done.delete(a.comment);
  }
  return [...new Set([...current, ...done.keys()])].map((text) => ({ text, done: done.get(text) ?? null }));
}

async function detail(tx: TenantTx, p: Principal, id: string): Promise<AlertDetail> {
  const [row] = await tx.query<DetailRow>(GET_SQL, [p.tenantId, p.userId, id]);
  if (!row) throw new NotFoundException();
  const actions = await tx.query<ActionRow>(ACTIONS_SQL, [p.tenantId, id]);
  const deliveries = await tx.query<DeliveryRow>(DELIVERIES_SQL, [p.tenantId, id, canAct(p), p.userId]);
  return {
    ...view(row),
    rule_version: row.rule_version ?? 0,
    superseded_at: row.superseded_at?.toISOString() ?? null,
    match: row.rule?.match ?? 'all',
    conditions: row.rule?.conditions ?? [],
    can_act: canAct(p) && row.superseded_at === null,
    steps: steps(row.steps, actions),
    deliveries: deliveries.map((d) => ({ ...d, at: d.at.toISOString() })),
    actions: actions.map((x) => ({
      id: x.id,
      type: x.type,
      at: x.created_at.toISOString(),
      user: { id: x.user_id, name: x.user_name },
      assignee: person(x.asg_id, x.asg_name),
      comment: x.comment,
      step_done: x.step_done,
    })),
  };
}

interface Locked {
  started_at: Date;
  unit_id: string;
  assignee_id: string | null;
  actions: number;
}
/** Мөрийг түгжинэ: тайлбарын тоо, хариуцагч зэрэг бичилтэд зөрөхгүй. */
async function lock(tx: TenantTx, p: Principal, id: string): Promise<Locked> {
  const [row] = await tx.query<Locked>(LOCK_SQL, [p.tenantId, p.userId, id]);
  if (!row) throw new NotFoundException();
  return row;
}
function assertRoom(a: Locked): void {
  if (a.actions >= MAX_ACTIONS) {
    throw new ConflictException(`Нэг анхааруулгад ${String(MAX_ACTIONS)}-аас олон тэмдэглэл хийж болохгүй`);
  }
}

@NeedsModule('alerts')
@Controller('v1/alerts')
export class AlertsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @SupportView()
  @Get()
  @AllowApiKey('events:read', reads('alerts', (a: AlertView) => a.unit.id))
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: AlertView[]; next_cursor: string | null }> {
    assertRead(p);
    const q = parse(ListQuery, query);
    const params = filters(p, q);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<AlertRow>(LIST_SQL, params));
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { data: page.map(view), next_cursor: rows.length > q.limit && last ? encodeCursor(last) : null };
  }

  /** Нэг машин, дүрэм, түвшин, өдрийн анхааруулгууд нэг мөр. Гишүүдийг нь жагсаалтаас ижил шүүлтүүрээр авна. */
  @SupportView()
  @Get('groups')
  @Header('Cache-Control', 'no-store')
  async groups(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: AlertGroup[]; next_cursor: string | null }> {
    assertRead(p);
    const { timezone, ...q } = parse(GroupQuery, query);
    const params = filters(p, q);
    const rows = await this.db.withTenant(p.tenantId, async (tx) => {
      const [z] = await tx.query<{ zone: string }>(ZONE_SQL, [p.tenantId, timezone ?? null]);
      return tx.query<GroupRow>(GROUPS_SQL, [...params, z?.zone ?? 'UTC']);
    });
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      data: page.map((r) => ({
        latest: view(r),
        count: r.n,
        new_count: r.fresh,
        first_at: r.first_at.toISOString(),
      })),
      next_cursor: rows.length > q.limit && last ? encodeCursor(last) : null,
    };
  }

  /** Дээд цэсний тэмдэг. `count`, `assigned` нь COUNT_CAP-д хүрвэл «99+». */
  @SupportView()
  @Get('count')
  @Header('Cache-Control', 'no-store')
  async count(@CurrentPrincipal() p: Principal): Promise<{ count: number; assigned: number }> {
    assertRead(p);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const [r] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId, p.userId]);
      const [mine] = await tx.query<{ n: number }>(ASSIGNED_SQL, [p.tenantId, p.userId]);
      return { count: r?.n ?? 0, assigned: mine?.n ?? 0 };
    });
  }

  /** Хэн нэгэн аль хэдийн хүлээн авсан, эсвэл харагдахгүй нь хариунд орохгүй. */
  @Post('acknowledge')
  @HttpCode(200)
  async acknowledge(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ acknowledged_ids: string[] }> {
    assertAct(p);
    const { ids } = parse(AcknowledgeBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const rows = await tx.query<{ id: string }>(ACKNOWLEDGE_SQL, [p.tenantId, p.userId, ids]);
      return { acknowledged_ids: rows.map((r) => r.id) };
    });
  }

  @SupportView()
  @Get(':alert_id')
  @AllowApiKey('events:read', reads('alerts', (a: AlertView) => a.unit.id))
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('alert_id') raw: string): Promise<AlertDetail> {
    assertRead(p);
    const id = alertId(raw);
    return this.db.withTenant(p.tenantId, (tx) => detail(tx, p, id));
  }

  @Post(':alert_id/comments')
  @HttpCode(201)
  async comment(
    @CurrentPrincipal() p: Principal,
    @Param('alert_id') raw: string,
    @Body() body: unknown,
  ): Promise<AlertDetail> {
    assertAct(p);
    const id = alertId(raw);
    const { comment } = parse(CommentBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const a = await lock(tx, p, id);
      assertRoom(a);
      await tx.query(ACTION_SQL, [p.tenantId, id, a.started_at, 'commented', p.userId, null, comment, null]);
      return detail(tx, p, id);
    });
  }

  /** Арга хэмжээний нэг алхмыг тэмдэглэх, болих. Аль хэдийн тийм бол түүхэнд дахин бичихгүй. */
  @Put(':alert_id/steps')
  async step(
    @CurrentPrincipal() p: Principal,
    @Param('alert_id') raw: string,
    @Body() body: unknown,
  ): Promise<AlertDetail> {
    assertAct(p);
    const id = alertId(raw);
    const { step, done } = parse(StepBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const a = await lock(tx, p, id);
      const now = await detail(tx, p, id);
      const found = now.steps.find((s) => s.text === step);
      if (!found) throw new UnprocessableEntityException('Энэ алхам дүрмийн жагсаалтад алга');
      if ((found.done !== null) === done) return now;
      assertRoom(a);
      await tx.query(ACTION_SQL, [p.tenantId, id, a.started_at, 'commented', p.userId, null, step, done]);
      return detail(tx, p, id);
    });
  }

  @SupportView()
  @Get(':alert_id/assignees')
  @Header('Cache-Control', 'no-store')
  async assignees(@CurrentPrincipal() p: Principal, @Param('alert_id') raw: string): Promise<{ data: Person[] }> {
    assertAct(p);
    const id = alertId(raw);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const a = await lock(tx, p, id);
      return { data: await tx.query<Person>(ASSIGNEES_SQL, [p.tenantId, a.unit_id]) };
    });
  }

  @Put(':alert_id/assignee')
  async assign(
    @CurrentPrincipal() p: Principal,
    @Param('alert_id') raw: string,
    @Body() body: unknown,
  ): Promise<AlertDetail> {
    assertAct(p);
    const id = alertId(raw);
    const { user_id: user } = parse(AssigneeBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const a = await lock(tx, p, id);
      if (a.assignee_id !== user) {
        assertRoom(a);
        if (user !== null) {
          const allowed = await tx.query<Person>(ASSIGNEES_SQL, [p.tenantId, a.unit_id]);
          if (!allowed.some((x) => x.id === user)) {
            throw new UnprocessableEntityException('Энэ хүн тухайн машиныг харах эрхгүй эсвэл идэвхгүй байна');
          }
        }
        await tx.query(ASSIGN_SQL, [p.tenantId, id, a.started_at, user]);
        const type = user === null ? 'unassigned' : 'assigned';
        await tx.query(ACTION_SQL, [p.tenantId, id, a.started_at, type, p.userId, user, null, null]);
      }
      return detail(tx, p, id);
    });
  }
}
