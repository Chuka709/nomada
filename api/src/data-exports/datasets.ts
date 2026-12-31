// Багцад орох хүснэгтүүд. Мөр нь `app.data_export_rows`-ийн jsonb; түлхүүр нь тэндхийн баганын нэр.
import { csvText } from '../reports/files';
import type { Zone } from '../reports/zone';

type Labels = Readonly<Record<string, string>>;
export interface DataColumn {
  key: string;
  label: string;
  /** time: байгууллагын цагаар. json: бүтэц нь хэвээр. Labels: кодыг монголоор. */
  type?: 'time' | 'json' | Labels;
}
export interface Dataset {
  key: string;
  file: string;
  columns: readonly DataColumn[];
}
export type DataRow = Readonly<Record<string, unknown>>;

const UNIT_STATUS = { active: 'Идэвхтэй', suspended: 'Түр зогссон', inactive: 'Идэвхгүй', deleted: 'Устгасан' };
const UNIT_TYPE = { car: 'Суудлын', truck: 'Ачааны', bus: 'Автобус', special: 'Тусгай техник', trailer: 'Чиргүүл', motorcycle: 'Мотоцикл', other: 'Бусад' };
const FUEL = {
  gasoline: 'Бензин', diesel: 'Дизель', lpg: 'Шингэрүүлсэн хий', cng: 'Шахсан хий', electric: 'Цахилгаан', hybrid: 'Хайбрид', other: 'Бусад',
};
const DOCUMENT = { insurance: 'Даатгал', inspection: 'Техникийн үзлэг', permit: 'Зөвшөөрөл', registration: 'Гэрчилгээ', other: 'Бусад' };
const DRIVER_STATUS = { active: 'Идэвхтэй', archived: 'Архивласан' };
const SOURCE = { manual: 'Гараар', app: 'Аппаар' };
const ORDER_STATUS = {
  new: 'Шинэ', assigned: 'Оноосон', accepted: 'Жолооч авсан', in_progress: 'Замдаа', delivered: 'Хүргэсэн', failed: 'Амжилтгүй', cancelled: 'Цуцалсан',
};
const SEVERITY = { info: 'Мэдээлэл', warning: 'Анхааруулга', critical: 'Ноцтой' };
const c = (key: string, label: string, type?: DataColumn['type']): DataColumn => (type === undefined ? { key, label } : { key, label, type });

export const DATASETS: readonly Dataset[] = [
  {
    key: 'units',
    file: 'Машин.csv',
    columns: [
      c('name', 'Нэр'), c('plate_number', 'Улсын дугаар'), c('type', 'Төрөл', UNIT_TYPE), c('make', 'Үйлдвэрлэгч'), c('model', 'Загвар'), c('year', 'Он'),
      c('vin', 'Арлын дугаар'), c('fuel_type', 'Түлш', FUEL), c('capacity_kg', 'Даац, кг'), c('groups', 'Бүлэг'), c('tags', 'Шошго'), c('external_id', 'Гадаад код'),
      c('status', 'Төлөв', UNIT_STATUS), c('custom_fields', 'Нэмэлт талбар', 'json'), c('created_at', 'Бүртгэсэн', 'time'), c('deleted_at', 'Устгасан', 'time'),
    ],
  },
  {
    key: 'devices',
    file: 'Төхөөрөмж.csv',
    columns: [
      c('device_identifier', 'IMEI'), c('unit', 'Машин'), c('protocol', 'Протокол'), c('model', 'Загвар'), c('sim_phone', 'SIM дугаар'),
      c('sim_iccid', 'SIM ICCID'), c('sim_operator', 'SIM оператор'), c('installed_at', 'Суурилуулсан', 'time'), c('removed_at', 'Салгасан', 'time'),
    ],
  },
  {
    key: 'unit_documents',
    file: 'Машины баримт.csv',
    columns: [
      c('unit', 'Машин'), c('kind', 'Төрөл', DOCUMENT), c('title', 'Нэр'), c('number', 'Дугаар'), c('issuer', 'Олгосон байгууллага'),
      c('issued_on', 'Олгосон'), c('expires_on', 'Дуусах өдөр'), c('note', 'Тэмдэглэл'),
    ],
  },
  {
    key: 'maintenance',
    file: 'Засвар үйлчилгээ.csv',
    columns: [
      c('unit', 'Машин'), c('name', 'Нэр'), c('every_km', 'Давтамж, км'), c('every_hours', 'Давтамж, мото цаг'), c('every_months', 'Давтамж, сар'),
      c('done_on', 'Сүүлд хийсэн'), c('extra_km', 'Нэмж тооцох км'), c('extra_hours', 'Нэмж тооцох мото цаг'), c('note', 'Тэмдэглэл'),
    ],
  },
  {
    key: 'maintenance_records',
    file: 'Засварын түүх.csv',
    columns: [
      c('unit', 'Машин'), c('name', 'Нэр'), c('done_on', 'Хийсэн'), c('used_km', 'Өмнөхөөс хойш, км'), c('used_hours', 'Өмнөхөөс хойш, мото цаг'),
      c('cost', 'Зардал, ₮'), c('note', 'Тэмдэглэл'),
    ],
  },
  {
    key: 'drivers',
    file: 'Жолооч.csv',
    columns: [
      c('name', 'Нэр'), c('phone', 'Утас'), c('licence_number', 'Үнэмлэхийн дугаар'), c('licence_classes', 'Үнэмлэхийн ангилал'),
      c('licence_expires_on', 'Үнэмлэх дуусах'), c('external_id', 'Гадаад код'), c('note', 'Тэмдэглэл'), c('custom_fields', 'Нэмэлт талбар', 'json'),
      c('status', 'Төлөв', DRIVER_STATUS), c('created_at', 'Бүртгэсэн', 'time'),
    ],
  },
  {
    key: 'driver_assignments',
    file: 'Жолоочийн хуваарилалт.csv',
    columns: [c('driver', 'Жолооч'), c('unit', 'Машин'), c('started_at', 'Эхэлсэн', 'time'), c('ended_at', 'Дууссан', 'time'), c('source', 'Хуваарилсан', SOURCE)],
  },
  {
    key: 'places',
    file: 'Цэг.csv',
    columns: [
      c('name', 'Нэр'), c('address', 'Хаяг'), c('lat', 'Өргөрөг'), c('lon', 'Уртраг'), c('radius_m', 'Радиус, м'), c('phone', 'Утас'),
      c('description', 'Тайлбар'), c('external_id', 'Гадаад код'), c('custom_fields', 'Нэмэлт талбар', 'json'), c('created_at', 'Бүртгэсэн', 'time'),
    ],
  },
  {
    key: 'orders',
    file: 'Захиалга.csv',
    columns: [
      c('number', 'Дугаар'), c('external_id', 'Гадаад код'), c('status', 'Төлөв', ORDER_STATUS), c('status_at', 'Төлөв солигдсон', 'time'),
      c('customer', 'Харилцагч'), c('phone', 'Утас'), c('goods', 'Бараа'), c('weight_kg', 'Жин, кг'), c('volume_m3', 'Эзлэхүүн, м3'),
      c('pickup_name', 'Ачих газар'), c('pickup_address', 'Ачих хаяг'), c('pickup_lat', 'Ачих өргөрөг'), c('pickup_lon', 'Ачих уртраг'),
      c('pickup_from', 'Ачих эхлэх', 'time'), c('pickup_to', 'Ачих дуусах', 'time'), c('dropoff_name', 'Буулгах газар'), c('dropoff_address', 'Буулгах хаяг'),
      c('dropoff_lat', 'Буулгах өргөрөг'), c('dropoff_lon', 'Буулгах уртраг'), c('dropoff_from', 'Буулгах эхлэх', 'time'),
      c('dropoff_to', 'Буулгах дуусах', 'time'), c('service_date', 'Маршрутын өдөр'), c('unit', 'Машин'), c('note', 'Тэмдэглэл'), c('created_at', 'Үүсгэсэн', 'time'),
    ],
  },
  {
    key: 'route_stops',
    file: 'Маршрутын зогсоол.csv',
    columns: [
      c('service_date', 'Өдөр'), c('unit', 'Машин'), c('position', 'Дараалал'), c('name', 'Газар'), c('address', 'Хаяг'), c('lat', 'Өргөрөг'), c('lon', 'Уртраг'),
      c('plan_arrive_at', 'Төлөвлөсөн ирэх', 'time'), c('arrived_at', 'Ирсэн', 'time'), c('departed_at', 'Явсан', 'time'),
    ],
  },
  {
    key: 'alerts',
    file: 'Анхааруулга.csv',
    columns: [
      c('started_at', 'Эхэлсэн', 'time'), c('ended_at', 'Дууссан', 'time'), c('unit', 'Машин'), c('rule_name', 'Дүрэм'), c('severity', 'Түвшин', SEVERITY),
      c('message', 'Мэдэгдэл'), c('latitude', 'Өргөрөг'), c('longitude', 'Уртраг'), c('max_speed_kmh', 'Дээд хурд, км/ц'), c('sensors', 'Мэдрэгч', 'json'),
      c('acknowledged_at', 'Хүлээн авсан', 'time'),
    ],
  },
];

const empty = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'object' && Object.keys(v).length === 0);

export const dataHead = (columns: readonly DataColumn[]): string => `\uFEFF${columns.map((x) => csvText(x.label)).join(',')}\r\n`;
export const dataLine = (row: DataRow, columns: readonly DataColumn[], zone: Zone): string =>
  `${columns.map((col) => cell(row[col.key], col.type, zone)).join(',')}\r\n`;

function cell(v: unknown, type: DataColumn['type'], zone: Zone): string {
  if (empty(v)) return '';
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return csvText(v.join('; '));
  if (typeof v !== 'string') return csvText(JSON.stringify(v));
  if (type === 'time') return zone.text(Date.parse(v));
  return csvText(typeof type === 'object' ? (type[v] ?? v) : v);
}

const xml = (v: string): string =>
  v
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

export const KML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Геозон</name>\n';
export const KML_TAIL = '</Document></kml>\n';
export function placemark(g: DataRow): string {
  const notes = [text(g['description']), typeof g['width_m'] === 'number' ? `Замын өргөн: ${String(g['width_m'])} м` : ''].filter(Boolean).join('\n');
  // `#rrggbb` → KML-ийн aabbggrr.
  const rgb = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text(g['color']));
  const bgr = rgb ? `${rgb[3] ?? ''}${rgb[2] ?? ''}${rgb[1] ?? ''}` : null;
  const style = bgr ? `<Style><LineStyle><color>ff${bgr}</color><width>2</width></LineStyle><PolyStyle><color>40${bgr}</color></PolyStyle></Style>` : '';
  return `<Placemark><name>${xml(text(g['name']))}</name>${notes ? `<description>${xml(notes)}</description>` : ''}${style}${text(g['kml'])}</Placemark>\n`;
}

/** Windows, macOS-ийн файлын нэрэнд хориотой тэмдэгт, `..`, хэт урт нэрээс цэвэрлэнэ. */
export const fileSafe = (v: string): string =>
  // eslint-disable-next-line no-control-regex
  v.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80) || 'Нэргүй';

/** Ижил нэртэй машинуудыг id-ийн эхний хэсгээр ялгана. Windows том, жижиг үсэг ялгадаггүй. */
export function folderNames(units: readonly { id: string; name: string }[]): Map<string, string> {
  const seen = new Map<string, number>();
  const fold = (n: string): string => fileSafe(n).toLowerCase();
  for (const u of units) seen.set(fold(u.name), (seen.get(fold(u.name)) ?? 0) + 1);
  return new Map(units.map((u) => [u.id, (seen.get(fold(u.name)) ?? 0) > 1 ? `${fileSafe(u.name)} (${u.id.slice(0, 8)})` : fileSafe(u.name)]));
}

export const readme = (tenant: string, created: string, zone: string): string =>
  [
    `${tenant}: Nomada дахь өгөгдөл`,
    `Бэлдсэн: ${created} (${zone}). Бүх файлын цаг энэ бүсээр.`,
    '',
    ...DATASETS.map((d) => d.file),
    'Геозон.kml: Google Earth болон бусад газрын зургийн программд нээгдэнэ',
    'Байршлын түүх/<машин>/<сар>.csv: төхөөрөмжийн илгээсэн бичлэг бүр. «Параметр» баганад мэдрэгчийн түүхий утгууд',
    '',
    'CSV файлыг Excel-д шууд нээж болно. Байршлын түүх сүүлийн 2 жилийнх.',
    'Багцад ороогүй: зураг, хавсралт файл, чат, гаргасан тайлан, нэхэмжлэл. Эдгээрийг Nomada-гаас тусад нь татна.',
    '',
  ].join('\r\n');
