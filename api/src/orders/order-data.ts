// Захиалгын агуулга (ADR-0021 §1): оролтын шалгалт, цэгээс (places) хуулах, өөрчлөлтийн ялгаа. Сантай ажиллахгүй.
import { z } from 'zod';

export const ORDER_STATUSES = [
  'new', 'assigned', 'accepted', 'in_progress', 'delivered', 'failed', 'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const FAIL_REASONS = ['absent', 'refused', 'address', 'damaged', 'no_time', 'other'] as const;

export interface Stop {
  /** Бүртгэлтэй цэг; нэр, хаяг, байршил нь түүний хуулбар. */
  place_id: string | null;
  name: string | null;
  address: string;
  /** `null` — газрын зураг дээр тэмдэглэгдээгүй. */
  location: { lat: number; lon: number } | null;
  from: string | null;
  to: string | null;
}
export interface OrderData {
  external_id: string | null;
  customer: string | null;
  phone: string | null;
  goods: string | null;
  weight_kg: number | null;
  volume_m3: number | null;
  note: string | null;
  pickup: Stop | null;
  dropoff: Stop;
}
export interface PlaceCopy {
  id: string;
  name: string;
  address: string | null;
  lat: number;
  lon: number;
}

const text = (field: string, max: number) =>
  z
    .string({ error: `${field}: текст байх ёстой` })
    .trim()
    .min(1, { error: `${field}: хоосон байж болохгүй` })
    .max(max, { error: `${field}: ${String(max)} тэмдэгтээс ихгүй` });
const amount = (field: string, max: number) =>
  z
    .number({ error: `${field}: тоо байх ёстой` })
    .positive({ error: `${field}: 0-ээс их` })
    .max(max, { error: `${field}: ${String(max)}-аас ихгүй` });
export const time = (field: string) =>
  z.iso.datetime({ offset: true, error: `${field}: ISO 8601 цаг байх ёстой` }).transform((v) => new Date(v).toISOString());
const degrees = (field: string, max: number) =>
  z
    .number({ error: `${field}: тоо байх ёстой` })
    .min(-max, { error: `${field}: -${String(max)}…${String(max)}` })
    .max(max, { error: `${field}: -${String(max)}…${String(max)}` });

const stop = (field: string) =>
  z
    .strictObject({
      place_id: z.guid({ error: `${field}.place_id: UUID биш` }).toLowerCase().nullish(),
      address: text(`${field}.address`, 500).nullish(),
      location: z
        .strictObject({ lat: degrees(`${field}.lat`, 90), lon: degrees(`${field}.lon`, 180) })
        .nullish(),
      from: time(`${field}.from`).nullish(),
      to: time(`${field}.to`).nullish(),
    })
    .refine((s) => (s.place_id == null) !== (s.address == null), {
      error: `${field}: place_id эсвэл address-ийн аль нэг`,
    })
    .refine((s) => s.place_id == null || s.location == null, {
      error: `${field}: place_id өгсөн бол байршлыг цэгээс авна`,
    })
    .refine((s) => !s.from || !s.to || s.from <= s.to, { error: `${field}: эхлэх цаг дуусахаас хойш байна` });
export type StopInput = z.infer<ReturnType<typeof stop>>;

const SHAPE = {
  external_id: text('external_id', 128).nullable(),
  customer: text('customer', 200).nullable(),
  phone: text('phone', 64).nullable(),
  goods: text('goods', 1000).nullable(),
  weight_kg: amount('weight_kg', 1_000_000).nullable(),
  volume_m3: amount('volume_m3', 10_000).nullable(),
  note: text('note', 2000).nullable(),
  pickup: stop('pickup').nullable(),
};
export const CreateBody = z.strictObject({ ...z.strictObject(SHAPE).partial().shape, dropoff: stop('dropoff') });
export const UpdateBody = z
  .strictObject({ ...SHAPE, dropoff: stop('dropoff') })
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });
export type OrderPatch = z.infer<typeof UpdateBody>;

export const EMPTY: Omit<OrderData, 'dropoff'> = {
  external_id: null, customer: null, phone: null, goods: null, weight_kg: null, volume_m3: null, note: null, pickup: null,
};
const STOPS = ['pickup', 'dropoff'] as const;
export const placeIds = (items: readonly OrderPatch[]): string[] => [
  ...new Set(items.flatMap((b) => STOPS.flatMap((k) => b[k]?.place_id ?? []))),
];

/** Байхгүй цэгийг заасан талбар; бүгд зөв бол `null`. */
export const unknownPlace = (b: OrderPatch, places: ReadonlyMap<string, PlaceCopy>): string | null => {
  const bad = STOPS.find((k) => b[k]?.place_id != null && !places.has(b[k].place_id));
  return bad ? `${bad}: цэг олдсонгүй` : null;
};

function resolve(s: StopInput, places: ReadonlyMap<string, PlaceCopy>, old: Stop | null): Stop {
  // Өгөөгүй (undefined) талбар хэвээр: огноо, байршлын баганагүй файлыг дахин оруулахад гараар тавьсан нь арчигдахгүй.
  const window = {
    from: s.from === undefined ? (old?.from ?? null) : s.from,
    to: s.to === undefined ? (old?.to ?? null) : s.to,
  };
  // Цэгээ солиогүй бол хуулбар хэвээр: замд гарсны дараа цэг нь засагдсан ч зөвхөн цагийг өөрчилж болно.
  if (s.place_id != null && old?.place_id === s.place_id) return { ...old, ...window };
  const p = s.place_id == null ? undefined : places.get(s.place_id);
  if (p) {
    return { place_id: p.id, name: p.name, address: p.address ?? p.name, location: { lat: p.lat, lon: p.lon }, ...window };
  }
  const address = s.address ?? '';
  const kept = s.location === undefined && old?.place_id === null && old.address === address ? old.location : null;
  return { place_id: null, name: null, address, location: s.location ?? kept, ...window };
}

/** Өгсөн талбаруудыг `base` дээр тавина. Цэг (`pickup`, `dropoff`) бүхэлдээ солигдоно. */
export function apply(base: OrderData, b: OrderPatch, places: ReadonlyMap<string, PlaceCopy>): OrderData {
  const { pickup, dropoff, ...rest } = b;
  const given = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as Partial<OrderData>;
  return {
    ...base,
    ...given,
    ...(pickup === undefined ? {} : { pickup: pickup && resolve(pickup, places, base.pickup) }),
    ...(dropoff === undefined ? {} : { dropoff: resolve(dropoff, places, base.dropoff) }),
  };
}

export type Changes = Partial<Record<keyof OrderData, [unknown, unknown]>>;
const stable = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) =>
    x !== null && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );
export function diff(a: OrderData, b: OrderData): Changes | null {
  const out: Changes = {};
  for (const k of Object.keys(b) as (keyof OrderData)[]) {
    if (stable(a[k]) !== stable(b[k])) out[k] = [a[k], b[k]];
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Очих газар хэвээр эсэх. Тэмдэглээгүй байсан байршлыг нөхөж тавих нь өөр газар руу явуулж байгаа хэрэг биш. */
const sameTarget = (a: Stop | null, b: Stop | null): boolean =>
  a === null || b === null
    ? a === b
    : a.place_id === b.place_id &&
      a.address === b.address &&
      (a.location === null || stable(a.location) === stable(b.location));
/** Энэ төлөвт ийм өөрчлөлт хийж болох эсэх; болохгүй бол шалтгаан. Замд гарсны дараа хаяг, ачаа өөрчлөгдөхгүй. */
export function editBlock(status: OrderStatus, changes: Changes): string | null {
  if (status === 'delivered' || status === 'failed' || status === 'cancelled') return 'Дууссан захиалгыг засахгүй';
  if (status === 'new') return null;
  // Маршрутын цэг нь хаягийн хуулбар: чимээгүй зөрүүлэхгүй. Цонх, ачааг засаж болно.
  if (status === 'assigned' || status === 'accepted') {
    const moved = (['pickup', 'dropoff'] as const).some((k) => {
      const c = changes[k];
      return c !== undefined && !sameTarget(c[0] as Stop | null, c[1] as Stop | null);
    });
    return moved ? 'Маршрутад орсон захиалгын хаягийг өөрчлөхийн тулд эхлээд маршрутаас нь хасна уу' : null;
  }
  const allowed = (Object.keys(changes) as (keyof OrderData)[]).every((k) => {
    if (k === 'customer' || k === 'phone' || k === 'note') return true;
    const c = changes[k];
    return (k === 'pickup' || k === 'dropoff') && c !== undefined && sameTarget(c[0] as Stop | null, c[1] as Stop | null);
  });
  return allowed ? null : 'Замд гарсан захиалгын хаяг, ачааг өөрчлөхгүй';
}
