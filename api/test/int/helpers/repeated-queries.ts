// N+1 хамгаалалт (docs/15): нэг GET дотор ижил асуулга хоёр удаа явбал мөр бүрд асууж байна гэсэн үг.
import { AsyncLocalStorage } from 'node:async_hooks';
import { Client } from 'pg';

const running = new AsyncLocalStorage<Map<string, number>>();

const send = Reflect.get(Client.prototype, 'query') as (...args: unknown[]) => unknown;
Client.prototype.query = function (this: Client, ...args: unknown[]) {
  const seen = running.getStore();
  const first = args[0];
  const text = typeof first === 'string' ? first : (first as { text?: string } | undefined)?.text;
  if (seen && text) seen.set(text, (seen.get(text) ?? 0) + 1);
  return send.apply(this, args);
} as typeof Client.prototype.query;

/** withTenant-ийн өөрийн командууд: transaction бүрд давтагдана. */
const HOUSEKEEPING = /^\s*(BEGIN|ROLLBACK|CLOSE|RESET)|\bset_config\(|\bcurrent_setting\(/;

/** Санаатай давталт, шалтгаантай. */
const ALLOWED: Record<string, string> = {
  'GET /v1/install/jobs': 'суурилуулагч хэд хэдэн байгууллагад ажилладаг: withTenant байгууллага бүрээр',
  'GET /v1/states/inactive': 'идэвхгүй машин олдтол хуудсаар уншина, дээд хязгаартай',
};

export async function withoutRepeats<T>(route: () => string | undefined, call: () => PromiseLike<T>): Promise<T> {
  const seen = new Map<string, number>();
  // Fastify-ийн inject зөвхөн `await` хийхэд эхэлдэг тул хүрээн дотор нь хүлээнэ.
  const result = await running.run(seen, async () => await call());
  const name = route() ?? '';
  const repeated = [...seen].filter(([text, n]) => n > 1 && !HOUSEKEEPING.test(text));
  if (repeated.length > 0 && !(name in ALLOWED)) {
    const list = repeated.map(([text, n]) => `${String(n)} удаа: ${text.replace(/\s+/g, ' ').slice(0, 200)}`).join('\n');
    throw new Error(`${name}: ижил асуулга давтагдлаа (N+1?). Нэг асуулгаар уншина уу.\n${list}`);
  }
  return result;
}

/** Нэг дуудлагын өөрийн асуулгууд. Тоологч өөрөө ажиллаж байгааг шалгахад. */
export async function statementsOf(call: () => PromiseLike<unknown>): Promise<string[]> {
  const seen = new Map<string, number>();
  await running.run(seen, async () => await call());
  return [...seen.keys()].filter((text) => !HOUSEKEEPING.test(text));
}
