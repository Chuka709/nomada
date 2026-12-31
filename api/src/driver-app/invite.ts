import { createHash, randomBytes } from 'node:crypto';

// Жолооч (ADR-0022 §2), суурилуулагчийн (ADR-0023 §2) нэг удаагийн холбоос ба PIN-ий дүрэм.

export const INVITE_TTL_H = 24;
// Угтвар (`drv_` жолооч, `ins_` суурилуулагч, `exp_` өгөгдөл татах, `spl_` дэмжлэгийн харах холбоос, `sup_` түүний session, `shr_` байршил хуваалцах) + base64url(байгууллагын id 16 байт + санамсаргүй 32 байт), API түлхүүртэй ижил бүтэц: id нь нууц биш, RLS-ийн
// дотор хайхад л хэрэгтэй.
type InviteKind = 'drv' | 'ins' | 'exp' | 'spl' | 'sup' | 'shr';
const FORMAT = /^(drv|ins|exp|spl|sup|shr)_[A-Za-z0-9_-]{64}$/;
const hashOf = (token: string): Buffer => createHash('sha256').update(token).digest();

export function newInvite(tenantId: string, kind: InviteKind = 'drv'): { token: string; hash: Buffer } {
  const raw = Buffer.concat([Buffer.from(tenantId.replaceAll('-', ''), 'hex'), randomBytes(32)]);
  const token = `${kind}_${raw.toString('base64url')}`;
  return { token, hash: hashOf(token) };
}

/** Хэлбэр нь буруу, өөр төрлийн холбоос бол `null`. */
export function parseInvite(raw: string, kind: InviteKind = 'drv'): { tenantId: string; hash: Buffer } | null {
  if (FORMAT.exec(raw)?.[1] !== kind) return null;
  const hex = Buffer.from(raw.slice(4), 'base64url').toString('hex', 0, 16);
  return { tenantId: hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'), hash: hashOf(raw) };
}

/** Утасны бичвэрээс нэвтрэх нэр: эхний дугаар, улсын 976 кодгүй. Олдохгүй бол `null`. */
export function loginFromPhone(phone: string | null): string | null {
  for (const part of (phone ?? '').split(/[,;/]/)) {
    const digits = part.replace(/\D/g, '');
    const local = digits.length === 11 && digits.startsWith('976') ? digits.slice(3) : digits;
    if (local.length >= 6 && local.length <= 15) return local;
  }
  return null;
}

/** Амархан таагдах PIN бол шалтгаан, эс бөгөөс `null`. */
export function weakPin(pin: string, login: string): string | null {
  const d = Array.from(pin, Number);
  const step = (d[1] ?? 0) - (d[0] ?? 0);
  if ([0, 1, -1].includes(step) && d.every((x, i) => i === 0 || x - (d[i - 1] ?? 0) === step)) {
    return 'Дараалсан эсвэл ижил тоо байж болохгүй';
  }
  if (pin === pin.slice(0, 2).repeat(3) || pin === pin.slice(0, 3).repeat(2)) return 'Давтагдсан тоо байж болохгүй';
  if (login.replace(/\D/g, '').includes(pin)) return 'Утасны дугаарын хэсэг байж болохгүй';
  return null;
}
