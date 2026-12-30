// `POST /v1/units/batch` (M06, M08): файлаас машин, төхөөрөмжийг нэг дор бүртгэх. Бүгд эсвэл юу ч үгүй.
//
// Бүртгэлтэй машиныг таних дараалал: external_id → улсын дугаар → (хоёулаа байхгүй бол) нэр. Таньсан машины
// мэдээллийг өөрчлөхгүй, зөвхөн төхөөрөмжгүй бол суурилуулна: файлаа дахин оруулахад машин давхардаж, илүү төлбөр
// бодогдохгүй. `validate_only` нь яг ижил бичилтийг хийгээд буцаана (rollback): өөр байгууллагын танигчтай давхцсаныг
// (RLS-ээр харагдахгүй) урьдчилж мэдэх ганц арга.
import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { Principal } from '../auth/principal';
import { type BatchError, rejectBatch } from '../common/batch';
import { checkCustomFields } from '../common/custom-fields';
import { fieldDefsForWrite, UNIT_FIELDS } from '../common/field-defs.controller';
import type { TenantTx } from '../db/with-tenant';
import type { DeviceInput } from '../devices/install-device';
import { loadModels, modelProblem } from '../devices/models';
import { canonicalTags, tagKey } from './unit-tags';

export interface BatchUnit {
  name: string;
  external_id?: string | undefined;
  plate_number?: string | null | undefined;
  custom_fields?: Record<string, unknown> | undefined;
  group_ids?: string[] | undefined;
  tags?: string[] | undefined;
  device?: Omit<DeviceInput, 'replace'> | undefined;
}
export type BatchResult = 'created' | 'device_installed' | 'unchanged';
export interface BatchView {
  data: { result: BatchResult; id: string | null }[];
  /** Энэ багцаас өмнө байгууллагад нэмж болох байсан машины тоо. */
  units_left: number;
}

/** `validate_only`: бичилтийг буцаахын тулд transaction-аас шиднэ. */
export class DryRun extends Error {
  constructor(readonly view: BatchView) {
    super('validate_only');
  }
}

interface Match {
  n: number;
  id: string;
  external_id: string | null;
  by_ext: boolean;
  by_plate: boolean;
  archived: boolean;
  visible: boolean;
  device: string | null;
}

// Бичигдэх хэлбэр нь зөрсөн дугаар («1234 УБА», «1234-уба») нэг машин. Хоёр талыг сангийн ижил дүрмээр жиших.
const MATCH_SQL = `WITH i AS MATERIALIZED (
    SELECT n::int AS n, ext, upper(regexp_replace(plate, '[[:space:].-]+', '', 'g')) AS plate,
           lower(btrim(name)) AS name
      FROM unnest($3::text[], $4::text[], $5::text[]) WITH ORDINALITY AS t(ext, plate, name, n)
  ), u AS MATERIALIZED (
    SELECT id, external_id, status = 'deleted' AS archived,
           upper(regexp_replace(plate_number, '[[:space:].-]+', '', 'g')) AS plate, lower(btrim(name)) AS name
      FROM units WHERE tenant_id = $1 AND (status <> 'deleted' OR external_id = ANY($3::text[]))
  )
  SELECT i.n - 1 AS n, u.id::text AS id, u.external_id, u.archived, v.unit_id IS NOT NULL AS visible,
         COALESCE(u.external_id = i.ext, false) AS by_ext, COALESCE(u.plate = i.plate, false) AS by_plate,
         d.device_identifier AS device
    FROM i
    JOIN u ON u.external_id = i.ext
           OR (NOT u.archived AND (u.plate = i.plate OR (i.ext IS NULL AND i.plate IS NULL AND u.name = i.name)))
    LEFT JOIN app.visible_unit_ids($2) v ON v.unit_id = u.id
    LEFT JOIN devices d ON d.tenant_id = $1 AND d.unit_id = u.id AND d.removed_at IS NULL
   ORDER BY i.n, u.id`;

const ALLOWED_GROUPS_SQL = `WITH RECURSIVE allowed AS (
    SELECT ug.group_id AS id FROM user_unit_groups ug WHERE ug.tenant_id = $1 AND ug.user_id = $2
    UNION
    SELECT c.id FROM unit_groups c JOIN allowed a ON c.parent_id = a.id WHERE c.tenant_id = $1
  )
  SELECT g.id::text AS id FROM unit_groups g
   WHERE g.tenant_id = $1 AND g.id = ANY($3::uuid[]) AND ($4::boolean OR g.id IN (SELECT id FROM allowed))`;

// tg_units_enforce_limit-тэй ижил түгжээ: үлдсэн тоо бичих хүртэл өөрчлөгдөхгүй.
const LIMIT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('units_limit:' || $1::text, 0))`;
const LEFT_SQL = `SELECT GREATEST(t.unit_limit - (SELECT count(*) FROM units u
                          WHERE u.tenant_id = t.id AND u.status <> 'deleted'), 0)::int AS units_left
    FROM tenants t WHERE t.id = $1`;

// Төхөөрөмжийн registry trigger-ийн түгжээний дараалалтай ижил: эхлээд машин.
const LOCK_UNITS_SQL = `SELECT 1 FROM units WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR NO KEY UPDATE`;

const INSERT_UNITS_SQL = `INSERT INTO units (id, tenant_id, external_id, name, plate_number, vin, type, icon, color,
                     ignition_sensor, make, model, year, fuel_type, capacity_kg, custom_fields, stop_min_minutes, stop_speed_kmh, tags)
  SELECT r.id, $1, r.external_id, r.name, r.plate_number, r.vin, COALESCE(r.type, 'car'), r.icon, r.color,
         COALESCE(r.ignition_sensor, 'connected'), r.make, r.model, r.year, r.fuel_type, r.capacity_kg, r.custom_fields,
         COALESCE(r.stop_min_minutes, 5), COALESCE(r.stop_speed_kmh, 3), COALESCE(r.tags, '{}')
    FROM jsonb_to_recordset($2::jsonb) AS r(id uuid, external_id text, name text, plate_number text, vin text,
         type text, icon text, color text, ignition_sensor text, make text, model text, year smallint,
         fuel_type text, capacity_kg integer, custom_fields jsonb, stop_min_minutes smallint, stop_speed_kmh smallint,
         tags text[])`;
const INSERT_MEMBERS_SQL = `INSERT INTO unit_group_members (tenant_id, unit_id, group_id)
  SELECT $1, u, g FROM unnest($2::uuid[], $3::uuid[]) AS t(u, g)`;
// Давхцсан мөрийг алгасаад буцаана: аль нь болохыг transaction-аа таслахгүйгээр мэднэ.
const INSERT_DEVICES_SQL = `INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, model, sim_phone,
                     sim_iccid, sim_operator, model_id)
  SELECT $1, r.unit_id, r.device_identifier, r.protocol, r.model, r.sim_phone, r.sim_iccid, r.sim_operator, r.model_id
    FROM jsonb_to_recordset($2::jsonb) AS r(unit_id uuid, device_identifier text, protocol text, model text,
         sim_phone text, sim_iccid text, sim_operator text, model_id text)
  ON CONFLICT DO NOTHING
  RETURNING device_identifier`;

const plateKey = (s: string | null | undefined): string | null => s?.replace(/[\s.-]+/g, '').toUpperCase() || null;

/** Мөрийг бүртгэлтэй машинтай тулгана: машин, `null` (шинэ) эсвэл алдаа. */
function pick(item: BatchUnit, found: readonly Match[]): Match | null | { field: string; message: string } {
  const ext = found.find((m) => m.by_ext);
  if (ext) {
    if (ext.archived) return { field: 'external_id', message: 'external_id: ийм кодтой машин архивт байна' };
    if (!ext.visible) return { field: 'external_id', message: 'external_id: танд харагдахгүй машинд бүртгэлтэй' };
    return ext;
  }
  const byPlate = found.filter((m) => m.by_plate);
  // Нэрээр зөвхөн өөрт харагдахыг таньна: нэр давтагдаж болно.
  const field = byPlate.length > 0 ? 'plate_number' : 'name';
  const same = byPlate.length > 0 ? byPlate : found.filter((m) => m.visible);
  const m = same[0];
  if (!m) return null;
  if (same.length > 1) return { field, message: `${field}: бүртгэлтэй хэд хэдэн машинтай таарлаа. Кодоор нь заана уу` };
  if (!m.visible) return { field, message: `${field}: танд харагдахгүй машинд бүртгэлтэй` };
  if (item.external_id && m.external_id) {
    return { field, message: `${field}: өөр кодтой (${m.external_id}) машинд бүртгэлтэй` };
  }
  return m;
}

export async function writeUnits(
  tx: TenantTx,
  p: Principal,
  items: readonly BatchUnit[],
  limitMessage: string,
  dryRun: boolean,
): Promise<BatchView> {
  const errors: BatchError[] = [];
  const fail = (index: number, field: string, message: string): void => {
    errors.push({ index, field, message });
  };

  const wanted = [...new Set(items.flatMap((b) => b.group_ids ?? []))];
  const allowed = new Set<string>();
  if (wanted.length > 0) {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('unit_groups:' || $1, 0))`, [p.tenantId]);
    const rows = await tx.query<{ id: string }>(ALLOWED_GROUPS_SQL, [
      p.tenantId,
      p.userId,
      wanted,
      p.unitAccess === 'all',
    ]);
    for (const g of rows) allowed.add(g.id);
  }
  // Модны түгжээний дараа: `POST /v1/units`-ийн (бүлэг → хязгаар) дараалалтай ижил, deadlock үүсэхгүй.
  await tx.query(LIMIT_LOCK_SQL, [p.tenantId]);
  const defs = items.some((b) => b.custom_fields) ? await fieldDefsForWrite(tx, p.tenantId, UNIT_FIELDS) : [];
  const models = await loadModels(
    tx,
    items.flatMap((b) => b.device?.model_id ?? []),
  );
  const matches = await tx.query<Match>(MATCH_SQL, [
    p.tenantId,
    p.userId,
    items.map((b) => b.external_id ?? null),
    // Зөвхөн тэмдэгтээс бүтсэн «дугаар» («-») хоорондоо таарахгүй.
    items.map((b) => (plateKey(b.plate_number) ? b.plate_number : null)),
    items.map((b) => b.name),
  ]);
  const found = new Map<number, Match[]>();
  for (const m of matches) found.set(m.n, [...(found.get(m.n) ?? []), m]);

  const seen = { plate: new Set<string>(), unit: new Set<string>(), device: new Set<string>(), sim: new Set<string>() };
  const twice = (kind: keyof typeof seen, value: string | null | undefined): boolean => {
    if (!value) return false;
    if (seen[kind].has(value)) return true;
    seen[kind].add(value);
    return false;
  };
  const plan = items.map((b, index) => {
    const groups = b.group_ids ?? [];
    if (groups.some((g) => !allowed.has(g))) fail(index, 'group_ids', 'group_ids: үл мэдэгдэх эсвэл эрхгүй бүлэг');
    const custom = checkCustomFields(defs, b.custom_fields ?? {});
    if ('errors' in custom) fail(index, 'custom_fields', custom.errors.join('; '));
    if (twice('plate', plateKey(b.plate_number))) fail(index, 'plate_number', 'plate_number: файлд давхардсан');
    const d = b.device;
    const model = d?.model_id === undefined ? undefined : models.get(d.model_id);
    if (d) {
      if (twice('device', d.device_identifier)) fail(index, 'device', 'device: IMEI файлд давхардсан');
      if (twice('sim', d.sim_iccid)) fail(index, 'device', 'device: SIM (ICCID) файлд давхардсан');
      const problem = d.model_id === undefined ? null : modelProblem(model, d.protocol);
      if (problem !== null) fail(index, 'device', `device: ${problem}`);
    }

    const m = pick(b, found.get(index) ?? []);
    if (m && 'message' in m) {
      fail(index, m.field, m.message);
      return null;
    }
    if (m && twice('unit', m.id)) fail(index, 'name', 'name: файлын өөр мөртэй ижил машин');
    if (m?.device && d && m.device !== d.device_identifier) {
      fail(index, 'device', `device: машинд өөр төхөөрөмж (${m.device}) суурилуулсан байна. Машины хуудаснаас солино уу`);
    }
    return {
      index,
      item: b,
      id: m?.id ?? randomUUID(),
      result: m ? (d && !m.device ? ('device_installed' as const) : ('unchanged' as const)) : ('created' as const),
      custom: 'errors' in custom ? {} : custom.set,
      protocol: d?.protocol ?? model?.protocol ?? '',
      modelName: d?.model ?? model?.name ?? null,
    };
  });
  rejectBatch(errors);
  const rows = plan.filter((r) => r !== null);

  const [slots] = await tx.query<{ units_left: number }>(LEFT_SQL, [p.tenantId]);
  const left = slots?.units_left ?? 0;
  let created = rows.filter((r) => r.result === 'created');
  if (created.length > left) {
    if (!dryRun) throw new ConflictException(limitMessage);
    // Шалгалтад хязгаарт багтахыг нь л туршина; хэтэрснийг дуудагч `units_left`-ээс мэднэ.
    created = created.slice(0, left);
  }
  const installed = rows.filter((r) => r.result === 'device_installed');
  if (installed.length > 0) await tx.query(LOCK_UNITS_SQL, [p.tenantId, installed.map((r) => r.id)]);
  if (created.length > 0) {
    const canonical = created.some((r) => r.item.tags?.length) ? await canonicalTags(tx, p.tenantId, []) : String;
    // Файл дотор ч нэг бичлэгтэй: эхэнд нь тааралдсанаар.
    const first = new Map<string, string>();
    const same = (tag: string): string => {
      const t = first.get(tagKey(tag)) ?? canonical(tag);
      first.set(tagKey(tag), t);
      return t;
    };
    const units = created.map((r) => ({
      ...r.item,
      id: r.id,
      custom_fields: r.custom,
      tags: r.item.tags?.map(same),
      device: undefined,
    }));
    await tx.query(INSERT_UNITS_SQL, [p.tenantId, JSON.stringify(units)]);
    const members = created.flatMap((r) => (r.item.group_ids ?? []).map((g) => [r.id, g] as const));
    if (members.length > 0) {
      await tx.query(INSERT_MEMBERS_SQL, [p.tenantId, members.map((m) => m[0]), members.map((m) => m[1])]);
    }
  }

  const devices = [...installed, ...created].flatMap((r) =>
    r.item.device
      ? [{ ...r.item.device, unit_id: r.id, protocol: r.protocol, model: r.modelName, index: r.index }]
      : [],
  );
  if (devices.length > 0) {
    const insert = async (list: readonly object[]): Promise<Set<string>> => {
      const ok = await tx.query<{ device_identifier: string }>(INSERT_DEVICES_SQL, [p.tenantId, JSON.stringify(list)]);
      return new Set(ok.map((d) => d.device_identifier));
    };
    const ok = await insert(devices);
    const missed = devices.filter((d) => !ok.has(d.device_identifier));
    if (missed.length > 0) {
      // SIM-гүйгээр орвол SIM нь давхцсан. Доорх алдаа бүх бичилтийг буцаана.
      const simOnly = await insert(missed.map((d) => ({ ...d, sim_iccid: undefined })));
      rejectBatch(
        missed.map((d) => ({
          index: d.index,
          field: 'device',
          message: simOnly.has(d.device_identifier)
            ? 'device: SIM (ICCID) өөр төхөөрөмжид бүртгэлтэй'
            : 'device: ийм IMEI-тэй төхөөрөмж өөр машинд суурилуулсан байна',
        })),
      );
    }
  }

  const view: BatchView = {
    data: rows.map((r) => ({ result: r.result, id: dryRun && r.result === 'created' ? null : r.id })),
    units_left: left,
  };
  if (dryRun) throw new DryRun(view);
  return view;
}
