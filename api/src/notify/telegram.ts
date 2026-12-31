import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type Language, translator } from '../i18n/t';
import { compose, composeBrief, plain } from './messages';
import type { MorningBrief, Outcome, Send } from './types';

// Telegram Bot API. Токен нь URL-ын зам дотор байдаг: алдааны текст, хаягийг хэзээ ч лог, санд бичихгүй.

export interface TelegramOptions {
  token: string;
  apiUrl: string;
  webUrl: string;
  timeoutMs: number;
}

const Reply = z.object({
  ok: z.boolean(),
  description: z.string().optional(),
  parameters: z.object({ retry_after: z.number().optional() }).optional(),
  result: z.unknown().optional(),
});
type Reply = z.infer<typeof Reply>;
const Updates = z.array(
  z.object({
    update_id: z.number().int(),
    message: z
      .object({
        text: z.string().optional(),
        chat: z.object({
          id: z.number().int(),
          type: z.string(),
          first_name: z.string().optional(),
          last_name: z.string().optional(),
          username: z.string().optional(),
        }),
      })
      .optional(),
  }),
);

export class TelegramError extends Error {}

async function call(
  o: TelegramOptions,
  method: string,
  body: Record<string, unknown>,
  timeoutMs: number,
  stop?: AbortSignal,
): Promise<{ status: number; reply: Reply }> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetch(`${o.apiUrl}/bot${o.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: stop ? AbortSignal.any([timeout, stop]) : timeout,
    });
    return { status: res.status, reply: Reply.parse(await res.json()) };
  } catch {
    // Эх алдаанд токентой хаяг байж болно.
    throw new TelegramError(timeout.aborted ? 'timeout' : 'connection');
  }
}

export function telegramSender(o: TelegramOptions): Send {
  return async (m): Promise<Outcome> => {
    if (!m.target.chat_id) return { ok: false, error: 'config', code: null, permanent: true };
    return sendText(o, m.target.chat_id, plain(compose(m, o.webUrl)));
  };
}

async function sendText(o: TelegramOptions, chat: string, text: string): Promise<Outcome> {
  let r: { status: number; reply: Reply };
  try {
    r = await call(
      o,
      'sendMessage',
      { chat_id: chat, text, link_preview_options: { is_disabled: true } },
      o.timeoutMs,
    );
  } catch {
    return { ok: false, error: 'telegram_service', code: null, service: true };
  }
  const { status, reply } = r;
  if (reply.ok) return { ok: true, code: status };
  if (status === 403 || (status === 400 && /chat not found/i.test(reply.description ?? ''))) {
    return { ok: false, error: 'telegram_blocked', code: status, permanent: true };
  }
  if (status === 429) {
    return { ok: false, error: 'rate_limited', code: status, retryAfterS: reply.parameters?.retry_after ?? 30 };
  }
  if (status === 400) return { ok: false, error: 'telegram_rejected', code: status, permanent: true };
  return { ok: false, error: 'telegram_service', code: status, service: true };
}

/** Өглөөний мэдээ (ADR-0050): Telegram-аа асаасан бол түүгээр, үгүй эсвэл бот руу хүрэхгүй болсон бол и-мэйлээр. */
export function briefSender(mail: ((m: MorningBrief) => Promise<Outcome>) | null, telegram: TelegramOptions | null): (m: MorningBrief) => Promise<Outcome> {
  return async (m) => {
    if (telegram && m.chat_id !== null) {
      const r = await sendText(telegram, m.chat_id, plain(composeBrief(m, telegram.webUrl)));
      if (r.ok || !r.permanent || !mail) return r;
    }
    return mail ? mail(m) : { ok: false, error: 'config', code: null, permanent: true };
  };
}

export interface TelegramLinks {
  link(codeHash: Buffer, chat: string, name: string): Promise<string | null>;
  unlink(chat: string): Promise<number>;
  /** Холбогдсон хүнийх; танихгүй чатад монгол. */
  language(chat: string): Promise<Language>;
}

export const codeHash = (code: string): Buffer => createHash('sha256').update(code).digest();

/** `/start <код>` — холбох, `/stop` — салгах. Бусад мессежид хариулахгүй. */
export async function handleUpdate(
  u: z.infer<typeof Updates>[number],
  links: TelegramLinks,
  reply: (chat: string, text: string) => Promise<void>,
): Promise<void> {
  const msg = u.message;
  // Бүлгийн чатад холбохгүй: гишүүд нь машины эрхгүй байж болно.
  if (msg?.chat.type !== 'private') return;
  const chat = String(msg.chat.id);
  const [command, code = ''] = (msg.text ?? '').trim().split(/\s+/, 2);
  if (command === '/stop') {
    // Салгасны дараа хэнийх нь мэдэгдэхгүй.
    const t = translator(await links.language(chat));
    await links.unlink(chat);
    await reply(chat, t('Мэдэгдлийг зогсоолоо. Дахин холбох бол Nomada-гийн мэдэгдлийн тохиргооноос эхэлнэ үү.'));
  } else if (command === '/start') {
    const name = [msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(' ') || (msg.chat.username ?? 'Telegram');
    const tenant = /^[\w-]{20,64}$/.test(code) ? await links.link(codeHash(code), chat, name) : null;
    const t = translator(await links.language(chat));
    await reply(
      chat,
      tenant === null
        ? t('Холбоос хүчингүй эсвэл хугацаа нь дууссан байна. Nomada → Тохиргоо → Миний мэдэгдэл хэсгээс шинээр авна уу.')
        : t('Холбогдлоо. «{0}» байгууллагын анхааруулга энд ирнэ. Зогсоох бол /stop гэж бичнэ үү.', tenant),
    );
  }
}

// `while` дотор TypeScript `aborted`-ийг өөрчлөгдөхгүй гэж үздэг.
const isStopped = (s: AbortSignal): boolean => s.aborted;

/**
 * Ирсэн мессежийг урт хүлээлттэй асууна. Зөвхөн нэг процесст (Telegram зэрэг хоёр асуултыг татгалздаг).
 * `offset`-ийг боловсруулсны дараа ахиулна: дундуур нь унавал дахин ирнэ, холбох код нэг л удаа үйлчилнэ.
 */
export async function pollTelegram(
  o: TelegramOptions,
  links: TelegramLinks,
  stop: AbortSignal,
  onError: (what: string) => void,
  waitS = 25,
): Promise<void> {
  let offset = 0;
  const say = async (chat: string, text: string): Promise<void> => {
    await call(o, 'sendMessage', { chat_id: chat, text }, o.timeoutMs, stop).catch(() => undefined);
  };
  while (!stop.aborted) {
    try {
      const { status, reply } = await call(
        o,
        'getUpdates',
        { offset, timeout: waitS, allowed_updates: ['message'] },
        waitS * 1000 + o.timeoutMs,
        stop,
      );
      if (!reply.ok) throw new TelegramError(`getUpdates ${String(status)}`);
      for (const raw of z.array(z.unknown()).parse(reply.result)) {
        const id = z.object({ update_id: z.number().int() }).parse(raw).update_id;
        const u = Updates.element.safeParse(raw);
        if (u.success) await handleUpdate(u.data, links, say);
        offset = id + 1;
      }
    } catch (err) {
      if (isStopped(stop)) return;
      onError(err instanceof TelegramError ? err.message : 'update боловсруулж чадсангүй');
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 10_000);
        stop.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
      });
    }
  }
}
