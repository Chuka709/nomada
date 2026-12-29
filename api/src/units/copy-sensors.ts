import { BadRequestException } from '@nestjs/common';
import type { TenantTx } from '../db/with-tenant';
import { type Calibration, MAX_SENSORS, type SensorKind, type Source } from '../sensors/sensor';

// Мэдрэгч хуулах (ADR-0025 §7): хүлээн авагчийн ижил нэртэй мэдрэгчийг засна, байхгүй бол нэмнэ; бусдыг нь хөндөхгүй.
// Савны хүснэгт машин бүрд өөр. Төрөл, параметр, нэгж, хүснэгт хамтдаа нэг утга болдог тул хүснэгтийг хуулахгүй бол бүгд (мөн `show`) үлдэнэ:
// «512» гэсэн түүхий утга «512 л» болж харагдахгүй.

interface Sensor {
  id: string;
  unit_id: string;
  name: string;
  kind: SensorKind;
  unit: string;
  sources: Source[];
  only_ignition_on: boolean;
  calibrations: Calibration[];
  show: boolean;
  position: number;
}
type Part = 'kind' | 'unit' | 'sources' | 'only_ignition_on' | 'calibrations' | 'show';
const PARTS: readonly Part[] = ['kind', 'unit', 'sources', 'only_ignition_on', 'calibrations', 'show'];
type Settings = Pick<Sensor, Part>;
/** `field`: `sensors.<эх мэдрэгчийн id>`; `from` null бол шинээр нэмнэ, үгүй бол солигдох хэсгүүд. */
export interface SensorChange {
  field: string;
  from: Part[] | null;
}

const COLS = 'id::text AS id, unit_id::text AS unit_id, name, kind, unit, sources, only_ignition_on, calibrations, show, position';
// Машинууд түгжигдсэн (unit-copy.controller.ts), мэдрэгч засах API ч машинаа түгждэг: энэ хооронд өөрчлөгдөхгүй.
const LIST_SQL = `SELECT ${COLS} FROM unit_sensors WHERE tenant_id = $1 AND unit_id = ANY($2::uuid[]) ORDER BY position, created_at, id`;
const FIELDS = `kind text, unit text, sources jsonb, only_ignition_on boolean, calibrations jsonb, show boolean`;
const INSERT_SQL = `INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, unit, sources, only_ignition_on, calibrations, show, position)
  SELECT $1, x.unit_id, x.name, x.kind, x.unit, x.sources, x.only_ignition_on, x.calibrations, x.show, x.position
    FROM jsonb_to_recordset($2::jsonb) AS x (unit_id uuid, name text, position smallint, ${FIELDS})`;
const UPDATE_SQL = `UPDATE unit_sensors s SET kind = x.kind, unit = x.unit, sources = x.sources, only_ignition_on = x.only_ignition_on,
         calibrations = x.calibrations, show = x.show
    FROM jsonb_to_recordset($2::jsonb) AS x (id uuid, ${FIELDS})
   WHERE s.tenant_id = $1 AND s.id = x.id`;

/** Нэг хүсэлтийн машин × мэдрэгч: мөр бүр өөрчлөлтийн түүхэнд бичигддэг (~1 мс), тэр хугацаанд машинууд түгжээтэй. */
export const MAX_SENSOR_ROWS = 2_000;
/** Нэг асуулгын мөр: сангийн 5 секундийн хугацаанд багтана. */
const CHUNK = 500;

const hasTable = (s: Pick<Sensor, 'calibrations'>): boolean => s.calibrations.some((c) => c.table.length > 0);
const settings = (s: Settings): Settings => ({
  kind: s.kind, unit: s.unit, sources: s.sources, only_ignition_on: s.only_ignition_on, calibrations: s.calibrations, show: s.show,
});
/** jsonb түлхүүрийн дарааллаа өөрөө эрэмбэлдэг тул тогтмол дарааллаар харьцуулна. */
const text = (s: Settings, part: Part): string => {
  if (part === 'sources') return JSON.stringify(s.sources.map((x) => [x.param, x.factor]));
  if (part === 'calibrations') {
    return JSON.stringify(s.calibrations.map((c) => [c.valid_from, c.valid_min, c.valid_max, c.table.map((p) => [p.x, p.y])]));
  }
  return String(s[part]);
};

/** Хүлээн авагчид бичих тохиргоо. `now`-д хүчинтэй тохируулга л хуулагдана: эх машины сав солигдсон огноо бусдад хамаагүй. */
export function merged(from: Settings, to: Settings | null, calibration: boolean, now: number): Settings {
  const current = from.calibrations.findLast((c) => c.valid_from === null || Date.parse(c.valid_from) <= now) ?? from.calibrations[0];
  const next: Settings = { ...settings(from), calibrations: current ? [{ ...current, valid_from: null }] : [] };
  // Хүснэгтгүй мэдрэгчийн хүрээ (жишээ нь 5–40 В) машинаас хамаарахгүй.
  if (calibration || !(hasTable(from) || (to !== null && hasTable(to)))) return next;
  if (to) return { ...settings(to), only_ignition_on: from.only_ignition_on };
  // Хүснэгтийг нь оруулах хүртэл түүхий утга: нэгжгүй, самбарт харагдахгүй.
  return { ...next, unit: '', show: false, calibrations: [{ valid_from: null, valid_min: null, valid_max: null, table: [] }] };
}

/** Загварт хадгалах, хуулах мэдрэгч: машинаас үл хамаарна. `id` нь эх мэдрэгчийнх. */
export type PickedSensor = Settings & { id: string; name: string };

export async function pickSensors(tx: TenantTx, tenantId: string, sourceId: string, ids: readonly string[]): Promise<PickedSensor[]> {
  if (ids.length === 0) return [];
  const picked = (await tx.query<Sensor>(LIST_SQL, [tenantId, [sourceId]])).filter((s) => ids.includes(s.id));
  if (picked.length !== ids.length) throw new BadRequestException('sensor_ids: эх машинд байхгүй мэдрэгч байна');
  const now = Date.now();
  return picked.map((s) => ({ ...merged(s, null, true, now), id: s.id, name: s.name }));
}

export async function applySensors(
  tx: TenantTx,
  tenantId: string,
  picked: readonly PickedSensor[],
  targets: readonly { id: string; name: string }[],
  o: { calibration: boolean; write: boolean },
): Promise<Map<string, SensorChange[]>> {
  const out = new Map<string, SensorChange[]>();
  if (picked.length === 0) return out;
  const have = new Map<string, Sensor[]>();
  for (const s of await tx.query<Sensor>(LIST_SQL, [tenantId, targets.map((t) => t.id)])) {
    have.set(s.unit_id, [...(have.get(s.unit_id) ?? []), s]);
  }
  const now = Date.now();
  const inserts: (Settings & { unit_id: string; name: string; position: number })[] = [];
  const updates: (Settings & { id: string })[] = [];
  const full: string[] = [];
  for (const t of targets) {
    const mine = have.get(t.id) ?? [];
    const changes: SensorChange[] = [];
    let added = 0;
    for (const s of picked) {
      const old = mine.find((x) => x.name.toLowerCase() === s.name.toLowerCase()) ?? null;
      const next = merged(s, old, o.calibration, now);
      const field = `sensors.${s.id}`;
      if (!old) {
        added += 1;
        changes.push({ field, from: null });
        inserts.push({ ...next, unit_id: t.id, name: s.name, position: Math.min(999, (mine.at(-1)?.position ?? -1) + added) });
        continue;
      }
      const parts = PARTS.filter((k) => text(old, k) !== text(next, k));
      if (parts.length === 0) continue;
      changes.push({ field, from: parts });
      updates.push({ ...next, id: old.id });
    }
    if (mine.length + added > MAX_SENSORS) full.push(t.name);
    if (changes.length > 0) out.set(t.id, changes);
  }
  if (full.length > 0) {
    const more = full.length > 5 ? ` болон өөр ${String(full.length - 5)}` : '';
    throw new BadRequestException(`sensor_ids: ${full.slice(0, 5).join(', ')}${more} машинд ${String(MAX_SENSORS)}-аас олон мэдрэгч болно`);
  }
  if (!o.write) return out;
  for (let i = 0; i < inserts.length; i += CHUNK) await tx.query(INSERT_SQL, [tenantId, JSON.stringify(inserts.slice(i, i + CHUNK))]);
  for (let i = 0; i < updates.length; i += CHUNK) await tx.query(UPDATE_SQL, [tenantId, JSON.stringify(updates.slice(i, i + CHUNK))]);
  return out;
}
