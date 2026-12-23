// Web Push (ADR-0022 §7). Мэдэгдлийг харуулах, дарахад нээх нь `public/sw.js`-д.
import type { Push, PushDevice } from './types';

/** Анхны нээлтэд service worker файлуудаа татаж дуустал. */
const READY_MS = 30_000;

const supported = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const ready = (): Promise<ServiceWorkerRegistration> =>
  Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, fail) => {
      setTimeout(() => {
        fail(new Error('service worker бэлэн биш'));
      }, READY_MS);
    }),
  ]);
const registration = (): Promise<ServiceWorkerRegistration | undefined> =>
  navigator.serviceWorker.getRegistration('/m/');
const bytes = (base64url: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(base64url.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const same = (a: ArrayBuffer | null | undefined, b: Uint8Array): boolean => {
  if (a?.byteLength !== b.length) return false;
  const x = new Uint8Array(a);
  return b.every((v, i) => x[i] === v);
};
const permission = (): NotificationPermission => Notification.permission;

export const push: Push = {
  permission() {
    if (!supported()) return 'unsupported';
    const p = permission();
    return p === 'default' ? 'ask' : p;
  },
  async subscribe(publicKey, fresh) {
    // Safari зөвхөн товч дарсны шууд дараа асуулгана: өмнө нь юу ч хүлээхгүй.
    if (permission() !== 'granted' && (await Notification.requestPermission()) !== 'granted') return null;
    const { pushManager } = await ready();
    const key = bytes(publicKey);
    let sub = await pushManager.getSubscription();
    if (sub && (fresh || !same(sub.options.applicationServerKey, key))) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const { endpoint, keys } = sub.toJSON();
    if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('push: бүртгэл дутуу');
    return { endpoint, p256dh: keys.p256dh, auth: keys.auth } satisfies PushDevice;
  },
  async unsubscribe() {
    if (!supported()) return;
    const sub = await (await registration())?.pushManager.getSubscription();
    await sub?.unsubscribe();
  },
  async clear(kind) {
    if (!supported()) return;
    const shown = (await (await registration())?.getNotifications({ tag: kind })) ?? [];
    for (const n of shown) n.close();
  },
  onOpen(listener) {
    if (!('serviceWorker' in navigator)) return () => undefined;
    const heard = (e: MessageEvent<unknown>) => {
      const d = e.data;
      if (typeof d === 'object' && d !== null && 'open' in d && (d.open === 'message' || d.open === 'route'))
        listener(d.open);
    };
    navigator.serviceWorker.addEventListener('message', heard);
    return () => {
      navigator.serviceWorker.removeEventListener('message', heard);
    };
  },
};
