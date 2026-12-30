// Сүлжээгүй дараалал (ADR-0022 §5). Үйлдэл бүр эхлээд утсанд бичигдэж, дараа нь дарааллаараа илгээгдэнэ. Сервер хүлээж
// авсны дараа л устана; татгалзсаныг ч чимээгүй хаяхгүй: `problem`-той үлдэж, жолоочид харагдана.
import { z } from 'zod';
import {
  type ActionResult,
  ApiError,
  ChatFile,
  type ChatMessage,
  type MyRoute,
  putFile,
  sendAction,
  sendFile,
  sendText,
} from './api';
import { capabilities } from './capabilities';
import { t } from '@/i18n/t';

const Base = { id: z.string(), occurred_at: z.string(), label: z.string(), problem: z.string().nullable() };
const Proof = z.object({
  recipient: z.string().nullable(),
  note: z.string().nullable(),
  photos: z.array(z.string()),
  signature: z.string().nullable(),
});
export type Proof = z.infer<typeof Proof>;
const Item = z.discriminatedUnion('kind', [
  z.object({ ...Base, kind: z.enum(['accept', 'start']), route_id: z.string() }),
  z.object({ ...Base, kind: z.enum(['arrive', 'depart']), route_id: z.string(), stop_id: z.string() }),
  z.object({ ...Base, kind: z.literal('deliver'), order_id: z.string(), proof: Proof, sent: z.array(z.string()) }),
  z.object({
    ...Base,
    kind: z.literal('fail'),
    order_id: z.string(),
    reason: z.string(),
    note: z.string().nullable(),
  }),
  // Чат: бичвэр, зураг эсвэл файл (`photo` — утсан дээрх хуулбар; зураг биш бол `file` — нэр, хэмжээ). `id` нь мессежийн дугаар.
  z.object({
    ...Base,
    kind: z.literal('message'),
    body: z.string().nullable(),
    photo: z.string().nullable(),
    file: ChatFile,
    order: z.object({ id: z.string(), number: z.number() }).nullable(),
  }),
]);
export type Item = z.infer<typeof Item>;
export type MessageItem = Extract<Item, { kind: 'message' }>;
type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never;
export type NewItem = Without<Item, 'id' | 'occurred_at' | 'problem' | 'sent'>;

const Items = z.array(Item);
const key = (driver: string): string => `queue:${driver}`;
export const fileKey = (id: string): string => `file:${id}`;
export function filesOf(i: Item): string[] {
  if (i.kind === 'message') return i.photo ? [i.photo] : [];
  return i.kind === 'deliver' ? [...i.proof.photos, ...(i.proof.signature ? [i.proof.signature] : [])] : [];
}

export async function pending(driver: string): Promise<Item[]> {
  const raw = await capabilities.store.get(key(driver));
  return raw === undefined ? [] : Items.parse(raw);
}
/** Утсан дээрх БҮХ жолоочийн илгээгдээгүй зураг: нэг утсыг ээлжилж хэрэглэхэд нөгөөгийнхийг устгахгүй. */
export async function queuedFiles(): Promise<Set<string>> {
  const out = new Set<string>();
  for (const k of await capabilities.store.keys(key('')))
    for (const f of (await pending(k.slice(key('').length))).flatMap(filesOf)) out.add(f);
  return out;
}
const change = (driver: string, f: (items: Item[]) => Item[]): Promise<void> =>
  capabilities.store.update(key(driver), (old) => f(old === undefined ? [] : Items.parse(old)));
const patch = (driver: string, id: string, f: (i: Item) => Item): Promise<void> =>
  change(driver, (items) => items.map((i) => (i.id === id ? f(i) : i)));

/** Нэг товчийг хоёр дарсан: цэг, маршрутын үйлдэл давхардахгүй. */
const sameTap = (a: Item, b: Item): boolean =>
  a.kind === b.kind &&
  'route_id' in a &&
  'route_id' in b &&
  a.route_id === b.route_id &&
  ('stop_id' in a ? a.stop_id : null) === ('stop_id' in b ? b.stop_id : null);

/** Файлууд нь `fileKey`-ээр аль хэдийн хадгалагдсан байна. */
export async function enqueue(driver: string, item: NewItem): Promise<void> {
  const base = { id: capabilities.newId(), occurred_at: new Date().toISOString(), problem: null };
  const full: Item = item.kind === 'deliver' ? { ...item, ...base, sent: [] } : { ...item, ...base };
  await change(driver, (items) => (items.some((i) => sameTap(i, full)) ? items : [...items, full]));
}
/** Татгалзсаныг дахин оролдуулна. */
export const retry = (driver: string): Promise<void> =>
  change(driver, (items) => items.map((i) => ({ ...i, problem: null })));

/** Татгалзсан мессежийг жолооч өөрөө хасна. Хүргэлтийн үйлдлийг хасахгүй. */
export async function discard(driver: string, id: string): Promise<void> {
  const item = (await pending(driver)).find((i) => i.id === id && i.kind === 'message');
  if (!item) return;
  await change(driver, (items) => items.filter((i) => i.id !== id));
  await capabilities.store.remove(filesOf(item).map(fileKey));
}

async function fileOf(id: string, what = t('Зураг')): Promise<Blob> {
  const image = await capabilities.store.get(fileKey(id));
  if (!(image instanceof Blob)) throw new ApiError('rejected', t('{0} утаснаас устсан байна', what));
  return image;
}
function sendMessage(i: MessageItem): Promise<ChatMessage> {
  const m = {
    id: i.id,
    order_id: i.order?.id ?? null,
    written_at: i.occurred_at,
    sent_at: new Date().toISOString(),
  };
  return i.photo
    ? fileOf(i.photo, i.file ? t('Файл') : t('Зураг')).then((image) => sendFile(m, image, i.file?.name))
    : sendText({ ...m, body: i.body ?? '' });
}
async function send(driver: string, i: Item): Promise<ActionResult | ChatMessage> {
  if (i.kind === 'message') return sendMessage(i);
  if (i.kind === 'deliver') {
    for (const f of filesOf(i)) {
      if (i.sent.includes(f)) continue;
      await putFile(i.order_id, f, await fileOf(f));
      await patch(driver, i.id, (x) => (x.kind === 'deliver' ? { ...x, sent: [...x.sent, f] } : x));
    }
  }
  // Утсанд л хэрэгтэй талбарууд явахгүй.
  const local = { id: undefined, label: undefined, problem: undefined, sent: undefined };
  return sendAction({ ...i, ...local, action_id: i.id, sent_at: new Date().toISOString() });
}

export type Sent = (item: Item, result: ActionResult | ChatMessage) => Promise<void> | void;
/**
 * Дарааллаар илгээнэ. Сүлжээ, сервер, нэвтрэлтийн алдаанд зогсоод алдааг буцаана: дараалал хэвээр. Сервер бүр мөсөн
 * татгалзсаныг тэмдэглээд дараагийнх руу шилжинэ. Чат хамгийн сүүлд: том зураг хүргэлтийн үйлдлийг саатуулахгүй. `onSent` дууссаны дараа л үйлдэл устана.
 */
export async function flush(driver: string, onSent: Sent): Promise<ApiError | null> {
  const tried = new Set<string>();
  for (;;) {
    const ready = (await pending(driver)).filter((i) => i.problem === null && !tried.has(i.id));
    const item = ready.find((i) => i.kind !== 'message') ?? ready[0];
    if (!item) return null;
    try {
      const result = await send(driver, item);
      await onSent(item, result);
      await change(driver, (items) => items.filter((i) => i.id !== item.id));
      await capabilities.store.remove(filesOf(item).map(fileKey));
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.kind !== 'rejected' && err.kind !== 'gone') return err;
      // Дараагийн удаа зургийг нь дахин илгээнэ: сервер 7 хоногийн дараа хавсаргаагүй файлыг устгадаг.
      await patch(driver, item.id, (x) =>
        x.kind === 'deliver' ? { ...x, problem: err.message, sent: [] } : { ...x, problem: err.message },
      );
      tried.add(item.id);
    }
  }
}

/** Илгээгдээгүй үйлдлүүдийг жагсаалт дээр буулгана: сүлжээгүй ч дарсан нь шууд харагдана. */
export function overlay(routes: readonly MyRoute[], items: readonly Item[]): MyRoute[] {
  return items.reduce<MyRoute[]>((rs, i) => rs.map((r) => applyTo(r, i)), [...routes]);
}
function applyTo(r: MyRoute, i: Item): MyRoute {
  if (i.kind === 'message') return r;
  if (i.kind === 'deliver' || i.kind === 'fail') {
    const status = i.kind === 'deliver' ? 'delivered' : 'failed';
    return {
      ...r,
      stops: r.stops.map((s) => ({
        ...s,
        orders: s.orders.map((o) => (o.id === i.order_id && isOpen(o.status) ? { ...o, status } : o)),
      })),
    };
  }
  if (r.id !== i.route_id) return r;
  if (i.kind === 'arrive' || i.kind === 'depart') {
    return {
      ...r,
      stops: r.stops.map((s) =>
        s.id !== i.stop_id
          ? s
          : {
              ...s,
              arrived_at: s.arrived_at ?? i.occurred_at,
              departed_at: i.kind === 'depart' ? (s.departed_at ?? i.occurred_at) : s.departed_at,
            },
      ),
    };
  }
  const from = i.kind === 'accept' ? ['assigned'] : ['assigned', 'accepted'];
  const status = i.kind === 'accept' ? 'accepted' : 'in_progress';
  return {
    ...r,
    started_at: i.kind === 'start' ? (r.started_at ?? i.occurred_at) : r.started_at,
    stops: r.stops.map((s) => ({
      ...s,
      orders: s.orders.map((o) => (from.includes(o.status) ? { ...o, status } : o)),
    })),
  };
}
/** Диспетчер шийдэх хүртэл дахин тэмдэглүүлэхгүй. */
export const markReview = (routes: readonly MyRoute[], order: string): MyRoute[] =>
  routes.map((r) => ({
    ...r,
    stops: r.stops.map((s) => ({ ...s, orders: s.orders.map((o) => (o.id === order ? { ...o, review: true } : o)) })),
  }));
export const isOpen = (s: string): boolean => s === 'assigned' || s === 'accepted' || s === 'in_progress';
