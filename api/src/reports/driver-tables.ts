// «Жолоочийн оноолт» (M04), «Чат» (M07): машинд хэн, хэзээ явсан, тэр үеийн гүйлт, бичилцсэн мессеж.
import { MN, type T } from '../i18n/t';
import { daily, type Points, type Segments } from './segments';

/** Цагаар өсөх, давхцахгүй (сан хориглоно). */
export interface AssignmentRow {
  driver_id: string;
  driver: string;
  start: number;
  end: number | null;
  source: string;
}
export interface ChatRow {
  driver: string;
  /** Бичсэн, серверт ирсэн. */
  written: number;
  received: number;
  sender: 'driver' | 'staff';
  author: string | null;
  body: string | null;
  file: string | null;
  order: number | null;
  /** Нөгөө тал уншсан. */
  seen: boolean;
}
type Cell = string | number | null;

/** GPS-ийн хэлбэлзэл биш, бодит гүйлт. */
const MIN_KM = 0.5;
const round = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d || 0;
const SOURCE: Record<string, string> = { manual: 'Гараар', app: 'Аппаас' };

interface Part {
  km: number;
  drive: number;
  silent: number;
  max: number | null;
}

/**
 * Оноолт бүрийн гүйлт. Хугацааг оноолтын заагаар хэсэглэж, өдрийн дүнгийн адил цагаар хуваана: хэсгүүдийн нийлбэр нь
 * «Хураангуй»-н гүйлттэй тэнцэнэ. Жолоочгүй явсныг тусдаа мөрөөр: орхивол нийлбэр зөрж, хариуцагчгүй гүйлт харагдахгүй.
 */
export function assignmentRows(
  who: readonly Cell[], list: readonly AssignmentRow[], p: Points, s: Segments, from: number, to: number, until: number, t: T = MN,
): Cell[][] {
  const clip = (at: number): number => Math.min(to, Math.max(from, at));
  const marks = [...new Set([from, ...list.flatMap((a) => [clip(a.start), clip(a.end ?? to)]), to])].sort((a, b) => a - b);
  const parts = daily(p, s, marks);
  const sum = (hit: (at: number) => boolean): Part =>
    parts.reduce<Part>(
      (a, d, i) =>
        hit(marks[i] ?? 0)
          ? {
              km: a.km + d.km, drive: a.drive + d.driveMs, silent: a.silent + d.silentMs,
              max: d.maxSpeed === null ? a.max : Math.max(a.max ?? 0, d.maxSpeed),
            }
          : a,
      { km: 0, drive: 0, silent: 0, max: null },
    );
  const cells = (x: Part): Cell[] => [round(x.km, 2), x.drive, x.silent, x.max === null ? null : round(x.max, 1)];
  const inside = (a: AssignmentRow, at: number): boolean => at >= clip(a.start) && at < clip(a.end ?? to);
  const rows = list.map((a): Cell[] => {
    const note = [a.start < from ? t('Тайлангийн хугацаанаас өмнө суусан') : null, a.end === null ? t('Одоо хариуцаж байгаа') : a.end > to ? t('Тайлангийн хугацаанаас хойш буусан') : null];
    return [
      ...who, a.driver, a.start, a.end, Math.max(0, Math.min(clip(a.end ?? to), until) - clip(a.start)),
      ...cells(sum((at) => inside(a, at))), t(SOURCE[a.source] ?? a.source), note.filter((x) => x !== null).join('. ') || null,
    ];
  });
  const rest = sum((at) => !list.some((a) => inside(a, at)));
  if (rest.km >= MIN_KM) rows.push([...who, null, null, null, null, ...cells(rest), null, t('Жолооч оноогоогүй үед явсан')]);
  return rows;
}

/** Утас сүлжээгүй байсан бол мессеж хожуу ирнэ. */
const LATE_MS = 2 * 60_000;
export function chatRows(who: readonly Cell[], list: readonly ChatRow[], t: T = MN): Cell[][] {
  return list.map((m) => {
    const file = m.file !== null ? t('Файл: {0}', m.file) : m.body === null ? t('Зураг') : null;
    return [
      ...who, m.driver, m.written, m.sender === 'driver' ? t('Жолооч') : (m.author ?? t('Диспетчер')),
      [file, m.body].filter((x) => x !== null).join('. '), m.order, t(m.seen ? 'Тийм' : 'Үгүй'),
      m.received - m.written >= LATE_MS ? m.received : null,
    ];
  });
}
