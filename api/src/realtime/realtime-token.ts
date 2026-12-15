// Centrifugo-гийн холболтын токен (docs/05: «Centrifugo сувагт зөвхөн JWT-д заасан сувгаар»).
// `channels` claim → server-side subscription: клиент өөрөө өөр суваг руу subscribe хийж чадахгүй
// (infra/local/centrifugo/config.json-д allow_subscribe_* хаалттай).
import { SignJWT } from 'jose';

/** stream/…/CentrifugoSink.channel-тэй яг ижил: `units:<tenant>` (жижиг үсгээр). */
export const unitsChannel = (tenantId: string): string => `units:${tenantId.toLowerCase()}`;

export interface RealtimeTokenOptions {
  hmacSecret: string;
  ttlSec: number;
}

export interface RealtimeToken {
  token: string;
  channels: string[];
  expires_at: string;
}

export async function signRealtimeToken(
  userId: string,
  tenantId: string,
  options: RealtimeTokenOptions,
  nowMs: number = Date.now(),
): Promise<RealtimeToken> {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + options.ttlSec;
  const channels = [unitsChannel(tenantId)];
  const token = await new SignJWT({ channels })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(new TextEncoder().encode(options.hmacSecret));
  return { token, channels, expires_at: new Date(exp * 1000).toISOString() };
}
