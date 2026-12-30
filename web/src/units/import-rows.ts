// Хүснэгтийн мөр → машин, төхөөрөмж: баганыг нэрээр нь таньж, маягттай ижил дүрмээр шалгана. Эргэлзээтэйг таамаглахгүй.
import { t } from '@/i18n/t';
import { readDate } from '@/orders/import-rows';
import { type Cell, type Sheet, SheetError } from '@/orders/sheet';
import { buildTree, type Group } from './groups-api';
import type { DeviceBody, DeviceModel, UnitBody } from './import-api';
import { diffPayload, EMPTY, type FormValues, MAX_GROUPS, toPayload, UNIT_TYPES } from './unit-form';
import { addTags } from './tags';
import { type FieldDef, FUEL_LABEL } from './units-list';

type Col =
  | 'external_id'
  | 'name'
  | 'plate_number'
  | 'type'
  | 'make'
  | 'model'
  | 'year'
  | 'fuel_type'
  | 'capacity_t'
  | 'vin'
  | 'groups'
  | 'tags'
  | 'ignition_sensor'
  | 'imei'
  | 'device_model'
  | 'sim_phone'
  | 'sim_iccid'
  | 'sim_operator';
// i18n-raw: файлд бичсэн үг, дэлгэцийн хэлээс хамаарахгүй.
const NAMES: Record<Col, string[]> = {
  external_id: ['код', 'машины код', 'external_id'],
  name: ['нэр', 'машины нэр', 'машин', 'name'],
  plate_number: ['улсын дугаар', 'машины дугаар', 'дугаар', 'plate', 'plate number', 'plate_number'],
  type: ['төрөл', 'машины төрөл', 'type'],
  make: ['марк', 'машины марк', 'make'],
  model: ['загвар', 'машины загвар', 'model'],
  year: ['он', 'үйлдвэрлэсэн он', 'year'],
  fuel_type: ['түлш', 'түлшний төрөл', 'fuel', 'fuel_type'],
  capacity_t: ['даац', 'даац т', 'даац тн', 'даац тонн', 'даац тонноор', 'capacity t'],
  vin: ['арлын дугаар', 'аралын дугаар', 'vin'],
  groups: ['бүлэг', 'бүлгүүд', 'group'],
  tags: ['шошго', 'шошгууд', 'tag', 'tags'],
  ignition_sensor: ['асаалтын мэдрэгч', 'асаалт', 'ignition_sensor'],
  imei: ['imei', 'төхөөрөмжийн imei', 'төхөөрөмж', 'төхөөрөмжийн дугаар', 'device_identifier'],
  device_model: ['төхөөрөмжийн загвар', 'gps загвар', 'төхөөрөмжийн төрөл', 'протокол', 'device model', 'model_id'],
  sim_phone: ['sim дугаар', 'sim утас', 'sim утасны дугаар', 'сим дугаар', 'sim_phone'],
  sim_iccid: ['iccid', 'sim iccid', 'sim_iccid'],
  sim_operator: ['оператор', 'sim оператор', 'sim_operator'],
};
const PROTOCOLS = ['teltonika', 'gt06', 'h02', 'gps103', 'meitrack', 'ruptela', 'wialon', 'fifotrack'];

const norm = (c: Cell): string =>
  String(c ?? '')
    .toLowerCase()
    .replace(/[*(),:.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const squash = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const text = (c: Cell): string => String(c ?? '').trim();
const LOOKUP = new Map((Object.keys(NAMES) as Col[]).flatMap((k) => NAMES[k].map((n) => [n, k] as const)));

// i18n-raw
const YES = new Set(['тийм', 'байгаа', 'холбосон', 'yes', 'true', '1', '+']);
// i18n-raw
const NO = new Set(['үгүй', 'байхгүй', 'холбоогүй', 'no', 'false', '0', '-']);
const yesNo = (s: string): boolean | null => (YES.has(norm(s)) ? true : NO.has(norm(s)) ? false : null);

// i18n-raw: загвар файлын үг. Дэлгэцийн хэл дээрх нэрийг ч танина.
const MN_TYPES: Record<string, string> = {
  car: 'Суудлын',
  truck: 'Ачааны',
  bus: 'Автобус',
  special: 'Тусгай техник',
  trailer: 'Чиргүүл',
  motorcycle: 'Мотоцикл',
  other: 'Бусад',
};
// i18n-raw
const MN_FUELS: Record<string, string> = {
  gasoline: 'Бензин',
  diesel: 'Дизель',
  lpg: 'Шингэрүүлсэн хий',
  cng: 'Шахсан хий',
  electric: 'Цахилгаан',
  hybrid: 'Хайбрид',
  other: 'Бусад',
};
// i18n-raw
const TYPES = new Map(
  UNIT_TYPES.flatMap(([k, l]) =>
    [k, l, MN_TYPES[k] ?? k].map(norm).flatMap((x) => [[x, k] as const, [`${x} машин`, k] as const]),
  ),
);
const FUELS = new Map(
  Object.entries(FUEL_LABEL).flatMap(([k, l]) => [k, l, MN_FUELS[k] ?? k].map((x) => [norm(x), k] as const)),
);

/** Маягтын алдааны түлхүүр → баганын нэр. */
const LABEL: Record<string, string> = {
  name: t('Нэр'),
  plate_number: t('Улсын дугаар'),
  vin: t('Арлын дугаар'),
  make: t('Марк'),
  model: t('Загвар'),
  year: t('Он'),
  capacity_t: t('Даац'),
  groups: t('Бүлэг'),
};

export interface UnitImportRow {
  /** Excel дээрх мөрийн дугаар. */
  n: number;
  name: string;
  plate: string;
  /** Файлд бичсэн төрөл; хоосон бол шинэ машин «Суудлын» болно. */
  type: string;
  groups: string;
  imei: string;
  deviceModel: string;
  body: UnitBody | null;
  errors: string[];
}
export interface UnitImportRows {
  rows: UnitImportRow[];
  /** Танигдаагүй тул орохгүй багана. */
  ignored: string[];
}
export interface ImportContext {
  defs: readonly FieldDef[];
  groups: readonly Group[];
  models: readonly DeviceModel[];
}

/** Нэр эсвэл «Дээд / Дэд» зам → бүлэг. Ижил нэртэй хоёр бүлэг бол зам шаардана. */
function indexGroups(groups: readonly Group[]): (name: string) => string[] {
  const byKey = new Map<string, Set<string>>();
  const add = (key: string, id: string): void => {
    byKey.set(key, (byKey.get(key) ?? new Set()).add(id));
  };
  const path: string[] = [];
  for (const { group, depth } of buildTree([...groups])) {
    path.length = depth;
    path.push(norm(group.name));
    add(norm(group.name), group.id);
    if (depth > 0) add(squash(path.join('/')), group.id);
  }
  return (name) => {
    const ids = byKey.get(norm(name)) ?? (name.includes('/') ? byKey.get(squash(name)) : undefined);
    return [...(ids ?? [])];
  };
}

/** Урт дугаарыг Excel тоо болгож товчилбол (3.52E+14) сүүлийн орон алдагдана: таамаглахгүй. */
const rounded = (c: Cell): boolean =>
  (typeof c === 'number' && !Number.isSafeInteger(c)) || /^\d([.,]\d+)?e\+?\d+$/i.test(text(c));
const AS_TEXT = t('Excel тоог товчилсон байна. Баганыг «Text» хэлбэртэй болгоод дахин бичнэ үү');

function readDevice(
  get: (c: Col) => Cell,
  models: ReadonlyMap<string, string>,
  errors: string[],
): DeviceBody | undefined {
  const imei = text(get('imei')).replace(/\s/g, '');
  const model = text(get('device_model'));
  const phone = text(get('sim_phone')).replace(/[\s-]/g, '');
  const iccid = text(get('sim_iccid')).replace(/\s/g, '').toUpperCase();
  const operator = text(get('sim_operator'));
  if (!imei) {
    if (model || phone || iccid || operator) errors.push(t('Төхөөрөмжийн мэдээлэл байгаа ч IMEI алга'));
    return undefined;
  }
  if (rounded(get('imei'))) errors.push(`IMEI: ${AS_TEXT}`);
  // Тоон нүд эхний тэгээ алддаг: 15 оронтой IMEI-ээс богиныг таамаглаж нөхөхгүй.
  else if (typeof get('imei') === 'number' && imei.length > 10 && imei.length < 15) {
    errors.push(t('IMEI {0}: эхний 0 нь алдагдсан байж болзошгүй. Баганыг «Text» хэлбэртэй болгоно уу', imei));
  } else if (!/^[0-9A-Za-z_-]{4,32}$/.test(imei)) errors.push(t('IMEI буруу: {0}', imei));
  const id = models.get(squash(model));
  const protocol = PROTOCOLS.find((p) => p === model.toLowerCase());
  if (!model) errors.push(t('Төхөөрөмжийн загвар алга'));
  else if (id === undefined && !protocol) errors.push(t('Төхөөрөмжийн загвар танигдсангүй: {0}', model));
  if (phone && !/^\+?[0-9]{6,15}$/.test(phone)) errors.push(t('SIM дугаар буруу: {0}', phone));
  if (iccid) {
    if (rounded(get('sim_iccid'))) errors.push(`ICCID: ${AS_TEXT}`);
    else if (!/^89[0-9]{16,20}F?$/.test(iccid)) errors.push(t('ICCID буруу: {0}', iccid));
  }
  if (operator.length > 50) errors.push(t('Оператор 50 тэмдэгтээс ихгүй'));
  return {
    device_identifier: imei,
    ...(id !== undefined ? { model_id: id } : protocol ? { protocol } : {}),
    ...(phone ? { sim_phone: phone } : {}),
    ...(iccid ? { sim_iccid: iccid } : {}),
    ...(operator ? { sim_operator: operator } : {}),
  };
}

function customText(def: FieldDef, c: Cell, date1904: boolean, errors: string[]): string {
  const raw = text(c);
  if (raw === '') return '';
  if (def.type === 'boolean') {
    const v = yesNo(raw);
    if (v === null) errors.push(t('{0}: «Тийм» эсвэл «Үгүй» гэж бичнэ үү', def.label));
    return v === null ? '' : String(v);
  }
  if (def.type === 'date') return readDate(c, date1904) ?? raw;
  if (def.type === 'select') return def.options?.find((o) => norm(o) === norm(raw)) ?? raw;
  return raw;
}

export function toUnits(sheet: Sheet, { defs, groups, models }: ImportContext): UnitImportRows {
  const headAt = sheet.rows
    .slice(0, 20)
    .findIndex((r) => r.cells.some((c) => ['name', 'plate_number'].includes(LOOKUP.get(norm(c)) ?? '')));
  const head = sheet.rows[headAt];
  if (!head) throw new SheetError(t('«Нэр» эсвэл «Улсын дугаар» багана олдсонгүй. Загвар файлыг татаж үзнэ үү'));
  // Байгууллагын нэмэлт талбар үндсэн баганатай ижил нэртэй байж болно: үндсэн нь түрүүлнэ, хоёр дахь нь нэмэлт.
  const custom = new Map(defs.flatMap((d) => [[norm(d.key), d] as const, [norm(d.label), d] as const]));
  const cols = new Map<Col, number>();
  const customCols = new Map<FieldDef, number>();
  const ignored: string[] = [];
  head.cells.forEach((c, i) => {
    const k = LOOKUP.get(norm(c));
    const def = custom.get(norm(c));
    if (k && !cols.has(k)) cols.set(k, i);
    else if (def && !customCols.has(def)) customCols.set(def, i);
    else if (text(c)) ignored.push(text(c));
  });
  const usedDefs = [...customCols.keys()];
  const groupOf = indexGroups(groups);
  const modelIds = new Map(
    models.flatMap((m) => [m.id, m.name, `${m.vendor}${m.name}`].map((k) => [squash(k), m.id] as const)),
  );
  const seen = new Map<string, number>();

  const rows = sheet.rows.slice(headAt + 1).map(({ n, cells }): UnitImportRow => {
    const get = (k: Col): Cell => cells[cols.get(k) ?? -1] ?? null;
    const errors: string[] = [];
    const plate = text(get('plate_number'));
    const v: FormValues = {
      ...EMPTY,
      custom: {},
      groups: [],
      tags: [],
      plate_number: plate,
      name: text(get('name')) || plate,
    };
    for (const k of ['make', 'model', 'vin', 'year', 'capacity_t'] as const) v[k] = text(get(k));

    const type = text(get('type'));
    if (type) {
      const k = TYPES.get(norm(type));
      if (k) v.type = k;
      else errors.push(t('Төрөл танигдсангүй: {0}. Сонголт: {1}', type, UNIT_TYPES.map(([, l]) => l).join(', ')));
    }
    const fuel = text(get('fuel_type'));
    if (fuel) {
      const k = FUELS.get(norm(fuel));
      if (k) v.fuel_type = k;
      else errors.push(t('Түлш танигдсангүй: {0}. Сонголт: {1}', fuel, Object.values(FUEL_LABEL).join(', ')));
    }
    const ignition = text(get('ignition_sensor'));
    if (ignition) {
      const on = yesNo(ignition);
      if (on === null) errors.push(t('Асаалтын мэдрэгч: «Тийм» эсвэл «Үгүй» гэж бичнэ үү'));
      v.ignition_sensor = on === false ? 'none' : 'connected';
    }
    const groupText = text(get('groups'));
    const names = groupOf(groupText).length > 0 ? [groupText] : groupText.split(/[;\n]/);
    for (const g of names.map((s) => s.trim()).filter(Boolean)) {
      const [group, other] = groupOf(g);
      if (other) errors.push(t('«{0}» нэртэй хэд хэдэн бүлэг байна. «Дээд бүлэг / {1}» гэж бичнэ үү', g, g));
      else if (!group) errors.push(t('Бүлэг олдсонгүй: {0}', g));
      else v.groups.push(group);
    }
    if (v.groups.length > MAX_GROUPS) errors.push(t('Бүлэг: хамгийн ихдээ {0}', String(MAX_GROUPS)));
    const tags = addTags([], text(get('tags')), []);
    v.tags = tags.tags;
    if (tags.error) errors.push(`${t('Шошго')}: ${tags.error}`);
    customCols.forEach((i, d) => {
      v.custom[d.key] = customText(d, cells[i] ?? null, sheet.date1904, errors);
    });

    const p = toPayload(v, usedDefs);
    if (!p.ok) {
      for (const [k, m] of Object.entries(p.errors)) {
        if (k === 'groups' || !m) continue;
        const label = k.startsWith('custom.') ? usedDefs.find((d) => `custom.${d.key}` === k)?.label : LABEL[k];
        errors.push(k === 'name' && v.name === '' ? t('Нэр алга') : `${label ?? k}: ${m}`);
      }
    }
    const code = text(get('external_id'));
    if (code.length > 128) errors.push(t('Код: 128 тэмдэгтээс ихгүй'));
    const device = readDevice(get, modelIds, errors);

    // Сервер нэг удаад 200 мөр хардаг тул файл доторх давхардлыг энд барина.
    for (const [label, key] of [
      [t('Код'), code && `code:${code}`],
      [t('Улсын дугаар'), squash(plate) && `plate:${squash(plate)}`],
      [t('Нэр'), !code && !squash(plate) && v.name && `name:${v.name.toLowerCase()}`],
      ['IMEI', device && `imei:${device.device_identifier}`],
      ['ICCID', device?.sim_iccid && `sim:${device.sim_iccid}`],
    ] as const) {
      if (!key) continue;
      const before = seen.get(key);
      if (before !== undefined) errors.push(t('{0} {1}-р мөртэй давхардсан', label, String(before)));
      else seen.set(key, n);
    }
    const body =
      errors.length === 0 && p.ok
        ? { ...diffPayload(p.body, null), ...(code ? { external_id: code } : {}), ...(device ? { device } : {}) }
        : null;
    return {
      n,
      name: v.name || '—',
      plate,
      type: errors.length === 0 && type ? (UNIT_TYPES.find(([k]) => k === v.type)?.[1] ?? type) : type,
      groups: groupText,
      imei: text(get('imei')),
      deviceModel: text(get('device_model')),
      body,
      errors,
    };
  });
  if (rows.length === 0) throw new SheetError(t('Гарчгийн мөрөөс өөр мөр алга'));
  return { rows, ignored };
}
