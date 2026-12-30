// Цагийн шугам дээрх мэдрэгчийн график: SVG зам, тухайн мөчийн утга. React-гүй, тестлэгдэхүйц.
import { t as tr } from '@/i18n/t';
import { formatParam, type SeriesPoint } from '@/messages/messages-api';

/** Бүх протоколд ижил нэршсэн параметрүүд. `io_*` — төхөөрөмжийн код, утга нь загвараас хамаарна: нэрээр нь үлдээнэ. */
const KNOWN: Record<string, { label: string; unit?: string }> = {
  pwr_ext: { label: tr('Гадаад тэжээл'), unit: tr('В') },
  power: { label: tr('Гадаад тэжээл'), unit: tr('В') },
  pwr_int: { label: tr('Дотоод батарей'), unit: tr('В') },
  battery: { label: tr('Дотоод батарей'), unit: tr('В') },
  // Протокол бүр өөр хуваарьтай (0–5, 0–31): нэгжгүй түүхий утга.
  rssi: { label: tr('GSM дохио') },
  gsm: { label: tr('GSM дохио') },
  sat: { label: tr('Хиймэл дагуул') },
};
export const sensorLabel = (name: string): string => KNOWN[name]?.label ?? name;
export const sensorValue = (name: string, v: number): string => {
  const unit = KNOWN[name]?.unit;
  return formatParam(v) + (unit ? ` ${unit}` : '');
};

/** Танигдсан нэрс эхэнд, бусад нь дугаарын дарааллаар. */
export function sortSensors(names: readonly string[]): string[] {
  const rank = (n: string): number => (n in KNOWN ? Object.keys(KNOWN).indexOf(n) : Infinity);
  return [...names].sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x === y ? a.localeCompare(b, 'en', { numeric: true }) : x - y;
  });
}

export interface SensorChart {
  /** Сүүлийн утгуудын шаталсан шугам: дараагийн бичлэг хүртэл утга хэвээр. */
  line: string;
  /** Хэсэг доторх бага–их хэлбэлзэл. */
  band: string;
  min: number;
  max: number;
}

export function sensorChart(s: readonly SeriesPoint[], start: number, end: number, w: number, h: number): SensorChart {
  if (s.length === 0) return { line: '', band: '', min: 0, max: 0 };
  let min = Infinity;
  let max = -Infinity;
  for (const p of s) {
    min = Math.min(min, p.min);
    max = Math.max(max, p.max);
  }
  const span = Math.max(1, end - start);
  const x = (t: number): string => (((t - start) / span) * w).toFixed(1);
  // Зураас ирмэгт таслагдахгүй 1 нэгж зай; тогтмол утга голд.
  const y = (v: number): string => (max === min ? h / 2 : h - 1 - ((v - min) / (max - min)) * (h - 2)).toFixed(1);
  const line: string[] = [];
  const band: string[] = [];
  s.forEach((p, i) => {
    line.push(i === 0 ? `M${x(p.t)} ${y(p.last)}` : `H${x(p.t)} V${y(p.last)}`);
    if (p.max > p.min) band.push(`M${x(p.t)} ${y(p.min)} V${y(p.max)}`);
  });
  line.push(`H${String(w)}`);
  return { line: line.join(' '), band: band.join(' '), min, max };
}

/** `t` мөчид хүчинтэй сүүлийн утга; эхний бичлэгээс өмнө null. */
export function valueAt(s: readonly SeriesPoint[], t: number): number | null {
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((s[mid]?.t ?? 0) <= t) lo = mid + 1;
    else hi = mid;
  }
  return s[lo - 1]?.last ?? null;
}
