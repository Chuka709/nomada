import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Res,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import type { SensorKind } from '../sensors/sensor';
import { RulePreview, type PreviewView } from './rule-preview';
import { CreateBody, PreviewBody, type RuleInput, type RuleLogic, ruleProblem, UpdateBody, Uuid } from './rule-schema';

// OpenAPI `listAlertRules` … `previewAlertRule` (M02, ADR-0019). Харах — `positions.view`, өөрчлөх, турших —
// `geofences.edit`. Бүлгээр хязгаарлагдсан хэрэглэгч: өөрт харагдах машин/бүлэгт хамаатай дүрмийг харна, зөвхөн хүрээ нь
// бүхэлдээ өөрт харагдах дүрмийг өөрчилнө.

export const MAX_ALERT_RULES = 200;

const COLS = `r.id::text AS id, r.name, r.severity, r.enabled, r.message, r.steps, r.version, r.match, r.conditions, r.schedule,
    r.min_duration_s, r.cooldown_s, r.all_units, r.created_at, r.updated_at,
    ARRAY(SELECT x.unit_id::text FROM alert_rule_units x JOIN units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id
           WHERE x.tenant_id = r.tenant_id AND x.rule_id = r.id AND u.status <> 'deleted' ORDER BY 1) AS unit_ids,
    ARRAY(SELECT x.group_id::text FROM alert_rule_unit_groups x
           WHERE x.tenant_id = r.tenant_id AND x.rule_id = r.id ORDER BY 1) AS group_ids,
    ARRAY(SELECT x.geofence_id::text FROM alert_rule_geofences x
           WHERE x.tenant_id = r.tenant_id AND x.rule_id = r.id ORDER BY 1) AS geofence_ids,
    ARRAY(SELECT x.group_id::text FROM alert_rule_geofence_groups x
           WHERE x.tenant_id = r.tenant_id AND x.rule_id = r.id ORDER BY 1) AS geofence_group_ids`;
const LIST_SQL = `SELECT ${COLS} FROM alert_rules r WHERE r.tenant_id = $1 AND r.archived_at IS NULL ORDER BY r.name, r.id`;
const GET_SQL = `SELECT ${COLS} FROM alert_rules r
   WHERE r.tenant_id = $1 AND r.id = $2::uuid AND r.archived_at IS NULL FOR UPDATE OF r`;
const COUNT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('alert_rules:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM alert_rules WHERE tenant_id = $1 AND archived_at IS NULL';
const COSTS_SQL = 'SELECT c.rule_id::text AS id, c.cost::int AS cost FROM app.alert_rule_costs($1) c';
const LOAD_SQL = `SELECT coalesce(sum(c.cost) FILTER (WHERE c.enabled), 0)::float8 AS cost, app.alert_rule_limit($1) AS "limit"
    FROM app.alert_rule_costs($1) c`;
const INSERT_SQL = `INSERT INTO alert_rules
    (tenant_id, name, severity, enabled, match, conditions, schedule, min_duration_s, cooldown_s, all_units,
     message, steps)
  VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12::text[]) RETURNING id::text AS id`;
const UPDATE_SQL = `UPDATE alert_rules SET name = $3, severity = $4, enabled = $5, match = $6, conditions = $7::jsonb,
    schedule = $8::jsonb, min_duration_s = $9, cooldown_s = $10, all_units = $11, message = $12, steps = $13::text[],
    version = version + 1
   WHERE tenant_id = $1 AND id = $2::uuid`;
const ARCHIVE_SQL = `UPDATE alert_rules SET archived_at = now(), enabled = false, version = version + 1
   WHERE tenant_id = $1 AND id = $2::uuid`;
const VERSION_SQL = `INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, archived, rule)
  SELECT tenant_id, id, version, $3::uuid, $4, $5::jsonb FROM alert_rules WHERE tenant_id = $1 AND id = $2::uuid`;

// Холбоос: бүгдийг сольж бичнэ. INSERT … SELECT нь өөрийн tenant-ийн, байгаа мөрийг л авна — тоо зөрвөл 422.
const LINKS = [
  {
    clear: 'DELETE FROM alert_rule_units WHERE tenant_id = $1 AND rule_id = $2::uuid',
    add: `INSERT INTO alert_rule_units SELECT u.tenant_id, $2::uuid, u.id FROM units u
           WHERE u.tenant_id = $1 AND u.id = ANY($3::uuid[]) AND u.status <> 'deleted' RETURNING 1`,
    ids: (r: RuleLogic): string[] => r.scope.unit_ids,
    missing: 'Зарим машин олдсонгүй',
  },
  {
    clear: 'DELETE FROM alert_rule_unit_groups WHERE tenant_id = $1 AND rule_id = $2::uuid',
    add: `INSERT INTO alert_rule_unit_groups SELECT g.tenant_id, $2::uuid, g.id FROM unit_groups g
           WHERE g.tenant_id = $1 AND g.id = ANY($3::uuid[]) RETURNING 1`,
    ids: (r: RuleLogic): string[] => r.scope.group_ids,
    missing: 'Зарим машины бүлэг олдсонгүй',
  },
  {
    clear: 'DELETE FROM alert_rule_geofences WHERE tenant_id = $1 AND rule_id = $2::uuid',
    add: `INSERT INTO alert_rule_geofences SELECT g.tenant_id, $2::uuid, g.id FROM geofences g
           WHERE g.tenant_id = $1 AND g.id = ANY($3::uuid[]) RETURNING 1`,
    ids: (r: RuleLogic): string[] => zoneCondition(r)?.geofence_ids ?? [],
    missing: 'Зарим геозон олдсонгүй',
  },
  {
    clear: 'DELETE FROM alert_rule_geofence_groups WHERE tenant_id = $1 AND rule_id = $2::uuid',
    add: `INSERT INTO alert_rule_geofence_groups SELECT g.tenant_id, $2::uuid, g.id FROM geofence_groups g
           WHERE g.tenant_id = $1 AND g.id = ANY($3::uuid[]) RETURNING 1`,
    ids: (r: RuleLogic): string[] => zoneCondition(r)?.geofence_group_ids ?? [],
    missing: 'Зарим геозоны бүлэг олдсонгүй',
  },
] as const;

const VISIBLE_UNITS_SQL = 'SELECT v.unit_id::text AS id FROM app.visible_unit_ids($1) v WHERE v.unit_id = ANY($2::uuid[])';
const VISIBLE_GROUPS_SQL = `WITH RECURSIVE g AS (
    SELECT group_id AS id FROM user_unit_groups WHERE tenant_id = $1 AND user_id = $2
    UNION
    SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1
  ) SELECT id::text AS id FROM g WHERE id = ANY($3::uuid[])`;
const FOUND_GEOFENCES_SQL = `SELECT (SELECT count(*)::int FROM geofences WHERE tenant_id = $1 AND id = ANY($2::uuid[])) AS zones,
    (SELECT count(*)::int FROM geofence_groups WHERE tenant_id = $1 AND id = ANY($3::uuid[])) AS groups`;

// Дүрэм мэдрэгчийг нэрээр нь олдог тул ижил нэртэйг нэг мөр болгоно. Харагдах машинаас л.
const SENSORS_SQL = `SELECT mode() WITHIN GROUP (ORDER BY s.name) AS name, mode() WITHIN GROUP (ORDER BY s.kind) AS kind,
    array_agg(DISTINCT s.unit ORDER BY s.unit) AS units_of_measure, count(*)::int AS unit_count
    FROM app.visible_unit_ids($2) v
    JOIN units u ON u.tenant_id = $1 AND u.id = v.unit_id AND u.status <> 'deleted'
    JOIN unit_sensors s ON s.tenant_id = $1 AND s.unit_id = u.id
   GROUP BY lower(s.name) ORDER BY count(*) DESC, lower(s.name) LIMIT 500`;
export interface RuleSensorView {
  name: string;
  kind: SensorKind;
  units_of_measure: string[];
  unit_count: number;
}

type Condition = RuleLogic['conditions'][number];
type ZoneCondition = Extract<Condition, { type: 'geofence' }>;
const zoneCondition = (r: Pick<RuleLogic, 'conditions'>): ZoneCondition | undefined =>
  r.conditions.find((c) => c.type === 'geofence');

interface RuleRow extends Omit<RuleInput, 'scope'> {
  id: string;
  version: number;
  all_units: boolean;
  unit_ids: string[];
  group_ids: string[];
  geofence_ids: string[];
  geofence_group_ids: string[];
  created_at: Date;
  updated_at: Date;
}
export interface AlertRuleView extends RuleInput {
  id: string;
  version: number;
  can_edit: boolean;
  /** Ачаалал: машин × жин (app.alert_rule_costs). Дүрмийн зарим машин нь харагдахгүй хэрэглэгчид null. */
  cost: number | null;
  created_at: string;
  updated_at: string;
}
/** Асаалттай бүх дүрмийн ачаалал ба байгууллагын хязгаар. */
export interface RuleLoad {
  cost: number;
  limit: number;
}

/** Хадгалсан мөр → дүрэм: геозоны id нь зөвхөн холбоосын хүснэгтэд (нэг үнэн). */
const toRule = (r: RuleRow): RuleInput => ({
  name: r.name,
  severity: r.severity,
  enabled: r.enabled,
  message: r.message,
  steps: r.steps,
  match: r.match,
  conditions: r.conditions.map((c) =>
    c.type === 'geofence' ? { ...c, geofence_ids: r.geofence_ids, geofence_group_ids: r.geofence_group_ids } : c,
  ),
  scope: { all: r.all_units, unit_ids: r.unit_ids, group_ids: r.group_ids },
  schedule: r.schedule,
  min_duration_s: r.min_duration_s,
  cooldown_s: r.cooldown_s,
});
const storedConditions = (r: RuleLogic): string =>
  JSON.stringify(r.conditions.map((c) => (c.type === 'geofence' ? { type: c.type, state: c.state } : c)));
const values = (r: RuleInput): unknown[] => [
  r.name,
  r.severity,
  r.enabled,
  r.match,
  storedConditions(r),
  r.schedule === null ? null : JSON.stringify(r.schedule),
  r.min_duration_s,
  r.cooldown_s,
  r.scope.all,
  r.message,
  r.steps,
];

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function ruleId(raw: string): string {
  const r = Uuid.safeParse(raw);
  if (!r.success) throw new BadRequestException('rule_id: UUID биш');
  return r.data;
}
const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === '23505';

interface Visible {
  units: ReadonlySet<string>;
  groups: ReadonlySet<string>;
}
/** `null` — бүх машиныг харах хэрэглэгч. */
async function visibleTargets(tx: TenantTx, p: Principal, units: string[], groups: string[]): Promise<Visible | null> {
  if (p.unitAccess === 'all') return null;
  const u = await tx.query<{ id: string }>(VISIBLE_UNITS_SQL, [p.userId, units]);
  const g = await tx.query<{ id: string }>(VISIBLE_GROUPS_SQL, [p.tenantId, p.userId, groups]);
  return { units: new Set(u.map((x) => x.id)), groups: new Set(g.map((x) => x.id)) };
}

/** Хэрэглэгчид харагдах хэлбэр; түүнд огт хамаагүй дүрэм бол null. Далд машин, бүлгийн id-г гаргахгүй. */
function view(row: RuleRow, p: Principal, visible: Visible | null, costs: ReadonlyMap<string, number>): AlertRuleView | null {
  const rule = toRule(row);
  let whole = true;
  if (visible) {
    const { all, unit_ids, group_ids } = rule.scope;
    const seen = { unit_ids: unit_ids.filter((x) => visible.units.has(x)), group_ids: group_ids.filter((x) => visible.groups.has(x)) };
    whole = !all && seen.unit_ids.length === unit_ids.length && seen.group_ids.length === group_ids.length;
    if (!all && seen.unit_ids.length + seen.group_ids.length === 0) return null;
    rule.scope = { all, ...seen };
  }
  return {
    id: row.id,
    ...rule,
    version: row.version,
    can_edit: whole && p.permissions.includes('geofences.edit'),
    cost: whole ? (costs.get(row.id) ?? 0) : null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** Хязгаарлагдсан хэрэглэгч өөрт харагдахгүй машинд дүрэм тавихгүй. */
async function assertScope(tx: TenantTx, p: Principal, scope: RuleLogic['scope']): Promise<void> {
  if (p.unitAccess === 'all') return;
  if (scope.all) throw new UnprocessableEntityException('Танд бүх машинд дүрэм тавих эрх алга. Машин эсвэл бүлэг сонгоно уу');
  const v = await visibleTargets(tx, p, scope.unit_ids, scope.group_ids);
  if (v && (v.units.size !== scope.unit_ids.length || v.groups.size !== scope.group_ids.length)) {
    throw new UnprocessableEntityException('Зарим машин эсвэл бүлэг олдсонгүй');
  }
}

async function writeLinks(tx: TenantTx, tenantId: string, id: string, rule: RuleLogic): Promise<void> {
  for (const link of LINKS) {
    await tx.query(link.clear, [tenantId, id]);
    const ids = link.ids(rule);
    if (ids.length === 0) continue;
    const added = await tx.query(link.add, [tenantId, id, ids]);
    if (added.length !== ids.length) throw new UnprocessableEntityException(link.missing);
  }
}
const ruleCosts = async (tx: TenantTx, tenantId: string): Promise<Map<string, number>> =>
  new Map((await tx.query<{ id: string; cost: number }>(COSTS_SQL, [tenantId])).map((r) => [r.id, r.cost]));
async function ruleLoad(tx: TenantTx, tenantId: string): Promise<RuleLoad> {
  const [r] = await tx.query<RuleLoad>(LOAD_SQL, [tenantId]);
  if (!r) throw new Error('дүрмийн ачаалал хоосон');
  return r;
}
/** Ачааллыг хязгаараас давуулж нэмэгдүүлэхгүй. Аль хэдийн давсан бол (машин нэмэгдсэн) багасгах, унтраах нь болно. */
async function assertLoad(tx: TenantTx, p: Principal, before: number): Promise<void> {
  const now = await ruleLoad(tx, p.tenantId);
  if (now.cost <= before || now.cost <= now.limit) return;
  throw new ConflictException(
    p.unitAccess === 'all'
      ? `Дүрмийн ачаалал хязгаараас хэтэрнэ (${String(now.cost)}, хязгаар ${String(now.limit)}). Дүрмийн машин, геозоныг цөөлөх эсвэл хэрэггүй дүрмээ унтраана уу`
      : 'Дүрмийн ачаалал хязгаараас хэтэрнэ. Дүрмийн машин, геозоныг цөөлөх эсвэл хэрэггүй дүрмээ унтраана уу',
  );
}
const record = (tx: TenantTx, p: Principal, id: string, rule: RuleInput, archived = false): Promise<unknown> =>
  tx.query(VERSION_SQL, [p.tenantId, id, p.userId, archived, JSON.stringify(rule)]);

async function load(tx: TenantTx, p: Principal, id: string): Promise<{ row: RuleRow; view: AlertRuleView }> {
  const [row] = await tx.query<RuleRow>(GET_SQL, [p.tenantId, id]);
  if (!row) throw new NotFoundException();
  const v = view(row, p, await visibleTargets(tx, p, row.unit_ids, row.group_ids), await ruleCosts(tx, p.tenantId));
  if (!v) throw new NotFoundException();
  return { row, view: v };
}
export async function loadEditable(tx: TenantTx, p: Principal, id: string): Promise<RuleRow> {
  const r = await load(tx, p, id);
  if (!r.view.can_edit) throw new ForbiddenException('Энэ дүрэм танд харагдахгүй машинд ч хамаарна');
  return r.row;
}

/** Талбар тус бүрдээ зөв ч хослол нь утгагүй дүрэм. */
function sound<R extends RuleLogic>(rule: R): R {
  const problem = ruleProblem(rule);
  if (problem !== null) throw new UnprocessableEntityException(problem);
  return rule;
}

@NeedsModule('alerts')
@Controller('v1/alert-rules')
export class AlertRulesController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(RulePreview) private readonly previewer: RulePreview,
  ) {}

  private static edit(p: Principal): void {
    if (!p.permissions.includes('geofences.edit')) throw new ForbiddenException();
  }

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: AlertRuleView[]; load: RuleLoad | null }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    return this.db.withTenant(p.tenantId, async (tx) => {
      const rows = await tx.query<RuleRow>(LIST_SQL, [p.tenantId]);
      const visible = await visibleTargets(
        tx,
        p,
        rows.flatMap((r) => r.unit_ids),
        rows.flatMap((r) => r.group_ids),
      );
      const costs = await ruleCosts(tx, p.tenantId);
      return {
        data: rows.flatMap((r) => view(r, p, visible, costs) ?? []),
        // Байгууллагын нийт хэмжээг бүх машиныг хардаг хүнд л.
        load: visible ? null : await ruleLoad(tx, p.tenantId),
      };
    });
  }

  /** OpenAPI `listAlertRuleSensors`: дүрэмд сонгох мэдрэгчийн нэрс. */
  @SupportView()
  @Get('sensors')
  @Header('Cache-Control', 'no-store')
  async sensors(@CurrentPrincipal() p: Principal): Promise<{ data: RuleSensorView[] }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    return this.db.withTenant(p.tenantId, async (tx) => ({ data: await tx.query<RuleSensorView>(SENSORS_SQL, [p.tenantId, p.userId]) }));
  }

  @Post()
  @HttpCode(201)
  async create(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<AlertRuleView> {
    AlertRulesController.edit(p);
    const rule = sound(parse(CreateBody, body));
    return this.named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        await assertScope(tx, p, rule.scope);
        await tx.query(COUNT_LOCK_SQL, [p.tenantId]);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_ALERT_RULES) {
          throw new ConflictException(`Дүрэм ${String(MAX_ALERT_RULES)}-аас олон байж болохгүй`);
        }
        const before = rule.enabled ? (await ruleLoad(tx, p.tenantId)).cost : null;
        const [row] = await tx.query<{ id: string }>(INSERT_SQL, [p.tenantId, ...values(rule)]);
        if (!row) throw new Error('дүрэм үүссэнгүй');
        await writeLinks(tx, p.tenantId, row.id, rule);
        if (before !== null) await assertLoad(tx, p, before);
        await record(tx, p, row.id, rule);
        res.header('Location', `/v1/alert-rules/${row.id}`);
        return (await load(tx, p, row.id)).view;
      }),
    );
  }

  /** OpenAPI `previewAlertRule`: хадгалахгүйгээр сүүлийн 7 хоногийн түүхээр турших. */
  @Post('preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async preview(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<PreviewView> {
    AlertRulesController.edit(p);
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const rule = sound(parse(PreviewBody, body));
    return this.previewer.run(p, rule, async (tx) => {
      await assertScope(tx, p, rule.scope);
      const c = zoneCondition(rule);
      if (!c) return;
      const [n] = await tx.query<{ zones: number; groups: number }>(FOUND_GEOFENCES_SQL, [
        p.tenantId,
        c.geofence_ids,
        c.geofence_group_ids,
      ]);
      if (n?.zones !== c.geofence_ids.length || n.groups !== c.geofence_group_ids.length) {
        throw new UnprocessableEntityException('Зарим геозон олдсонгүй');
      }
    });
  }

  @Patch(':rule_id')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('rule_id') raw: string,
    @Body() body: unknown,
  ): Promise<AlertRuleView> {
    AlertRulesController.edit(p);
    const id = ruleId(raw);
    const { version, ...patch } = parse(UpdateBody, body);
    return this.named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        const heavier = patch.scope !== undefined || patch.conditions !== undefined || patch.enabled === true;
        if (heavier) await tx.query(COUNT_LOCK_SQL, [p.tenantId]);
        const row = await loadEditable(tx, p, id);
        if (row.version !== version) {
          throw new ConflictException('Дүрмийг өөр хүн өөрчилсөн байна. Хуудсыг шинэчлээд дахин оролдоно уу');
        }
        // JSON-д undefined байхгүй: ирсэн талбар бүр утгатай.
        const rule: RuleInput = sound({ ...toRule(row), ...(patch as Partial<RuleInput>) });
        if (patch.scope) await assertScope(tx, p, patch.scope);
        const before = heavier && rule.enabled ? (await ruleLoad(tx, p.tenantId)).cost : null;
        await tx.query(UPDATE_SQL, [p.tenantId, id, ...values(rule)]);
        if (patch.scope ?? patch.conditions) await writeLinks(tx, p.tenantId, id, rule);
        if (before !== null) await assertLoad(tx, p, before);
        await record(tx, p, id, rule);
        return (await load(tx, p, id)).view;
      }),
    );
  }

  /** Архивлана: өмнөх анхааруулгууд ямар дүрмээс гарсан нь хадгалагдана; бүлэг, геозоныг чөлөөлнө. */
  @Delete(':rule_id')
  @HttpCode(204)
  async archive(@CurrentPrincipal() p: Principal, @Param('rule_id') raw: string): Promise<void> {
    AlertRulesController.edit(p);
    const id = ruleId(raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      const row = await loadEditable(tx, p, id);
      await tx.query(ARCHIVE_SQL, [p.tenantId, id]);
      for (const link of LINKS) await tx.query(link.clear, [p.tenantId, id]);
      await record(tx, p, id, { ...toRule(row), enabled: false }, true);
    });
  }

  private async named<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Ийм нэртэй дүрэм байна');
      throw err;
    }
  }
}
