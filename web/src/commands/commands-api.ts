// GPRS команд (M08, ADR-0015): `/api/v1/me`, машины төхөөрөмж → загварын сангийн командууд, командын түүх,
// илгээх, цуцлах. Бүгд BFF proxy-оор; хариуны хэлбэрийг zod-оор шалгана, хүсэлт бүр timeout-той.
import { httpText } from '@/ui/http-text';
import { t } from '@/i18n/t';
import { z } from 'zod';
import { isViewOnly } from '@/geofences/geofence-api';
import { AuthRequiredError } from '@/units/load-states';

export const REQUEST_TIMEOUT_MS = 10_000;
/** Түүхэнд харуулах сүүлийн командын тоо. */
export const HISTORY_LIMIT = 10;

export class CommandsError extends Error {
  constructor(message: string, options?: { cause: unknown }) {
    super(message, options);
    this.name = 'CommandsError';
  }
}

export const CommandStatus = z.enum(['queued', 'sent', 'responded', 'failed', 'expired', 'cancelled']);
export type CommandStatus = z.infer<typeof CommandStatus>;

const Command = z.object({
  id: z.string(),
  command: z.string(),
  text: z.string(),
  status: CommandStatus,
  created_at: z.string(),
  expires_at: z.string(),
  sent_at: z.string().nullable(),
  responded_at: z.string().nullable(),
  response: z.string().nullable(),
  error: z.string().nullable(),
});
export type DeviceCommand = z.infer<typeof Command>;

const CommandPage = z.object({ data: z.array(Command) });
const Me = z.object({ permissions: z.array(z.string()), modules: z.array(z.string()) });
const Devices = z.object({
  data: z.array(z.object({ removed_at: z.string().nullable(), model_id: z.string().nullable().optional() })),
});
const Model = z.object({ name: z.string(), commands: z.record(z.string(), z.string()) });

/**
 * API-ийн хүлээж авдаг (зөвхөн уншдаг) командууд — api `READ_COMMANDS`. Төлөв өөрчилдөг команд (reboot гэх мэт)
 * загварын санд байсан ч P2-т MFA-тай нэмэгдэнэ (ADR-0015), тиймээс товч болгон харуулахгүй.
 */
export const READ_COMMANDS: readonly string[] = ['location', 'info', 'version'];

/** Хэрэглэгчид ойлгомжтой нэр (загварын сангийн түлхүүр → шошго). Мэдэгдэхгүй түлхүүр өөрөөрөө. */
export const COMMAND_LABEL: Record<string, string> = {
  location: t('Байршил асуух'),
  info: t('Төлөв асуух'),
  version: t('Хувилбар асуух'),
};

export const STATUS_LABEL: Record<CommandStatus, string> = {
  queued: t('Хүлээгдэж байна'),
  sent: t('Илгээсэн'),
  responded: t('Хариу ирсэн'),
  failed: t('Амжилтгүй'),
  expired: t('Хугацаа дууссан'),
  cancelled: t('Цуцалсан#команд'),
};

/** Gateway хариуг илгээснээс хойш 5 минут хүлээнэ (ADR-0015) — үүнээс хойш «sent» хэвээр үлдэнэ. */
export const RESPONSE_WINDOW_MS = 5 * 60_000;

/** Төлөв өөрчлөгдөж болох команд: түүнийг хүртэл түүхийг дахин асууна. */
export function isOpen(c: DeviceCommand, nowMs: number): boolean {
  if (c.status === 'queued') return Date.parse(c.expires_at) > nowMs;
  if (c.status === 'sent') return c.sent_at !== null && Date.parse(c.sent_at) + RESPONSE_WINDOW_MS > nowMs;
  return false;
}

type Fetch = typeof fetch;

async function request(fetchFn: Fetch, path: string, init: RequestInit, what: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(`/api/v1/${path}`, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch (err) {
    throw new CommandsError(t('{0}: сүлжээ эсвэл хугацаа хэтэрсэн', what), { cause: err });
  }
  if (res.status === 401) throw new AuthRequiredError();
  let body: unknown = null;
  if (res.status !== 204) {
    try {
      body = await res.json();
    } catch (err) {
      if (res.ok) throw new CommandsError(t('{0}: хариу JSON биш', what), { cause: err });
    }
  }
  if (!res.ok) {
    if (isViewOnly(body)) throw new CommandsError(t('{0}: дэмжлэгийн харах горимд хаалттай', what));
    if (res.status === 403) throw new CommandsError(t('{0}: эрх хүрэхгүй', what));
    throw new CommandsError(`${what}: ${apiMessage(body) ?? httpText(res.status)}`);
  }
  return body;
}

/** API (Nest: `{message}`) эсвэл BFF (`{error: {message}}`)-ийн алдааны текст. */
export function apiMessage(body: unknown): string | null {
  const b = z
    .union([
      z.object({ error: z.object({ message: z.string() }) }).transform((x) => x.error.message),
      z
        .object({ message: z.union([z.string(), z.array(z.string())]) })
        .transform((x) => (Array.isArray(x.message) ? x.message.join(', ') : x.message)),
    ])
    .safeParse(body);
  return b.success ? b.data.slice(0, 300) : null;
}

const unitPath = (unitId: string): string => `units/${encodeURIComponent(unitId)}`;

export async function canSendCommands(fetchFn: Fetch = fetch): Promise<boolean> {
  const body = await request(fetchFn, 'me', {}, t('Хэрэглэгч#нэг'));
  const p = Me.safeParse(body);
  if (!p.success) throw new CommandsError(t('Хэрэглэгч: хариуны хэлбэр буруу'));
  return p.data.permissions.includes('commands.send') && p.data.modules.includes('commands');
}

/** Машины идэвхтэй төхөөрөмжийн загварын командууд (түлхүүр). Загвар тодорхойгүй бол хоосон. */
export async function availableCommands(unitId: string, fetchFn: Fetch = fetch): Promise<string[]> {
  const d = Devices.safeParse(await request(fetchFn, `${unitPath(unitId)}/devices`, {}, t('Төхөөрөмж#нэг')));
  if (!d.success) throw new CommandsError(t('Төхөөрөмж: хариуны хэлбэр буруу'));
  const modelId = d.data.data.find((x) => x.removed_at === null)?.model_id;
  if (!modelId) return [];
  const m = Model.safeParse(
    await request(fetchFn, `device-models/${encodeURIComponent(modelId)}`, {}, t('Төхөөрөмжийн загвар')),
  );
  if (!m.success) throw new CommandsError(t('Төхөөрөмжийн загвар: хариуны хэлбэр буруу'));
  return READ_COMMANDS.filter((c) => Object.hasOwn(m.data.commands, c));
}

export async function listCommands(unitId: string, fetchFn: Fetch = fetch): Promise<DeviceCommand[]> {
  const p = CommandPage.safeParse(
    await request(fetchFn, `${unitPath(unitId)}/commands?limit=${String(HISTORY_LIMIT)}`, {}, t('Командын түүх')),
  );
  if (!p.success) throw new CommandsError(t('Командын түүх: хариуны хэлбэр буруу'));
  return p.data.data;
}

export async function sendCommand(unitId: string, command: string, fetchFn: Fetch = fetch): Promise<DeviceCommand> {
  const p = Command.safeParse(
    await request(
      fetchFn,
      `${unitPath(unitId)}/commands`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command }) },
      t('Команд илгээх'),
    ),
  );
  if (!p.success) throw new CommandsError(t('Команд илгээх: хариуны хэлбэр буруу'));
  return p.data;
}

export async function cancelCommand(unitId: string, commandId: string, fetchFn: Fetch = fetch): Promise<void> {
  await request(
    fetchFn,
    `${unitPath(unitId)}/commands/${encodeURIComponent(commandId)}`,
    { method: 'DELETE' },
    t('Команд цуцлах'),
  );
}
