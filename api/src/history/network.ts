// Сүлжээний мэдээлэл (ADR-0036): оператор, үе, дохио, нөхөж ирсэн эсэх. Мэдэхгүйг таахгүй: null.
// Түүхий утгыг SQL гаргаж (NETWORK_COLUMNS), нэр, үеийн текстийг энд тавина.
import type { TenantTx } from '../db/with-tenant';

/** Ердийнхөөс үүнээс илүү хоцорсон бол нөхөж ирсэн. Багцалж илгээдэг төхөөрөмжийг оруулахгүй хэмжээ. */
export const LATE_MS = 600_000;
/** Ердийн хоцролтыг сонгосон хугацаанаас өмнөх хэдэн хоногтой хамт бодох. */
const BASELINE_DAYS = 7;

export type Generation = '2g' | '3g' | '4g' | '5g';

/** Зөвхөн 2G модемтой загвар: төхөөрөмж төрлөө хэлдэггүй ч өөр сүлжээнд орох боломжгүй. */
const ONLY_2G = new Set(['teltonika-fmb010', 'teltonika-fmb120', 'teltonika-fmb920']);
/** AVL 237 нь сүлжээний төрөл. FMB640-ийн бүлэгт энэ дугаар хурдатгал мэдрэгч. */
const REPORTS_TYPE = new Set(['teltonika-fmc130']);

/** Монголын операторууд (MCC 428). Бусад улсынх кодоороо харагдана. */
const OPERATORS: Readonly<Record<string, string>> = {
  '42833': 'ONDO', '42888': 'Unitel', '42891': 'Skytel', '42898': 'G-Mobile', '42899': 'Mobicom',
};

export interface Operator {
  /** MCC + MNC. */
  code: string;
  name: string | null;
}
export const operatorOf = (code: number): Operator | null =>
  code <= 0 ? null : { code: String(code), name: OPERATORS[String(code)] ?? null };
export const generationOf = (n: number): Generation | null =>
  n === 2 || n === 3 || n === 4 || n === 5 ? `${n}g` : null;

export interface MessageNetwork {
  /** false — бичих үед сүлжээгүй байсан; null — төхөөрөмж хэлээгүй. */
  registered: boolean | null;
  operator: Operator | null;
  generation: Generation | null;
  signal_percent: number | null;
}
export const toNetwork = (r: { net_op: number; net_gen: number; net_sig: number }): MessageNetwork => {
  const registered = r.net_op === 0 ? false : r.net_op > 0 ? true : null;
  return {
    registered,
    operator: operatorOf(r.net_op),
    generation: registered === false ? null : generationOf(r.net_gen),
    signal_percent: r.net_sig < 0 ? null : r.net_sig,
  };
};

// Хугацаанд машинд байсан төхөөрөмжүүдийн загвар; санд байхгүй загварыг нэрээр нь («FMB010»).
const MODELS_SQL = `SELECT d.unit_id::text AS unit_id, array_agg(DISTINCT coalesce(d.model_id, lower(d.protocol || '-' || d.model), '')) AS models
    FROM devices d
   WHERE d.unit_id = ANY($1::uuid[]) AND d.installed_at < $3::timestamptz AND (d.removed_at IS NULL OR d.removed_at > $2::timestamptz)
   GROUP BY d.unit_id`;

/** Асуулгын параметр: үеийг нь загвараар мэдэх машинууд. ACL-ээр шүүсэн `units` өгнө. */
export async function networkModels(
  tx: TenantTx,
  units: readonly string[],
  from: number,
  to: number,
): Promise<Record<string, string>> {
  const rows = await tx.query<{ unit_id: string; models: string[] }>(MODELS_SQL, [
    units, new Date(from).toISOString(), new Date(to).toISOString(),
  ]);
  const all = (set: ReadonlySet<string>): string[] =>
    rows.filter((r) => r.models.length > 0 && r.models.every((m) => set.has(m))).map((r) => r.unit_id);
  return { ...unitParams('units_2g', all(ONLY_2G)), ...unitParams('units_type', all(REPORTS_TYPE)) };
}

// ClickHouse нэг параметрийг 128 KB-аас урт авдаггүй (≈2,900 uuid): жагсаалтыг хэсэглэж явуулаад SQL-д нийлүүлнэ.
const PART = 2000;
const PARTS = 3;
/** Нэг асуулгад багтах машин. */
export const MAX_UNIT_IDS = PART * PARTS;
/** `unit_id IN ${unitList('units')}`; утгыг нь `unitParams('units', ids)` өгнө. */
export const unitList = (name: string): string =>
  `arrayConcat(${Array.from({ length: PARTS }, (_, i) => `{${name}_${String(i)}:Array(UUID)}`).join(', ')})`;
/** Утгууд нь Postgres-ийн uuid. */
export function unitParams(name: string, ids: readonly string[]): Record<string, string> {
  if (ids.length > MAX_UNIT_IDS) throw new RangeError(`unitParams: ${String(ids.length)} > ${String(MAX_UNIT_IDS)}`);
  return Object.fromEntries(
    Array.from({ length: PARTS }, (_, i) => [
      `${name}_${String(i)}`, `[${ids.slice(i * PART, (i + 1) * PART).map((id) => `'${id}'`).join(',')}]`,
    ]),
  );
}

/** Машин бүрийн ердийн хоцролт, мс: `(bu, b)`. Параметр: tenant, units, from, to. */
export const BASELINE_SQL = `SELECT unit_id AS bu, if(abs(q) > ${String(LATE_MS)}, 0, q) AS b FROM (
    SELECT unit_id, quantileTDigest(0.05)(toUnixTimestamp64Milli(server_time) - toUnixTimestamp64Milli(device_time)) AS q
      FROM positions
     WHERE tenant_id = {tenant:UUID} AND unit_id IN ${unitList('units')}
       AND device_time >= fromUnixTimestamp64Milli({from:Int64}) - toIntervalDay(${String(BASELINE_DAYS)})
       AND device_time < fromUnixTimestamp64Milli({to:Int64})
     GROUP BY unit_id)`;

// Teltonika-гийн 0 нь «сүлжээгүй»; MCC+MNC хэлбэргүй утга, бусад протоколын 0 нь мэдэгдэхгүй (-1).
const TOWER = `JSONExtractInt(params_str['network'], 'cellTowers', 1, 'mobileCountryCode') AS mcc,
    JSONExtractInt(params_str['network'], 'cellTowers', 1, 'mobileNetworkCode') AS mnc`;
/**
 * `positions`-ийн мөр → net_op (0 сүлжээгүй, -1 мэдэгдэхгүй), net_gen (0 мэдэгдэхгүй), net_sig (%, -1 мэдэгдэхгүй), net_late.
 * `b` нь `BASELINE_SQL`-ийн хоцролт. Параметр: units_2g, units_type.
 */
export const NETWORK_COLUMNS = `${TOWER},
    multiIf(protocol = 'teltonika' AND mapContains(params_int, 'operator'),
              if(params_int['operator'] = 0 OR params_int['operator'] BETWEEN 20000 AND 999999, params_int['operator'], -1),
            mcc BETWEEN 200 AND 999, if(mnc > 99, mcc * 1000 + mnc, mcc * 100 + mnc), -1) AS net_op,
    multiIf(unit_id IN ${unitList('units_2g')}, 2,
            unit_id IN ${unitList('units_type')} AND mapContains(params_int, 'io237'),
              transform(params_int['io237'], [0, 1, 2, 3, 4], [3, 2, 4, 4, 4], 0),
            transform(JSONExtractString(params_str['network'], 'radioType'), ['wcdma', 'umts', 'lte', 'nr'], [3, 3, 4, 5], 0)) AS net_gen,
    if(protocol = 'teltonika' AND mapContains(params_int, 'rssi') AND params_int['rssi'] BETWEEN 0 AND 5, params_int['rssi'] * 20, -1) AS net_sig,
    (net_op = 0 OR params_int['archive'] = 1
      OR toUnixTimestamp64Milli(server_time) - toUnixTimestamp64Milli(device_time) - b > ${String(LATE_MS)}) AS net_late`;
