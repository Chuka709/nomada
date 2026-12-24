// Файлаас импорт: мөр бүрийг бичихгүйгээр серверээр шалгуулах нийтлэг давталт (захиалга, машин).
import { BatchRejected } from '@/geofences/geofence-api';
import { chunks } from '@/geofences/import-file';

/** «device: ийм IMEI…» → «Ийм IMEI…». */
export const sentence = (message: string): string => {
  const s = message.replace(/^\w+: /, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export interface CheckRow {
  /** `null` — `errors`-той тул илгээхгүй. */
  body: object | null;
  errors: string[];
}

/** Буруу мөрийг тэмдэглээд үлдсэнийг дахин шалгана. `send` нь илгээсэн дарааллаар мөр бүрийн дүнг буцаана. */
export async function checkRows<T extends CheckRow, R>(
  parsed: readonly T[],
  send: (items: NonNullable<T['body']>[]) => Promise<R[]>,
  onProgress: (n: number) => void,
): Promise<(T & { result: R | null })[]> {
  const rows = parsed.map((r) => ({ ...r, result: null as R | null }));
  const good = rows.filter((r) => r.body);
  let done = 0;
  for (const chunk of chunks(good.map((r) => r.body))) {
    let left = chunk.flatMap((i) => good[i] ?? []);
    while (left.length > 0) {
      const now = left;
      try {
        const results = await send(now.map((r) => r.body as NonNullable<T['body']>));
        now.forEach((r, k) => {
          r.result = results[k] ?? null;
        });
        left = [];
      } catch (err) {
        if (!(err instanceof BatchRejected)) throw err;
        const bad = new Map<number, string[]>();
        for (const r of err.rows) bad.set(r.index, [...(bad.get(r.index) ?? []), sentence(r.message)]);
        left = now.filter((_, k) => !bad.has(k));
        if (left.length === now.length) throw err;
        bad.forEach((messages, k) => {
          const row = now[k];
          if (!row) return;
          row.errors = [...row.errors, ...messages];
          row.body = null;
        });
      }
    }
    done += chunk.length;
    onProgress(done);
  }
  return rows;
}
