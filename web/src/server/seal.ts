// Cookie-д хадгалах өгөгдлийг шифрлэнэ (JWE dir + A256GCM): браузер уншиж ч, өөрчилж ч чадахгүй.
// `purpose` нь audience — нэвтрэлтийн түр cookie-г session болгож солих боломжгүй.
import 'server-only';
import { EncryptJWT, jwtDecrypt } from 'jose';

const keys = new Map<string, Promise<Uint8Array>>();

function keyFor(secret: string): Promise<Uint8Array> {
  let k = keys.get(secret);
  if (!k) {
    k = crypto.subtle
      .digest('SHA-256', new TextEncoder().encode(`nomada-web-cookie:${secret}`))
      .then((d) => new Uint8Array(d));
    keys.set(secret, k);
  }
  return k;
}

export async function seal(
  payload: Record<string, unknown>,
  purpose: string,
  ttlSec: number,
  secret: string,
): Promise<string> {
  return new EncryptJWT(payload)
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setAudience(purpose)
    .setIssuedAt()
    .setExpirationTime(`${String(ttlSec)}s`)
    .encrypt(await keyFor(secret));
}

/** Хуурамч, хугацаа дууссан, өөр зорилгын эсвэл эвдэрсэн бол `null`. */
export async function unseal(
  token: string | undefined,
  purpose: string,
  secret: string,
): Promise<Record<string, unknown> | null> {
  if (!token || token.length > 8192) return null;
  try {
    const { payload } = await jwtDecrypt(token, await keyFor(secret), {
      audience: purpose,
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
    });
    return payload;
  } catch {
    return null;
  }
}
