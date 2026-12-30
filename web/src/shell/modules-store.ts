'use client';
// Байгууллагад асаалттай модуль (ADR-0024): цэс, хуудсыг нуухад л. Бодит хаалт API-д (403 `module_not_enabled`).
// Мэдэгдтэл `null`: юуг ч нуухгүй. Дараагийн хуудсанд анивчихгүйн тулд энэ табанд санана.
import { useEffect, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { LANGUAGES, rememberLanguage } from '@/i18n/t';
import { DISTANCE_UNITS, syncUnits, VOLUME_UNITS } from '@/ui/units';
import { rememberZones } from '@/ui/zone';

const KEY = 'nomada.modules';
const FRESH_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;
const Me = z.object({
  modules: z.array(z.string()),
  session_id: z.string().nullish(),
  support_view: z.object({ expires_at: z.string() }).nullish(),
  // Хуучин API-д байхгүй: цаг компьютерийн бүсээр үлдэнэ.
  preferences: z
    .object({
      timezone: z.string(),
      organization_timezone: z.string(),
      language: z.enum(LANGUAGES).optional(),
      distance_unit: z.enum(DISTANCE_UNITS).default('km'),
      volume_unit: z.enum(VOLUME_UNITS).default('l'),
    })
    .optional(),
});
const Saved = z.array(z.string());

let known: readonly string[] | null = null;
let session: string | null = null;
let support: { expires_at: string } | null = null;
let restored = false;
let askedAt = 0;
const listeners = new Set<() => void>();

function restore(): void {
  if (restored) return;
  restored = true;
  try {
    known = Saved.safeParse(JSON.parse(sessionStorage.getItem(KEY) ?? 'null')).data ?? null;
  } catch {
    // Хадгалах боломжгүй хөтөч эсвэл гэмтсэн утга: API-аас асууна.
  }
}
const snapshot = (): readonly string[] | null => {
  restore();
  return known;
};
const notify = (): void => {
  listeners.forEach((l) => {
    l();
  });
};
const unknown = (): null => null;
const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** Гарахад: дараагийн хэрэглэгч өөр байгууллагынх байж болно. */
export function forgetModules(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Хадгалах боломжгүй хөтөч: устгах зүйлгүй.
  }
}

export async function refreshModules(fetchFn: typeof fetch = fetch): Promise<void> {
  if (Date.now() - askedAt < FRESH_MS) return;
  askedAt = Date.now();
  try {
    const res = await fetchFn('/api/v1/me', { signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' });
    const me = Me.safeParse(res.ok ? await res.json() : null);
    if (!me.success) {
      askedAt = 0;
      return;
    }
    const p = me.data.preferences;
    if (p) rememberZones({ user: p.timezone, tenant: p.organization_timezone });
    if (p) syncUnits({ distance: p.distance_unit, volume: p.volume_unit });
    // Харах горимд ажилтны өөрийнх нь хэл хэвээр.
    if (p?.language && !me.data.support_view) rememberLanguage(p.language);
    const was = session;
    session = me.data.session_id ?? null;
    const viewed = support?.expires_at;
    support = me.data.support_view ?? null;
    if (known && known.join() === me.data.modules.join()) {
      if (session !== was || support?.expires_at !== viewed) notify();
      return;
    }
    known = me.data.modules;
    try {
      sessionStorage.setItem(KEY, JSON.stringify(known));
    } catch {
      // дээрхтэй адил
    }
    notify();
  } catch {
    // Сүлжээ: дараагийн хуудсанд дахин асууна.
    askedAt = 0;
  }
}

/** Энэ нэвтрэлт; `null` — хараахан мэдэгдээгүй. */
export const useSessionId = (): string | null => useSyncExternalStore(subscribe, () => session, unknown);

/** Дэмжлэгийн ажилтан энэ хэрэглэгчээр харж байна (ADR-0030). */
export const useSupportView = (): { expires_at: string } | null =>
  useSyncExternalStore(subscribe, () => support, unknown);

/** Асаалттай модулиуд; `null` — хараахан мэдэгдээгүй. */
export function useModules(): readonly string[] | null {
  const list = useSyncExternalStore(subscribe, snapshot, unknown);
  useEffect(() => {
    void refreshModules();
  }, []);
  return list;
}
