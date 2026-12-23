import { takePhoto } from './photo.web';
import { push } from './push.web';
import { store } from './store.web';
import type { Capabilities, InstallHint, MapApp } from './types';

export { SignaturePad } from './SignaturePad';
export type { InstallHint, MapApp, PushDevice, PushPermission, Store } from './types';

const LAST_LOGIN = 'nomada.lastLogin';
interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
}

let pending: InstallEvent | null = null;
const listeners = new Set<(hint: InstallHint) => void>();
const installed = (): boolean =>
  window.matchMedia('(display-mode: standalone)').matches ||
  ('standalone' in navigator && navigator.standalone === true);
const isIos = (): boolean =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Mac') && navigator.maxTouchPoints > 1);
const hint = (): InstallHint => (installed() ? null : pending ? 'prompt' : isIos() ? 'ios' : null);
const announce = (): void => {
  for (const l of listeners) l(hint());
};

const MAPS: Record<MapApp, (lat: string, lon: string) => string> = {
  google: (lat, lon) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=driving`,
  '2gis': (lat, lon) => `https://2gis.com/directions/points/%7C${lon},${lat}`,
  waze: (lat, lon) => `https://waze.com/ul?ll=${lat},${lon}&navigate=yes`,
};

export const capabilities: Capabilities = {
  store,
  push,
  newId: () => crypto.randomUUID(),
  async exclusive(name, run) {
    if (!('locks' in navigator)) return run();
    await navigator.locks.request(`nomada.${name}`, { ifAvailable: true }, async (lock) => {
      if (lock) await run();
    });
  },
  onWake(listener) {
    const visible = () => {
      if (document.visibilityState === 'visible') listener();
    };
    window.addEventListener('online', listener);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', listener);
      document.removeEventListener('visibilitychange', visible);
    };
  },
  visible: () => document.visibilityState === 'visible',
  takePhoto,
  imageUri: (image) => URL.createObjectURL(image),
  releaseUri: (uri) => {
    URL.revokeObjectURL(uri);
  },
  openMap(app, to) {
    window.open(MAPS[app](to.lat.toFixed(6), to.lon.toFixed(6)), '_blank', 'noopener,noreferrer');
  },
  call(phone) {
    window.location.assign(`tel:${phone.replace(/[^\d+]/g, '')}`);
  },
  apiBase: '/m/api',
  signIn(login) {
    const q = new URLSearchParams({ to: '/m/home', ...(login ? { login } : {}) });
    window.location.assign(`/m/auth/login?${q.toString()}`);
  },
  async signOut() {
    const res = await fetch('/m/auth/logout', { method: 'POST', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`logout ${res.status}`);
  },
  inviteToken: () => window.location.hash.slice(1) || null,
  clearInvite() {
    window.history.replaceState(window.history.state, '', window.location.pathname);
  },
  signInFailed: () => new URLSearchParams(window.location.search).has('failed'),
  lastLogin: {
    // Хувийн горимд localStorage алдаа шиддэг.
    get() {
      try {
        return window.localStorage.getItem(LAST_LOGIN);
      } catch {
        return null;
      }
    },
    set(login) {
      try {
        window.localStorage.setItem(LAST_LOGIN, login);
      } catch {
        // Зөвхөн тав тухын зүйл.
      }
    },
  },
  onInstallHint(listener) {
    listeners.add(listener);
    listener(hint());
    return () => {
      listeners.delete(listener);
    };
  },
  async install() {
    const event = pending;
    pending = null;
    await event?.prompt();
    announce();
  },
  start() {
    // Илгээгдээгүй хүргэлтийг хөтөч зай суллахдаа устгахгүй байхыг хүснэ (iOS зөвхөн суулгасан аппад).
    if ('storage' in navigator && 'persist' in navigator.storage) void navigator.storage.persist().catch(() => false);
    // Нээлттэй апп дээр өөр холбоос нээвэл хөтөч хуудсыг дахин ачаалдаггүй.
    window.addEventListener('hashchange', () => {
      if (window.location.hash) window.location.reload();
    });
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      pending = e as InstallEvent;
      announce();
    });
    window.addEventListener('appinstalled', () => {
      pending = null;
      announce();
    });
    if (!__DEV__ && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/m/sw.js', { scope: '/m/' }).catch((err: unknown) => {
        console.warn('Сүлжээгүй горим бэлдэж чадсангүй', err);
      });
    }
  },
};
