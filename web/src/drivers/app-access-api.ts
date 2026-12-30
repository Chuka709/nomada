// Жолоочийн аппын эрх (ADR-0022, `/v1/drivers/{id}/app-access`). Харах — `drivers.view`, өөрчлөх — `drivers.manage`.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { localTime } from '@/messages/messages-api';

export const AppAccess = z.object({
  status: z.enum(['none', 'invited', 'expired', 'active']),
  login: z.string().nullable(),
  activated_at: z.string().nullable(),
  invite_expires_at: z.string().nullable(),
  consent_at: z.string().nullable(),
  locked: z.boolean().nullable(),
});
export type AppAccess = z.infer<typeof AppAccess>;
const Invite = z.object({ login: z.string(), token: z.string(), expires_at: z.string() });
export type Invite = z.infer<typeof Invite>;

const at = (id: string, rest = ''): string => `drivers/${encodeURIComponent(id)}/app-access${rest}`;

export const getAppAccess = async (id: string, fetchFn: typeof fetch = fetch): Promise<AppAccess> =>
  parse(AppAccess, await call(at(id), {}, fetchFn));
/** Шинэ холбоос. Өмнөх PIN, холбоос, нэвтрэлт бүгд хүчингүй болно. */
export const openAppAccess = async (id: string, login: string | null, fetchFn: typeof fetch = fetch): Promise<Invite> =>
  parse(Invite, await call(at(id), json('POST', login ? { login } : {}), fetchFn));
export const closeAppAccess = async (id: string, fetchFn: typeof fetch = fetch): Promise<void> => {
  await call(at(id), { method: 'DELETE' }, fetchFn);
};
export const appAction = async (
  id: string,
  action: 'logout' | 'unlock',
  fetchFn: typeof fetch = fetch,
): Promise<void> => {
  await call(at(id, `/${action}`), json('POST', {}), fetchFn);
};

/** Token нь `#`-ийн ард: хөтөч серверт илгээдэггүй тул лог, referrer-д үлдэхгүй. */
export const inviteUrl = (origin: string, token: string): string => `${origin}/m/start#${token}`;

const when = (iso: string): string => localTime(iso).slice(0, 16);
export function accessText(a: AppAccess): { title: string; detail: string } {
  switch (a.status) {
    case 'none':
      return { title: t('Эрх нээгээгүй'), detail: t('Жолооч өөрийн маршрутаа утаснаасаа харна.') };
    case 'invited':
      return {
        title: t('PIN тавихыг хүлээж байна'),
        detail: a.invite_expires_at ? t('Холбоос {0} хүртэл', when(a.invite_expires_at)) : t('Холбоос илгээсэн'),
      };
    case 'expired':
      return { title: t('Холбоосын хугацаа дууссан'), detail: t('Жолооч PIN тавиагүй. Шинэ холбоос гаргана уу.') };
    case 'active':
      return {
        title: a.locked ? t('Түр түгжигдсэн') : t('Идэвхтэй#эрх'),
        detail: a.locked
          ? t('PIN 5 удаа буруу орсон. 15 минутын дараа өөрөө тайлагдана.')
          : `${a.login ?? ''}${a.activated_at ? t(' · {0}-аас', when(a.activated_at)) : ''}`,
      };
  }
}
