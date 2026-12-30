// Жолоочийн ажлын төлөв: хадгалсан хуулбар → сүлжээнээс шинэчлэл → илгээгдээгүй үйлдлүүд дээр нь.
import { useRouter } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  type ChatMessage,
  getProfile,
  getRoutes,
  type MyOrder,
  type MyRoute,
  MyRoutes,
  type MyStop,
  Profile,
} from './api';
import { capabilities } from './capabilities';
import { CHAT_KEYS } from './chat-list';
import { dayOffset } from './dates';
import { takeOnLogin } from './my-unit';
import {
  discard,
  enqueue,
  fileKey,
  flush,
  isOpen,
  type Item,
  markReview,
  type NewItem,
  overlay,
  pending,
  queuedFiles,
  retry,
} from './queue';
import { t } from '@/i18n/t';

const PROFILE = 'profile';
const routesKey = (driver: string): string => `routes:${driver}`;
export const draftKey = (order: string): string => `draft:${order}`;
const REFRESH_MS = 60_000;

export interface Work {
  profile: Profile;
  /** `null` — хараахан нэг ч удаа ачаалагдаагүй. */
  routes: MyRoute[] | null;
  items: Item[];
  /** Сүүлийн синкийн алдаа. */
  error: ApiError | null;
  /** Сервер өөрчлөлтийн улмаас хийгээгүй үйлдлийн тайлбар. */
  notice: string | null;
  /** Сүүлийн шинэчлэлийн мөч: «өнөөдөр» шөнө дундаар солигдоно. */
  now: number;
  clearNotice: () => void;
  act: (item: NewItem) => Promise<void>;
  /** Нэг даралтын үйлдэл: утсанд хадгалж чадаагүй бол `notice`-оор хэлнэ. */
  tap: (item: NewItem) => Promise<void>;
  resend: () => Promise<void>;
  /** Татгалзсан мессежийг хасна. */
  discard: (message: string) => Promise<void>;
  sync: () => Promise<void>;
  signOut: () => Promise<void>;
}
interface State {
  profile: Profile | null;
  routes: MyRoute[] | null;
  items: Item[];
  error: ApiError | null;
  notice: string | null;
  now: number;
}
const Context = createContext<{ work: Work | null; state: State; sync: () => Promise<void> } | null>(null);
/** Дараалалд байсан мессеж серверт очсон: чат нь шууд харуулна. */
const deliveries = new Set<(m: ChatMessage) => void>();
export function onDelivered(listener: (m: ChatMessage) => void): () => void {
  deliveries.add(listener);
  return () => {
    deliveries.delete(listener);
  };
}
const asError = (err: unknown): ApiError =>
  err instanceof ApiError ? err : new ApiError('server', t('Утасны санах ойд алдаа гарлаа. Аппаа дахин нээнэ үү'));

export function WorkProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<State>(() => ({
    profile: null,
    routes: null,
    items: [],
    error: null,
    notice: null,
    now: Date.now(),
  }));
  const merge = useCallback((s: Partial<State>) => {
    setState((old) => ({ ...old, ...s }));
  }, []);
  const running = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  /** Хадгалсан профайлгүй эхэлсэн: дөнгөж нэвтэрсэн. */
  const entered = useRef(false);

  const round = useCallback(async () => {
    merge({ now: Date.now() });
    const saved = Profile.safeParse(await capabilities.store.get(PROFILE));
    let profile = saved.success ? saved.data : null;
    if (profile) {
      const cached = MyRoutes.safeParse(await capabilities.store.get(routesKey(profile.id)));
      merge({ profile, routes: cached.success ? cached.data : null, items: await pending(profile.id) });
    }
    if (!profile) entered.current = true;
    let fresh = await getProfile();
    // Өөр жолооч нэвтэрсэн: өмнөхийнх нь ажлын жагсаалт үлдэхгүй, илгээгээгүй үйлдэл нь эзнээ хүлээнэ.
    if (profile && profile.id !== fresh.id) {
      await forget();
      entered.current = true;
    }
    if (entered.current && fresh.consent.accepted_at) {
      if (await takeOnLogin(fresh)) fresh = await getProfile();
      entered.current = false;
    }
    profile = fresh;
    const { id } = fresh;
    await capabilities.store.set(PROFILE, fresh);
    capabilities.lastLogin.set(fresh.login);
    capabilities.lastMode.set('driver');
    merge({ profile, items: await pending(id) });
    if (!fresh.consent.accepted_at) return;
    const stops: ApiError[] = [];
    await capabilities.exclusive(`flush.${id}`, async () => {
      const stop = await flush(id, async (item, result) => {
        if ('seq' in result) {
          for (const tell of deliveries) tell(result);
          return;
        }
        if (result.result === 'skipped') merge({ notice: t('{0}: диспетчер өөрчилсөн тул хэрэгжээгүй', item.label) });
        // Шинэ жагсаалт ирэх хүртэл хийсэн нь буцаж «хийгээгүй» болж харагдахгүй.
        const old = MyRoutes.safeParse(await capabilities.store.get(routesKey(id)));
        if (old.success && result.result !== 'skipped') {
          const routes =
            result.result === 'review' && 'order_id' in item
              ? markReview(old.data, item.order_id)
              : overlay(old.data, [item]);
          await capabilities.store.set(routesKey(id), routes);
          merge({ routes });
        }
      });
      if (stop) stops.push(stop);
    });
    const items = await pending(id);
    merge({ items });
    const [stop] = stops;
    // Зөвхөн чат үлдсэн бол (том зураг, удаан сүлжээ) маршрутаа шинэчилсээр байна.
    if (stop && items.some((i) => i.kind !== 'message' && i.problem === null)) throw stop;
    const routes = await getRoutes();
    await capabilities.store.set(routesKey(id), routes);
    await dropDrafts(routes);
    merge({ routes, error: null, items: await pending(id) });
    if (stop) throw stop;
  }, [merge]);

  const sync = useCallback((): Promise<void> => {
    if (running.current) {
      again.current = true;
      return running.current;
    }
    const loop = async () => {
      do {
        again.current = false;
        try {
          await round();
          merge({ error: null });
        } catch (err) {
          const error = asError(err);
          // Эрх дууссан, хаагдсан утсанд харилцагчийн мэдээлэл үлдэхгүй. Илгээгдээгүй үйлдэл үлдэнэ.
          if (error.kind === 'signed_out' || error.kind === 'blocked') await forget().catch(() => undefined);
          // Дахин нэвтрэхэд «дөнгөж нэвтэрсэн» гэж танина.
          if (error.kind === 'signed_out') await capabilities.store.remove([PROFILE]).catch(() => undefined);
          // Зөвхөн нэвтрэлт дууссан үед гарна; сүлжээгүй бол хадгалснаараа ажиллана.
          if (error.kind === 'signed_out') router.replace('/login');
          else merge({ error });
        }
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- await-ийн хооронд өөр дуудлага өөрчилнө
      } while (again.current);
    };
    running.current = loop().finally(() => {
      running.current = null;
    });
    return running.current;
  }, [merge, round, router]);

  useEffect(() => {
    const go = () => {
      void sync();
    };
    go();
    const timer = setInterval(go, REFRESH_MS);
    const off = capabilities.onWake(go);
    return () => {
      clearInterval(timer);
      off();
    };
  }, [sync]);

  const work = useMemo<Work | null>(() => {
    const { profile } = state;
    if (!profile) return null;
    const { id } = profile;
    const act = async (item: NewItem) => {
      await enqueue(id, item);
      merge({ items: await pending(id) });
      void sync();
    };
    return {
      profile,
      // Хадгалсан жагсаалт хоносон байж болно: `day`-г утасны одоогийн цагаар дахин бодно.
      routes:
        state.routes &&
        overlay(state.routes, state.items).map((r) => ({ ...r, day: dayOffset(r.date, state.now, profile.timezone) })),
      items: state.items,
      error: state.error,
      notice: state.notice,
      now: state.now,
      clearNotice: () => {
        merge({ notice: null });
      },
      sync,
      act,
      tap: (item) =>
        act(item).catch(() => {
          merge({ notice: t('{0}: утсанд хадгалж чадсангүй. Санах ойгоо шалгаад дахин дарна уу', item.label) });
        }),
      async resend() {
        await retry(id);
        merge({ items: await pending(id) });
        await sync();
      },
      async discard(message) {
        await discard(id, message);
        merge({ items: await pending(id) });
      },
      async signOut() {
        await capabilities.signOut();
        // Дараагийн нэвтрэлт дахин бүртгүүлнэ (`push.tsx`).
        await capabilities.push.unsubscribe().catch(() => undefined);
        // Харилцагчийн утас, хаяг, ноорог зураг утсанд үлдэхгүй. Илгээгдээгүй үйлдэл, зураг нь үлдэнэ.
        const left = await pending(id);
        const queued = await queuedFiles();
        const files = (await capabilities.store.keys('file:')).filter((k) => !queued.has(k.slice(fileKey('').length)));
        await capabilities.store.remove([
          PROFILE,
          routesKey(id),
          ...(await capabilities.store.keys('draft:')),
          ...(await capabilities.store.keys(CHAT_KEYS)),
          ...files,
          ...(left.length === 0 ? [`queue:${id}`] : []),
        ]);
        router.replace('/login');
      },
    };
  }, [state, merge, router, sync]);
  return <Context.Provider value={{ work, state, sync }}>{children}</Context.Provider>;
}

const forget = async (): Promise<void> =>
  capabilities.store.remove([
    ...(await capabilities.store.keys('routes:')),
    ...(await capabilities.store.keys(CHAT_KEYS)),
  ]);

/** Дууссан, эсвэл надад байхаа больсон захиалгын ноорог. */
async function dropDrafts(routes: readonly MyRoute[]): Promise<void> {
  const queued = await queuedFiles();
  const open = new Set(
    routes.flatMap((r) => r.stops.flatMap((s) => s.orders.filter((o) => isOpen(o.status)).map((o) => draftKey(o.id)))),
  );
  for (const k of await capabilities.store.keys('draft:')) {
    if (open.has(k)) continue;
    const draft = await capabilities.store.get(k);
    const photos =
      typeof draft === 'object' && draft !== null && 'photos' in draft && Array.isArray(draft.photos)
        ? draft.photos.map(String)
        : [];
    await capabilities.store.remove([k, ...photos.filter((p) => !queued.has(p)).map(fileKey)]);
  }
}

export function useWorkState() {
  const c = useContext(Context);
  if (!c) throw new Error('WorkProvider');
  return c;
}
export function useWork(): Work {
  const { work } = useWorkState();
  if (!work) throw new Error('useWork: ачаалагдаагүй');
  return work;
}
export function findOrder(
  routes: readonly MyRoute[] | null,
  id: string,
): { order: MyOrder; stop: MyStop; route: MyRoute } | null {
  for (const route of routes ?? [])
    for (const stop of route.stops) {
      const order = stop.orders.find((o) => o.id === id && o.action === 'dropoff');
      if (order) return { order, stop, route };
    }
  return null;
}
