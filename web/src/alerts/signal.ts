// Анхааруулга ирэхэд дуугарах, компьютерын мэдэгдэл гаргах эсэх (M02). Тохиргоо энэ хөтөчид хадгалагдана: дуу нь хүнд биш,
// ширээний компьютерт хамаарна. Олон таб нээлттэй үед анхааруулга бүрийг нэг таб л авна.
import { t } from '@/i18n/t';
import { z } from 'zod';
import type { Incoming } from './popups';

export type SoundLevel = 'off' | 'critical' | 'warning' | 'all';
const Prefs = z.object({
  sound: z.enum(['off', 'critical', 'warning', 'all']).catch('critical'),
  desktop: z.boolean().catch(false),
});
export type SignalPrefs = z.infer<typeof Prefs>;
export const DEFAULT_PREFS: SignalPrefs = { sound: 'critical', desktop: false };

const PREFS_KEY = 'nomada.alert-signal';
const TAKEN_KEY = 'nomada.alert-taken';
const CHANGED = 'nomada:alert-signal';
const MAX_TAKEN = 300;

export function parsePrefs(raw: string | null): SignalPrefs {
  try {
    const r = Prefs.safeParse(JSON.parse(raw ?? 'null'));
    return r.success ? r.data : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}
/** useSyncExternalStore-д зориулж түүхий мөрөөр өгнө (объект бол зураг бүрт шинэ). */
export function rawPrefs(): string {
  try {
    return window.localStorage.getItem(PREFS_KEY) ?? '';
  } catch {
    return '';
  }
}
export const readPrefs = (): SignalPrefs => parsePrefs(rawPrefs());
/** Хадгалж чадвал true (хувийн горимд хаалттай байж болно). */
export function writePrefs(p: SignalPrefs): boolean {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(CHANGED));
  return true;
}
export function watchPrefs(f: () => void): () => void {
  window.addEventListener('storage', f);
  window.addEventListener(CHANGED, f);
  return () => {
    window.removeEventListener('storage', f);
    window.removeEventListener(CHANGED, f);
  };
}

const RANK = { info: 0, warning: 1, critical: 2 } as const;
const FLOOR: Record<SoundLevel, number> = { all: 0, warning: 1, critical: 2, off: 3 };
/** Зэрэг ирсэн хэдэн анхааруулгад нэг л дуу: хамгийн ноцтойнх нь. Дуугарахгүй бол null. */
export function soundFor(list: readonly Incoming[], level: SoundLevel): 'soft' | 'urgent' | null {
  const top = Math.max(-1, ...list.map((a) => RANK[a.severity]));
  if (top < FLOOR[level]) return null;
  return top === RANK.critical ? 'urgent' : 'soft';
}

export interface DesktopText {
  title: string;
  body: string;
  /** Ижил tag-тай мэдэгдэл давхардахгүй, шинэ нь хуучныг орлоно. */
  tag: string;
  href: string;
  critical: boolean;
}
export function desktopText(list: readonly Incoming[]): DesktopText | null {
  const first = list.find((a) => a.severity === 'critical') ?? list[0];
  if (!first) return null;
  const critical = first.severity === 'critical';
  if (list.length === 1) {
    return {
      title: first.message ? first.rule_name : `${first.rule_name} — ${first.unit_name}`,
      body: first.message ?? '',
      tag: first.id,
      href: `/alerts?id=${first.id}`,
      critical,
    };
  }
  return {
    title: t('{0} шинэ анхааруулга', String(list.length)),
    body: t('{0} — {1}, өөр {2}', first.rule_name, first.unit_name, String(list.length - 1)),
    tag: first.id,
    href: '/alerts',
    critical,
  };
}

/** Аль ч табд аваагүй id-ууд ба шинэ бүртгэл. */
export function take(raw: string | null, ids: readonly string[]): { mine: string[]; next: string } {
  let taken: string[] = [];
  try {
    const r = z.array(z.string()).safeParse(JSON.parse(raw ?? '[]'));
    if (r.success) taken = r.data;
  } catch {
    // Эвдэрсэн бүртгэл: хоосноос эхэлнэ.
  }
  const mine = ids.filter((id) => !taken.includes(id));
  return { mine, next: JSON.stringify([...taken, ...mine].slice(-MAX_TAKEN)) };
}
/** Эдгээрийн аль нэгийг ямар нэг таб авсан эсэх. */
export function taken(kind: 'sound' | 'desktop', ids: readonly string[]): boolean {
  try {
    return take(window.localStorage.getItem(`${TAKEN_KEY}.${kind}`), ids).mine.length < ids.length;
  } catch {
    return false;
  }
}
/** Табуудын дунд атомаар авна. Түгжээ, сан байхгүй бол бүгдийг авна: давхар дуугарах нь дуугарахгүйгээс дээр. */
export async function claim(kind: 'sound' | 'desktop', ids: readonly string[]): Promise<string[]> {
  const key = `${TAKEN_KEY}.${kind}`;
  const run = (): string[] => {
    try {
      const r = take(window.localStorage.getItem(key), ids);
      window.localStorage.setItem(key, r.next);
      return r.mine;
    } catch {
      return [...ids];
    }
  };
  // HTTPS биш хаягт navigator.locks байхгүй.
  return 'locks' in navigator ? navigator.locks.request(key, run) : run();
}
