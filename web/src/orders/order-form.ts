// Захиалгын маягтын утга ↔ API-ийн бие.
import { t } from '@/i18n/t';
import { formatCoordinates, parseCoordinates } from '@/places/places-api';
import { DAY_END, DAY_START, localParts, zonedIso } from './order-time';
import type { Location, Order, OrderInput, Stop, StopInput } from './orders-api';
import type { PlaceIndex } from './place-match';

export interface StopForm {
  /** Хаяг эсвэл бүртгэлтэй цэгийн нэр. */
  text: string;
  /** Захиалгад хадгалсан цэг; бичвэр өөрчлөгдөөгүй үед хэвээр. */
  kept: { text: string; place_id: string } | null;
  coords: string;
  date: string;
  from: string;
  to: string;
}
export interface OrderForm {
  external_id: string;
  customer: string;
  phone: string;
  goods: string;
  weight_kg: string;
  volume_m3: string;
  note: string;
  dropoff: StopForm;
  pickup: StopForm;
}
export type FormErrors = Partial<Record<string, string>>;

function stopForm(s: Stop | null, places: PlaceIndex, tz: string): StopForm {
  if (!s) return { text: '', kept: null, coords: '', date: '', from: '', to: '' };
  const text = s.place_id ? (places.labelOf(s.place_id) ?? s.name ?? s.address) : s.address;
  const [a, b] = [localParts(s.from, tz), localParts(s.to, tz)];
  const whole = a.time === DAY_START && b.time === DAY_END;
  return {
    text,
    kept: s.place_id ? { text, place_id: s.place_id } : null,
    coords: !s.place_id && s.location ? formatCoordinates(s.location) : '',
    date: a.date || b.date,
    from: whole ? '' : a.time,
    to: whole ? '' : b.time,
  };
}
export const toForm = (o: Order | null, places: PlaceIndex, tz: string): OrderForm => ({
  external_id: o?.external_id ?? '',
  customer: o?.customer ?? '',
  phone: o?.phone ?? '',
  goods: o?.goods ?? '',
  weight_kg: o?.weight_kg?.toString() ?? '',
  volume_m3: o?.volume_m3?.toString() ?? '',
  note: o?.note ?? '',
  dropoff: stopForm(o?.dropoff ?? null, places, tz),
  pickup: stopForm(o?.pickup ?? null, places, tz),
});

/** Бичсэн нь бүртгэлтэй цэг мөн үү. Координат бичсэн бол хаягаар тооцно. */
export const placeOf = (s: StopForm, places: PlaceIndex): string | null =>
  s.kept && s.kept.text === s.text ? s.kept.place_id : s.coords.trim() ? null : (places.find(s.text)?.id ?? null);

export const locationOf = (s: StopForm, places: PlaceIndex, stored: Stop | null): Location | null => {
  const id = placeOf(s, places);
  if (!id) return parseCoordinates(s.coords);
  return stored?.place_id === id
    ? stored.location
    : (places.options.find((o) => o.place.id === id)?.place.location ?? null);
};

function stopBody(key: string, s: StopForm, places: PlaceIndex, tz: string, errors: FormErrors): StopInput {
  if (!s.date && (s.from || s.to)) errors[`${key}.date`] = t('Огноо сонгоно уу');
  if (s.from && s.to && s.from > s.to) errors[`${key}.to`] = t('Эхлэх цагаас өмнө байна');
  const window = s.date
    ? {
        from: s.from || !s.to ? zonedIso(s.date, s.from || DAY_START, tz) : null,
        to: s.to || !s.from ? zonedIso(s.date, s.to || DAY_END, tz) : null,
      }
    : { from: null, to: null };
  const id = placeOf(s, places);
  if (id) return { place_id: id, ...window };
  if (!s.text.trim()) errors[`${key}.text`] = t('Хаяг эсвэл цэг оруулна уу');
  const location = parseCoordinates(s.coords);
  if (s.coords.trim() && !location) errors[`${key}.coords`] = t('Жишээ: 47.918400, 106.917700');
  return { address: s.text.trim(), location, ...window };
}

export function toBody(f: OrderForm, places: PlaceIndex, tz: string): { body: OrderInput; errors: FormErrors } {
  const errors: FormErrors = {};
  const orNull = (v: string): string | null => v.trim() || null;
  const amount = (k: 'weight_kg' | 'volume_m3', max: number): number | null => {
    const raw = f[k].replace(/[\s\u00a0]/g, '').replace(',', '.');
    if (raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0 || n > max) errors[k] = t('Зөв тоо оруулна уу');
    return n;
  };
  const p = f.pickup;
  const hasPickup = [p.text, p.coords, p.date, p.from, p.to].some((v) => v.trim() !== '');
  return {
    body: {
      external_id: orNull(f.external_id),
      customer: orNull(f.customer),
      phone: orNull(f.phone),
      goods: orNull(f.goods),
      weight_kg: amount('weight_kg', 1_000_000),
      volume_m3: amount('volume_m3', 10_000),
      note: orNull(f.note),
      pickup: hasPickup ? stopBody('pickup', p, places, tz, errors) : null,
      dropoff: stopBody('dropoff', f.dropoff, places, tz, errors),
    },
    errors,
  };
}

/** Зөвхөн өөрчилсөн талбар: зэрэг засаж байгаа хүний өөр талбарыг дарж бичихгүй. */
export function changed(before: OrderInput, after: OrderInput): Partial<OrderInput> {
  return Object.fromEntries(
    Object.entries(after).filter(([k, v]) => JSON.stringify(before[k as keyof OrderInput]) !== JSON.stringify(v)),
  );
}
