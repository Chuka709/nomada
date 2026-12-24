import { createCipheriv, createECDH, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { importJWK, SignJWT } from 'jose';
import { guardedPost } from './guarded-post';
import { guardedLookup, type UrlPolicy } from './net-guard';
import { isPushEndpoint } from './push-endpoint';
import { composePush } from './messages';
import type { DriverPush, Outcome, Send } from './types';

const CURVE = 'prime256v1';
const RECORD_SIZE = 4096;
/** Утас, компьютер унтарсан, сүлжээгүй бол үйлчилгээ үүнээс удаан хадгалахгүй. */
const DRIVER_TTL_S = 12 * 3600;
const ALERT_TTL_S = 3600;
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

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}
/** Нэг төхөөрөмж рүү шифрлэж илгээнэ. `topic`: төхөөрөмж салсан байхад ижил сэдвээс сүүлийнх нь л үлдэнэ. */
export type PostPush = (to: PushTarget, text: string, x: { ttlS: number; topic?: string }) => Promise<Outcome>;

/** Жолоочид: агуулга нь зөвхөн төрөл, харуулах ерөнхий бичвэр аппын service worker-т бий. Нэр, мессеж хаана ч дамжихгүй. */
export const driverPushSender =
  (post: PostPush) =>
  (m: DriverPush): Promise<Outcome> =>
    post(m, JSON.stringify({ kind: m.kind }), { ttlS: DRIVER_TTL_S, topic: m.kind });

/** Анхааруулга: хүний бүх хөтөч рүү зэрэг. Аль нэгэнд нь хүрсэн бол хүргэсэнд тооцно: дахин илгээвэл бусдад нь давхардана. */
export function alertPushSender(post: PostPush, drop: (tenant: string, d: { id: string; endpoint: string }) => Promise<void>): Send {
  return async (m) => {
    const text = JSON.stringify(composePush(m));
    const devices = m.target.devices ?? [];
    const results = await Promise.all(
      devices.map(async (d) => {
        const r = await post(d, text, { ttlS: ALERT_TTL_S });
        // Хасаж чадаагүй нь илгээсэн дүнг өөрчлөхгүй: дараагийн удаа дахин хасна.
        if (!r.ok && r.gone) await drop(m.tenant_id, d).catch(() => undefined);
        return r;
      }),
    );
    const failed = results.find((r) => !r.ok && !r.gone);
    return results.find((r) => r.ok) ?? failed ?? { ok: false, error: 'push_gone', code: null, permanent: true };
  };
}

export function pushPoster(o: PushOptions): PostPush {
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
  return async (to, text, x) => {
    // Жагсаалтаас хасагдсан үйлчилгээ: дахин оролдоод ч нэмэргүй.
    if (!isPushEndpoint(to.endpoint, o.policy)) return { ok: false, error: 'forbidden_address', code: null, gone: true };
    let body: Buffer;
    try {
      body = encryptPush(text, Buffer.from(to.p256dh, 'base64'), Buffer.from(to.auth, 'base64'));
    } catch {
      return { ok: false, error: 'bad_key', code: null, gone: true };
    }
    const target = new URL(to.endpoint);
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
        ttl: x.ttlS,
        urgency: 'high',
        ...(x.topic === undefined ? {} : { topic: x.topic }),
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
