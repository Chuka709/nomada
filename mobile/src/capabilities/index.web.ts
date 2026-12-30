import { language, t } from '@/i18n/t';
import { markPage, tellWorker } from './language';
import { pickFile, takePhoto } from './photo.web';
import { push } from './push.web';
import { store } from './store.web';
import { onUpdate, update, watchUpdates } from './update.web';
import type { Capabilities, InstallHint, MapApp, Mode } from './types';

export { Scanner } from './Scanner';
export { SignaturePad } from './SignaturePad';
export type { InstallHint, MapApp, Mode, PushDevice, PushPermission, Store } from './types';

const LAST_LOGIN: Record<Mode, string> = { driver: 'nomada.lastLogin', installer: 'nomada.lastLogin.installer' };
const LAST_MODE = 'nomada.lastMode';
const PENDING_INVITE = 'nomada.pendingInvite';
const BASE: Record<Mode, string> = { driver: '/m', installer: '/m/install' };
const HOME: Record<Mode, string> = { driver: '/m/home', installer: '/m/install/jobs' };

// Хувийн горимд хөтчийн сан алдаа шиддэг. Хадгалдаг нь зөвхөн тав тухын зүйл.
function quietly<T>(run: () => T): T | null {
  try {
    return run();
  } catch {
    return null;
  }
}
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
  pickFile,
  saveFile(url, name) {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
  },
  copy: (text) => navigator.clipboard.writeText(text),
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
  installApiBase: '/m/install/api',
  signIn(login, mode = 'driver') {
    const q = new URLSearchParams({ to: HOME[mode], lang: language, ...(login ? { login } : {}) });
    window.location.assign(`${BASE[mode]}/auth/login?${q.toString()}`);
  },
  async signOut(mode = 'driver') {
    const res = await fetch(`${BASE[mode]}/auth/logout`, { method: 'POST', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`logout ${res.status}`);
  },
  inviteToken: () => window.location.hash.slice(1) || null,
  clearInvite() {
    window.history.replaceState(window.history.state, '', window.location.pathname);
  },
  signInFailed: () => new URLSearchParams(window.location.search).has('failed'),
  lastLogin: {
    get: (mode = 'driver') => quietly(() => window.localStorage.getItem(LAST_LOGIN[mode])),
    set(login, mode = 'driver') {
      quietly(() => {
        window.localStorage.setItem(LAST_LOGIN[mode], login);
      });
    },
  },
  lastMode: {
    get: () => (quietly(() => window.localStorage.getItem(LAST_MODE)) === 'installer' ? 'installer' : 'driver'),
    set(mode) {
      quietly(() => {
        window.localStorage.setItem(LAST_MODE, mode);
      });
    },
  },
  pendingInvite: {
    set(token) {
      quietly(() => {
        window.sessionStorage.setItem(PENDING_INVITE, token);
      });
    },
    take: () =>
      quietly(() => {
        const token = window.sessionStorage.getItem(PENDING_INVITE);
        window.sessionStorage.removeItem(PENDING_INVITE);
        return token;
      }),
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
  onUpdate,
  update,
  start() {
    markPage(language, t('Nomada Жолооч'));
    // Хөтөч кэшийг цэвэрлэсэн байж болно: асах бүрд дахин хэлнэ.
    void tellWorker(language).catch(() => undefined);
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
      navigator.serviceWorker.register('/m/sw.js', { scope: '/m/' }).then(watchUpdates, (err: unknown) => {
        console.warn('Сүлжээгүй горим бэлдэж чадсангүй', err);
      });
    }
  },
};
