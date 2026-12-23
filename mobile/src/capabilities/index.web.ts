import type { Capabilities, InstallHint } from './types';

export type { InstallHint } from './types';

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

export const capabilities: Capabilities = {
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
