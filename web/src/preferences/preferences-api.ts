// Хэрэглэгчийн өөрийн тохиргоо (M09, `/v1/me/preferences`).
import { z } from 'zod';
import { type Language, LANGUAGES } from '@/i18n/t';
import { call, json, parse } from '@/geofences/geofence-api';

const Preferences = z.object({
  /** Үйлчилж байгаа нь. */
  timezone: z.string(),
  own_timezone: z.string().nullable(),
  organization_timezone: z.string(),
  language: z.enum(LANGUAGES).default('mn'),
});
export type Preferences = z.infer<typeof Preferences>;

export async function getPreferences(
  fetchFn: typeof fetch = fetch,
): Promise<Preferences & { canChooseLanguage: boolean }> {
  const me = parse(
    z.object({ preferences: Preferences, flags: z.array(z.string()).default([]) }),
    await call('me', {}, fetchFn),
  );
  return { ...me.preferences, canChooseLanguage: me.flags.includes('languages') };
}
export async function saveTimezone(timezone: string | null, fetchFn: typeof fetch = fetch): Promise<Preferences> {
  return parse(Preferences, await call('me/preferences', json('PUT', { timezone }), fetchFn));
}
export async function saveLanguage(language: Language, fetchFn: typeof fetch = fetch): Promise<Preferences> {
  return parse(Preferences, await call('me/preferences', json('PUT', { language }), fetchFn));
}
