// Мэдээлэл ирэхээ больсон машинууд (M08, `GET /v1/states/inactive`): татах, шүүх, эрэмбэлэх.
import { localeTag, t } from '@/i18n/t';
import { z } from 'zod';
import { isOffline } from '@/alerts/rule-form';
import { type AlertRule, listRules } from '@/alerts/rules-api';
import { call, GeofencesError, parse } from '@/geofences/geofence-api';
import { speedText } from '@/ui/units';
import { MAX_PAGES, PAGE_LIMIT } from './load-states';
import { loadUnitRows } from './unit-info';
import { MOVING_SPEED_KMH, UnitState } from './unit-state';
import { filterRows, UnitRecord, type UnitRow } from './units-list';

const SilentState = UnitState.extend({ silent_since: z.iso.datetime({ offset: true }) });
type SilentState = z.infer<typeof SilentState>;
const Page = z.object({ data: z.array(z.unknown()), next_cursor: z.string().nullable() });

const DAY_MS = 86_400_000;
/** Хэд хоногоос удаан чимээгүй. Хамгийн богиноор нэг удаа татаад, бусдыг нь клиент талд шүүнэ. */
export const SILENT_DAYS = [1, 3, 7, 30] as const;
export type SilentDays = (typeof SILENT_DAYS)[number];

export interface SilentUnit {
  row: UnitRow;
  sinceMs: number;
  /** Сервер нэг ч мессеж аваагүй: `sinceMs` нь төхөөрөмж суурилуулсан цаг. */
  never: boolean;
  /** Сүүлийн байршил, тэр үеийн хурд. */
  last: { moving: boolean; speed: number | null; lat: number; lon: number } | null;
}
export interface SilentList {
  units: SilentUnit[];
  /** Төлөвийн кэш унтарсан: 30 хоногоос хуучин мессежтэй машин «огт холбогдоогүй» мэт ирнэ. */
  degraded: boolean;
}

export async function loadSilent(fetchFn: typeof fetch = fetch): Promise<SilentList> {
  let degraded = false;
  const watched: typeof fetch = async (input, init) => {
    const res = await fetchFn(input, init);
    if (res.headers.get('x-state-source') === 'clickhouse') degraded = true;
    return res;
  };
  const states = async (): Promise<SilentState[]> => {
    const out: SilentState[] = [];
    let after: string | null = null;
    for (let i = 0; i < MAX_PAGES; i += 1) {
      const qs = new URLSearchParams({ inactive_days: String(SILENT_DAYS[0]), limit: String(PAGE_LIMIT) });
      if (after) qs.set('after', after);
      const page: z.infer<typeof Page> = parse(Page, await call(`states/inactive?${qs.toString()}`, {}, watched));
      for (const raw of page.data) {
        const r = SilentState.safeParse(raw);
        // Нэг буруу мөр жагсаалтыг унагахгүй ч машиныг нууж болохгүй: лог үлдээнэ.
        if (r.success) out.push(r.data);
        else console.error('Чимээгүй машины мөрийн хэлбэр буруу', r.error.issues);
      }
      after = page.next_cursor;
      if (!after) return out;
    }
    throw new GeofencesError(t('Хэт олон машин байна. Дахин оролдоно уу'), 0);
  };
  const [records, found] = await Promise.all([
    loadUnitRows('name,plate_number,type,icon,color,make,model', UnitRecord, fetchFn),
    states(),
  ]);
  return { units: toSilent(records, found), degraded };
}

/** Тасарсан нь эхэнд, огт холбогдоогүй нь дараа нь; дотроо хамгийн удаан чимээгүй нь эхэнд, ижил бол нэрээр. Бүртгэлд алга болсон (дөнгөж архивласан) машиныг хасна. */
export function toSilent(records: readonly UnitRecord[], states: readonly SilentState[]): SilentUnit[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const coll = new Intl.Collator(localeTag(), { numeric: true, sensitivity: 'base' });
  return states
    .flatMap((s): SilentUnit[] => {
      const rec = byId.get(s.unit_id);
      if (!rec) return [];
      const never = s.connection.status === 'never_connected';
      const sinceMs = Date.parse(s.silent_since);
      const speed = s.position?.speed_kmh ?? null;
      const haystack = [rec.name, rec.plate_number, rec.make, rec.model]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase(localeTag());
      return [
        {
          row: { rec, status: never ? 'never' : 'offline', course: 0, lastSeen: never ? null : sinceMs, haystack },
          sinceMs,
          never,
          last: s.position
            ? { moving: speed !== null && speed >= MOVING_SPEED_KMH, speed, lat: s.position.lat, lon: s.position.lon }
            : null,
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(a.never) - Number(b.never) || a.sinceMs - b.sinceMs || coll.compare(a.row.rec.name, b.row.rec.name),
    );
}

export const silentDays = (u: SilentUnit, now: number): number => Math.max(0, Math.floor((now - u.sinceMs) / DAY_MS));

export const longerThan = (units: readonly SilentUnit[], days: SilentDays, now: number): SilentUnit[] =>
  units.filter((u) => now - u.sinceMs > days * DAY_MS);

/** Тасарсан: ажиллаж байгаад зогссон. Огт холбогдоогүй: суурилуулалт дуусаагүй байж болно. */
export const SILENT_KINDS = ['all', 'lost', 'never'] as const;
export type SilentKind = (typeof SILENT_KINDS)[number];
export const ofKind = (units: readonly SilentUnit[], kind: SilentKind): SilentUnit[] =>
  units.filter((u) => kind === 'all' || u.never === (kind === 'never'));

export function searchSilent(units: readonly SilentUnit[], q: string): SilentUnit[] {
  const hit = new Set(
    filterRows(
      units.map((u) => u.row),
      q,
      'all',
    ),
  );
  return units.filter((u) => hit.has(u.row));
}

/** Тасрах үедээ явж байсан уу: зогссон машин бол аккумулятор, тэжээл; явж байсан бол сүлжээ, төхөөрөмж. */
export function lastText(u: SilentUnit): string {
  if (u.never) return '—';
  if (!u.last) return t('Байршил ирээгүй');
  if (u.last.speed === null) return t('Хурд тодорхойгүй');
  return u.last.moving ? t('{0} явж байсан', speedText(u.last.speed)) : t('Зогсож байсан');
}

/**
 * Асаалттай «Холболт тасрах» дүрмүүд. Эрхгүй, модуль унтраалттай эсвэл татаж чадаагүй бол `null`: мэдэгдлийн хэсгийг
 * харуулахгүй, жагсаалт өөрөө ажилласаар.
 */
export async function silenceRules(fetchFn: typeof fetch = fetch): Promise<AlertRule[] | null> {
  try {
    return (await listRules(fetchFn)).data.filter((r) => r.enabled && isOffline(r.conditions));
  } catch {
    return null;
  }
}
