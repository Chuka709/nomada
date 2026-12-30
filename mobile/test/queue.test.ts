import { beforeEach, describe, expect, it, vi } from 'vitest';

const kv = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@/capabilities', () => {
  let n = 0;
  return {
    capabilities: {
      apiBase: '/m/api',
      newId: () => `id${++n}`,
      store: {
        get: (k: string) => Promise.resolve(kv.get(k)),
        keys: (p: string) => Promise.resolve([...kv.keys()].filter((k) => k.startsWith(p))),
        set: (k: string, v: unknown) => Promise.resolve(void kv.set(k, structuredClone(v))),
        update: (k: string, f: (o: unknown) => unknown) =>
          Promise.resolve(void kv.set(k, structuredClone(f(kv.get(k))))),
        remove: (ks: string[]) => {
          for (const k of ks) kv.delete(k);
          return Promise.resolve();
        },
      },
    },
  };
});
import type { ChatFile, MyOrder, MyRoute, MyStop } from '@/api';
import { currentStop, routeStep, stopDone, stopTitle } from '@/progress';
import { discard, enqueue, flush, type NewItem, markReview, overlay, pending, queuedFiles, retry } from '@/queue';

const order = (
  id: string,
  status: MyOrder['status'] = 'in_progress',
  action: MyOrder['action'] = 'dropoff',
): MyOrder => ({
  id,
  number: 1,
  action,
  status,
  review: false,
  customer: null,
  phone: null,
  goods: null,
  weight_kg: null,
  volume_m3: null,
  note: null,
  from: null,
  to: null,
});
const stop = (id: string, ...orders: MyOrder[]): MyStop => ({
  id,
  name: id,
  address: id,
  location: { lat: 47, lon: 106 },
  plan_arrive_at: null,
  eta_arrive_at: null,
  arrived_at: null,
  departed_at: null,
  orders,
});
const route = (started: boolean, ...stops: MyStop[]): MyRoute => ({
  id: 'r',
  date: '2026-12-23',
  day: 0,
  start_at: '2026-12-23T01:00:00Z',
  started_at: started ? '2026-12-23T01:05:00Z' : null,
  start_name: null,
  return_to_start: false,
  note: null,
  stops,
});
const deliver = (id: string, photos: string[] = []): NewItem => ({
  kind: 'deliver',
  order_id: id,
  label: id,
  proof: { recipient: 'Бат', note: null, photos, signature: null },
});
const fetched = vi.spyOn(globalThis, 'fetch');
const reply = (status: number, body: unknown = { result: 'applied', problem: null }) => {
  fetched.mockResolvedValueOnce(new Response(status === 204 ? null : JSON.stringify(body), { status }));
};
const bodies = () =>
  fetched.mock.calls.map(
    ([url, init]) =>
      [url, typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null] as const,
  );
const none = () => undefined;

beforeEach(() => {
  kv.clear();
  fetched.mockReset();
});

describe('дараалал', () => {
  it('дарааллаар, зургаа эхэлж; илгээсний дараа утаснаас арилна', async () => {
    kv.set('file:f1', new Blob(['x'], { type: 'image/jpeg' }));
    await enqueue('d', { kind: 'start', route_id: 'r', label: 'a' });
    await enqueue('d', deliver('o1', ['f1']));
    reply(200);
    reply(204);
    reply(200, { result: 'review', problem: 'status' });
    const seen: string[] = [];
    expect(await flush('d', (i, r) => void seen.push(`${i.kind}:${'result' in r ? r.result : r.seq}`))).toBeNull();
    expect(seen).toEqual(['start:applied', 'deliver:review']);
    const [first, file, last] = bodies();
    expect(first?.[1]).toMatchObject({ kind: 'start', route_id: 'r' });
    expect(Object.keys(first?.[1] ?? {}).sort()).toEqual(['action_id', 'kind', 'occurred_at', 'route_id', 'sent_at']);
    expect(file?.[0]).toBe('/m/api/my/orders/o1/files/f1');
    expect(Object.keys(last?.[1] ?? {}).sort()).toEqual([
      'action_id',
      'kind',
      'occurred_at',
      'order_id',
      'proof',
      'sent_at',
    ]);
    expect(await pending('d')).toEqual([]);
    expect(kv.has('file:f1')).toBe(false);
  });

  it.each([[0], [401], [403], [426], [429], [500], [503]])(
    '%i: зогсоод бүгд хэвээр, ижил id-аар дахин',
    async (status) => {
      await enqueue('d', deliver('o1'));
      await enqueue('d', deliver('o2'));
      if (status === 0) fetched.mockRejectedValueOnce(new TypeError('network'));
      else reply(status, {});
      expect(await flush('d', none)).not.toBeNull();
      expect(fetched).toHaveBeenCalledTimes(1);
      expect((await pending('d')).map((i) => i.problem)).toEqual([null, null]);
      reply(200);
      reply(200);
      expect(await flush('d', none)).toBeNull();
      const [a, b] = bodies();
      expect(b?.[1]?.['action_id']).toBe(a?.[1]?.['action_id']);
      expect(b?.[1]?.['occurred_at']).toBe(a?.[1]?.['occurred_at']);
    },
  );

  it('зураг илгээгдээд сүлжээ тасарвал дахин илгээхгүй', async () => {
    kv.set('file:f1', new Blob(['x'], { type: 'image/jpeg' }));
    await enqueue('d', deliver('o1', ['f1']));
    reply(204);
    fetched.mockRejectedValueOnce(new TypeError('network'));
    expect(await flush('d', none)).toMatchObject({ kind: 'offline' });
    expect(kv.has('file:f1')).toBe(true);
    reply(200);
    expect(await flush('d', none)).toBeNull();
    expect(bodies().filter(([u]) => typeof u === 'string' && u.includes('/files/'))).toHaveLength(1);
  });

  it('татгалзсан нь тайлбартай үлдэж, дараагийнхыг саатуулахгүй; дахин оролдож болно', async () => {
    await enqueue('d', deliver('o1'));
    await enqueue('d', deliver('o2'));
    reply(404, { detail: 'Захиалга олдсонгүй' });
    reply(200);
    expect(await flush('d', none)).toBeNull();
    expect(await pending('d')).toMatchObject([{ order_id: 'o1', problem: 'Захиалга олдсонгүй' }]);
    await flush('d', none);
    expect(fetched).toHaveBeenCalledTimes(2);
    await retry('d');
    reply(200);
    await flush('d', none);
    expect(await pending('d')).toEqual([]);
  });

  it('утаснаас зураг устсан бол хүргэлт алга болохгүй', async () => {
    await enqueue('d', deliver('o1', ['алга']));
    expect(await flush('d', none)).toBeNull();
    expect((await pending('d'))[0]?.problem).toContain('Зураг');
  });

  it('хоёр дарсан товч нэг үйлдэл; хүргэлт давхардсан гэж хаягдахгүй', async () => {
    const tap: NewItem = { kind: 'arrive', route_id: 'r', stop_id: 's', label: '' };
    await enqueue('d', tap);
    await enqueue('d', tap);
    await enqueue('d', { ...tap, stop_id: 's2' });
    await enqueue('d', deliver('o1'));
    await enqueue('d', deliver('o1'));
    expect(await pending('d')).toHaveLength(4);
  });

  it('жолооч бүр өөрийн дараалалтай', async () => {
    await enqueue('d', deliver('o1'));
    expect(await pending('e')).toEqual([]);
    await enqueue('e', deliver('o2', ['f2']));
    await enqueue('d', deliver('o3', ['f3']));
    expect(await queuedFiles()).toEqual(new Set(['f2', 'f3']));
  });
});

describe('чатын мессеж', () => {
  const message = (body: string | null, photo: string | null = null, file: ChatFile = null): NewItem => ({
    kind: 'message',
    body,
    photo,
    file,
    order: { id: 'o', number: 5 },
    label: 'Мессеж',
  });
  const stored = { seq: 7, id: 'x', sender: 'driver', author: null, body: 'За', photo: false, order: null };
  const done = { ...stored, written_at: '2026-12-23T01:00:00Z', received_at: '2026-12-23T01:00:00Z' };

  it('бичвэр, зураг өөрийн id, бичсэн цагтай очно', async () => {
    kv.set('file:p', new Blob(['x'], { type: 'image/jpeg' }));
    await enqueue('d', message('За'));
    await enqueue('d', message(null, 'p'));
    const [text, photo] = await pending('d');
    reply(200, done);
    reply(200, done);
    const seen: unknown[] = [];
    expect(await flush('d', (_, r) => void seen.push('seq' in r && r.seq))).toBeNull();
    expect(seen).toEqual([7, 7]);
    const [a, b] = bodies();
    expect(a?.[0]).toBe('/m/api/my/messages');
    expect(a?.[1]).toMatchObject({ id: text?.id, body: 'За', order_id: 'o', written_at: text?.occurred_at });
    const url = new URL(b?.[0] as string, 'http://x');
    expect(url.pathname).toBe(`/m/api/my/messages/${photo?.id ?? ''}`);
    expect([...url.searchParams.keys()].sort()).toEqual(['order_id', 'sent_at', 'written_at']);
    expect(fetched.mock.calls[1]?.[1]?.method).toBe('PUT');
    expect(kv.has('file:p')).toBe(false);
  });

  it('файл нэртэйгээ очно; `file` талбаргүй хуучин дараалал уншигдана', async () => {
    kv.set('file:p', new Blob(['x'], { type: 'application/pdf' }));
    await enqueue('d', message(null, 'p', { name: 'Падаан.pdf', size: 1 }));
    reply(200, done);
    expect(await flush('d', () => undefined)).toBeNull();
    const sent = new Headers(fetched.mock.calls[0]?.[1]?.headers);
    expect(sent.get('content-type')).toBe('application/pdf');
    expect(sent.get('x-file-name')).toBe(encodeURIComponent('Падаан.pdf'));
    await enqueue('d', message('За'));
    kv.set(
      'queue:d',
      (kv.get('queue:d') as object[]).map((i) => ({ ...i, file: undefined })),
    );
    expect((await pending('d'))[0]).toMatchObject({ body: 'За', file: null });
  });

  it('хүргэлтийн үйлдэл чатыг хүлээхгүй', async () => {
    await enqueue('d', message('За'));
    await enqueue('d', deliver('o1'));
    reply(200);
    fetched.mockRejectedValueOnce(new TypeError('network'));
    expect(await flush('d', none)).toMatchObject({ kind: 'offline' });
    expect((await pending('d')).map((i) => i.kind)).toEqual(['message']);
  });

  it('татгалзсан мессежийг хасч болно, хүргэлтийг болохгүй', async () => {
    kv.set('file:p', new Blob(['x']));
    await enqueue('d', message(null, 'p'));
    await enqueue('d', deliver('o1'));
    const [m, o] = await pending('d');
    await discard('d', o?.id ?? '');
    await discard('d', m?.id ?? '');
    expect((await pending('d')).map((i) => i.kind)).toEqual(['deliver']);
    expect(kv.has('file:p')).toBe(false);
  });
});

describe('дэлгэц дээрх явц', () => {
  it('илгээгдээгүй үйлдэл шууд харагдана, дууссаныг дарж бичихгүй', async () => {
    const r = route(false, stop('s1', order('o1', 'accepted')), stop('s2', order('o2', 'cancelled')));
    expect(routeStep(r)).toBe('start');
    await enqueue('d', { kind: 'start', route_id: 'r', label: '' });
    await enqueue('d', { kind: 'arrive', route_id: 'r', stop_id: 's1', label: '' });
    const [mid] = overlay([r], await pending('d'));
    expect(mid && currentStop(mid)).toMatchObject({ id: 's1', orders: [{ status: 'in_progress' }] });
    expect(mid && currentStop(mid)?.arrived_at).not.toBeNull();
    await enqueue('d', deliver('o1'));
    await enqueue('d', deliver('o2'));
    const [end] = overlay([r], await pending('d'));
    expect(end?.stops.map((s) => s.orders[0]?.status)).toEqual(['delivered', 'cancelled']);
    expect(end && currentStop(end)).toBeNull();
    expect(r.started_at).toBeNull();
  });

  it('диспетчер шалгаж буй нь зөвхөн тухайн захиалгад', () => {
    const [r] = markReview([route(true, stop('s', order('a'), order('b')))], 'a');
    expect(r?.stops[0]?.orders.map((o) => o.review)).toEqual([true, false]);
  });

  it('цэгийн гарчиг', () => {
    const a = { ...stop('s', { ...order('a'), customer: 'Номин' }), name: null, address: 'СБД' };
    expect(stopTitle(a)).toBe('Номин');
    expect(stopTitle({ ...a, orders: [...a.orders, { ...order('b'), customer: 'Өөр' }] })).toBe('СБД');
    expect(stopTitle({ ...a, orders: [order('a')] })).toBe('СБД');
    expect(stopTitle({ ...a, name: 'Салбар 3' })).toBe('Салбар 3');
  });

  it('ачих цэг явсны дараа дуусна; дараалал', () => {
    const load = stop('s1', order('o1', 'in_progress', 'pickup'));
    expect(stopDone(load)).toBe(false);
    expect(stopDone({ ...load, departed_at: '2026-12-23T02:00:00Z' })).toBe(true);
    expect(routeStep(route(false, stop('s', order('a', 'assigned'))))).toBe('accept');
    // Замд гарсны дараа нэмсэн захиалга.
    expect(routeStep(route(true, stop('s', order('a', 'assigned'))))).toBe('start');
    expect(routeStep(route(true, stop('s', order('a'))))).toBeNull();
  });
});
