// Хэрэглэгчийн өөрийн тохиргоо (M09, `/v1/me/preferences`).
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

const Preferences = z.object({
  /** Үйлчилж байгаа нь. */
  timezone: z.string(),
  own_timezone: z.string().nullable(),
  organization_timezone: z.string(),
});
export type Preferences = z.infer<typeof Preferences>;

export async function getPreferences(fetchFn: typeof fetch = fetch): Promise<Preferences> {
  return parse(z.object({ preferences: Preferences }), await call('me', {}, fetchFn)).preferences;
}
export async function saveTimezone(timezone: string | null, fetchFn: typeof fetch = fetch): Promise<Preferences> {
  return parse(Preferences, await call('me/preferences', json('PUT', { timezone }), fetchFn));
}
