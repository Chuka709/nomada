// Энэ хөтчийн push бүртгэл (M02): Nomada хаалттай байхад ч анхааруулга хүрнэ. Харуулах нь `public/alert-sw.js`-д.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { addPushDevice, getMine, removePushDevice } from '@/notifications/notifications-api';

const SW = '/alert-sw.js';
/** Хуудасгүй хүрээ: service worker аль ч хуудсыг удирдахгүй. */
const SCOPE = '/alert-push/';
const KEY = 'nomada.alert-push';
const CHANGED = 'nomada:alert-push';
const READY_MS = 15_000;
const RENEW_MS = 12 * 3_600_000;
/** Гарахад үүнээс удаан хүлээлгэхгүй. */
const LEAVE_MS = 2_000;

const Saved = z.object({ id: z.string(), user: z.string(), at: z.number(), session: z.string().optional() });
type Saved = z.infer<typeof Saved>;

export function parsePush(raw: string | null): Saved | null {
  try {
    return Saved.safeParse(JSON.parse(raw ?? 'null')).data ?? null;
  } catch {
    return null;
  }
}
export function rawPush(): string {
  try {
    return window.localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}
function write(s: Saved | null): void {
  try {
    if (s) window.localStorage.setItem(KEY, JSON.stringify(s));
    else window.localStorage.removeItem(KEY);
  } catch {
    // Хадгалах боломжгүй хөтөч: дараагийн нээлтэд унтраалттай харагдана.
  }
  window.dispatchEvent(new Event(CHANGED));
}
export function watchPush(f: () => void): () => void {
  window.addEventListener('storage', f);
  window.addEventListener(CHANGED, f);
  return () => {
    window.removeEventListener('storage', f);
    window.removeEventListener(CHANGED, f);
  };
}

export const pushSupported = (): boolean =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const registration = (): Promise<ServiceWorkerRegistration | undefined> =>
  navigator.serviceWorker.getRegistration(SCOPE);

const bytes = (base64url: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(base64url.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const same = (a: ArrayBuffer | null | undefined, b: Uint8Array): boolean => {
  if (a?.byteLength !== b.length) return false;
  const x = new Uint8Array(a);
  return b.every((v, i) => x[i] === v);
};
/** `navigator.serviceWorker.ready` энд болохгүй: хуудас энэ хүрээнд ордоггүй. */
async function active(r: ServiceWorkerRegistration): Promise<void> {
  const sw = r.installing ?? r.waiting;
  if (r.active || !sw) return;
  await new Promise<void>((done, fail) => {
    const timer = setTimeout(() => {
      fail(new Error(t('service worker идэвхжсэнгүй')));
    }, READY_MS);
    sw.addEventListener('statechange', () => {
      if (sw.state !== 'activated' && sw.state !== 'redundant') return;
      clearTimeout(timer);
      if (sw.state === 'activated') done();
      else fail(new Error(t('service worker суусангүй')));
    });
  });
}

/** Зөвшөөрөл авсны дараа дуудна. Давтан дуудахад аюулгүй. */
export async function enablePush(publicKey: string, user: string, session?: string): Promise<void> {
  const r = await navigator.serviceWorker.register(SW, { scope: SCOPE, updateViaCache: 'none' });
  await active(r);
  const key = bytes(publicKey);
  let sub = await r.pushManager.getSubscription();
  // Түлхүүр солигдсон, эсвэл өмнө нь өөр хүн нэвтэрч байсан: хуучин хаяг руу нь ирэх ёсгүй.
  if (sub && (!same(sub.options.applicationServerKey, key) || parsePush(rawPush())?.user !== user)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys } = sub.toJSON();
  if (!endpoint || !keys?.['p256dh'] || !keys['auth']) throw new Error(t('push: бүртгэл дутуу'));
  const id = await addPushDevice({ endpoint, p256dh: keys['p256dh'], auth: keys['auth'] });
  write({ id, user, at: Date.now(), ...(session ? { session } : {}) });
}

/** Хөтөч дээрх бүртгэлийг эхэлж цуцална: серверт хүрээгүй ч мэдэгдэл дахин ирэхгүй. */
export async function disablePush(): Promise<void> {
  const saved = parsePush(rawPush());
  write(null);
  if (!pushSupported()) return;
  await (await (await registration())?.pushManager.getSubscription())?.unsubscribe();
  if (saved) await removePushDevice(saved.id);
}

/** Гарахын өмнө: дараагийн хүнд өмнөх хүний анхааруулга харагдахгүй. */
export const leavePush = (): Promise<void> =>
  Promise.race([
    disablePush().catch((err: unknown) => {
      console.warn('Push бүртгэл бүрэн цуцлагдсангүй:', err);
    }),
    new Promise<void>((r) => setTimeout(r, LEAVE_MS)),
  ]);

/**
 * Хуудас нээгдэхэд: өөр хүн нэвтэрсэн бол цуцална, хааяа бүртгэлээ сэргээнэ. Дахин нэвтэрсэн бол шинэ session-д нь холбоно:
 * тэр төхөөрөмжийг гаргахад мэдэгдэл нь ч зогсдог байх ёстой.
 */
export async function syncPush(user: string, session: string | null): Promise<void> {
  const saved = parsePush(rawPush());
  if (!saved || !pushSupported()) return;
  if (saved.user !== user || Notification.permission !== 'granted') {
    await disablePush();
    return;
  }
  const known = session === null || saved.session === session;
  if (known && Date.now() - saved.at < RENEW_MS && (await (await registration())?.pushManager.getSubscription()))
    return;
  const key = (await getMine()).push?.public_key;
  if (key) await enablePush(key, user, session ?? saved.session);
}

/** Далд хуудас мэдэгдлээ push-ийнхтэй нэг газар гаргавал ижил tag-тай нь давхардахгүй. */
export async function pushRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  return parsePush(rawPush()) && pushSupported() ? registration() : undefined;
}

/** Мэдэгдэл дээр дарахад service worker нээлттэй хуудсанд зам өгнө. */
export function onPushOpen(open: (path: string) => void): () => void {
  if (!('serviceWorker' in navigator)) return () => undefined;
  const heard = (e: MessageEvent<unknown>) => {
    const d = z.object({ open: z.string().regex(/^\/(?![/\\])/) }).safeParse(e.data);
    if (d.success) open(d.data.open);
  };
  navigator.serviceWorker.addEventListener('message', heard);
  return () => {
    navigator.serviceWorker.removeEventListener('message', heard);
  };
}
