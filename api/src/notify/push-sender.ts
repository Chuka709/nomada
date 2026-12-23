import { createCipheriv, createECDH, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { importJWK, SignJWT } from 'jose';
import { guardedPost } from './guarded-post';
import { guardedLookup, type UrlPolicy } from './net-guard';
import { isPushEndpoint } from './push-endpoint';
import type { DriverPush, Outcome } from './types';

const CURVE = 'prime256v1';
const RECORD_SIZE = 4096;
/** Утас унтарсан, сүлжээгүй бол үйлчилгээ үүнээс удаан хадгалахгүй. */
const TTL_S = 12 * 3600;
/** Сангийн дээд хязгаартай ижил; үүнээс том тоо `integer`-т багтахгүй байж болно. */
const MAX_RETRY_AFTER_S = 3600;

/** VAPID-ийн нийтийн түлхүүр: хувийн түлхүүрээс. */
export function vapidPublicKey(privateKey: string): Buffer {
  const ecdh = createECDH(CURVE);
  ecdh.setPrivateKey(Buffer.from(privateKey, 'base64url'));
  return ecdh.getPublicKey();
}

/**
 * RFC 8291 (aes128gcm): зөвхөн тухайн хөтөч тайлна. `fixed` — тестийн жишиг утга.
 * Түлхүүр муруй дээр байхгүй бол алдаа шиднэ.
 */
export function encryptPush(
  text: string,
  receiver: Buffer,
  auth: Buffer,
  fixed?: { salt: Buffer; privateKey: Buffer },
): Buffer {
  const sender = createECDH(CURVE);
  if (fixed) sender.setPrivateKey(fixed.privateKey);
  else sender.generateKeys();
  const own = sender.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);
  const extracted = createHmac('sha256', auth).update(sender.computeSecret(receiver)).digest();
  const ikm = createHmac('sha256', extracted)
    .update(Buffer.concat([Buffer.from('WebPush: info\0'), receiver, own, Buffer.from([1])]))
    .digest();
  const derive = (info: string, size: number): Buffer => Buffer.from(hkdfSync('sha256', ikm, salt, `Content-Encoding: ${info}\0`, size));
  const cipher = createCipheriv('aes-128-gcm', derive('aes128gcm', 16), derive('nonce', 12));
  // 2 — сүүлийн (ганц) бичлэгийн төгсгөл.
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(5);
  head.writeUInt32BE(RECORD_SIZE);
  head.writeUInt8(own.length, 4);
  return Buffer.concat([salt, head, own, sealed]);
}

export interface PushOptions {
  privateKey: string;
  subject: string;
  policy: UrlPolicy;
  timeoutMs: number;
}

/** Агуулга нь зөвхөн төрөл: харуулах ерөнхий бичвэр аппын service worker-т бий. Нэр, мессеж хаана ч дамжихгүй. */
export function pushSender(o: PushOptions): (m: DriverPush) => Promise<Outcome> {
  const lookup = guardedLookup(o.policy);
  const publicKey = vapidPublicKey(o.privateKey);
  const key = importJWK(
    {
      kty: 'EC',
      crv: 'P-256',
      d: o.privateKey,
      x: publicKey.subarray(1, 33).toString('base64url'),
      y: publicKey.subarray(33).toString('base64url'),
    },
    'ES256',
  );
  return async (m) => {
    // Жагсаалтаас хасагдсан үйлчилгээ: дахин оролдоод ч нэмэргүй.
    if (!isPushEndpoint(m.endpoint, o.policy)) return { ok: false, error: 'forbidden_address', code: null, gone: true };
    let body: Buffer;
    try {
      body = encryptPush(JSON.stringify({ kind: m.kind }), Buffer.from(m.p256dh, 'base64'), Buffer.from(m.auth, 'base64'));
    } catch {
      return { ok: false, error: 'bad_key', code: null, gone: true };
    }
    const target = new URL(m.endpoint);
    const jwt = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', typ: 'JWT' })
      .setAudience(target.origin)
      .setSubject(o.subject)
      .setExpirationTime('12h')
      .sign(await key);
    const r = await guardedPost(
      target,
      {
        authorization: `vapid t=${jwt}, k=${publicKey.toString('base64url')}`,
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: TTL_S,
        urgency: 'high',
        // Утас салсан байхад хуримтлагдсан ижил төрлийнхөөс сүүлийнх нь л үлдэнэ.
        topic: m.kind,
      },
      body,
      { lookup, timeoutMs: o.timeoutMs },
    );
    if ('error' in r) return { ok: false, error: r.error, code: null };
    if (r.code >= 200 && r.code < 300) return { ok: true, code: r.code };
    const failed = { ok: false, error: 'http_status', code: r.code } as const;
    if (r.code === 404 || r.code === 410) return { ...failed, gone: true };
    if (r.code === 429 || r.code >= 500) {
      const after = Number(r.retryAfter);
      return r.retryAfter !== undefined && Number.isFinite(after) ? { ...failed, retryAfterS: Math.min(after, MAX_RETRY_AFTER_S) } : failed;
    }
    // 400, 403, 413: хүсэлт, түлхүүр буруу. Төхөөрөмжийг хасахгүй: буруу нь манай тохиргоонд байж болно.
    return { ...failed, permanent: true };
  };
}
