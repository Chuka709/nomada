// Байгууллагын цагийн бүс: өдрийн хил, файлд бичих орон нутгийн цаг.

const DAY = 86_400_000;
const STEP = 15 * 60_000;

export class Zone {
  readonly #fmt: Intl.DateTimeFormat;
  readonly #cache = new Map<number, number>();

  constructor(readonly name: string) {
    this.#fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: name,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
  }

  /** UTC мс → орон нутгийн цагийг UTC мэт илэрхийлсэн мс. */
  local(ms: number): number {
    // Бүсийн шилжилт цагийн 15 минутад таардаг: тэр алхмаар кэшлэнэ.
    const bucket = Math.floor(ms / STEP);
    let offset = this.#cache.get(bucket);
    if (offset === undefined) {
      const at = bucket * STEP;
      const v: Record<string, number> = {};
      for (const p of this.#fmt.formatToParts(at)) if (p.type !== 'literal') v[p.type] = Number(p.value);
      offset =
        Date.UTC(v.year ?? 0, (v.month ?? 1) - 1, v.day ?? 1, v.hour ?? 0, v.minute ?? 0, v.second ?? 0) - at;
      this.#cache.set(bucket, offset);
    }
    return ms + offset;
  }

  /** `YYYY-MM-DD`-ийн орон нутгийн 00:00 (зуны цагаар 00:00 байхгүй бол тэр өдрийн анхны мөч). */
  startOf(date: string): number {
    const wall = Date.parse(`${date}T00:00:00Z`);
    const guess = wall - (this.local(wall) - wall);
    const ms = wall - (this.local(guess) - guess);
    // Цаг урагш шилжсэн бол өмнөх өдөрт унана: нэмж засна.
    return this.local(ms) < wall ? ms + (wall - this.local(ms)) : ms;
  }

  date(ms: number): string {
    return new Date(this.local(ms)).toISOString().slice(0, 10);
  }

  /** `YYYY-MM-DD HH:MM:SS`. */
  text(ms: number): string {
    return new Date(this.local(ms)).toISOString().slice(0, 19).replace('T', ' ');
  }
}

export const addDays = (date: string, n: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** `from`…`to` (хоёулаа орно) хэдэн өдөр. */
export const dayCount = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;

/** Өдрүүдийн эхлэл + сүүлийн өдрийн төгсгөл. */
export const dayStarts = (zone: Zone, from: string, to: string): number[] =>
  Array.from({ length: dayCount(from, to) + 1 }, (_, i) => zone.startOf(addDays(from, i)));
