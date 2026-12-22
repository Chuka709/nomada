// Centrifugo-гийн холболтын токен (docs/05: «Centrifugo сувагт зөвхөн JWT-д заасан сувгаар»).
// `channels` claim → server-side subscription: клиент өөрөө өөр суваг руу subscribe хийж чадахгүй
// (infra/local/centrifugo/config.json-д allow_subscribe_* хаалттай).
import { SignJWT } from 'jose';

/** stream/…/CentrifugoSink.channel-тэй яг ижил: `units:<tenant>` (жижиг үсгээр). */
export const unitsChannel = (tenantId: string): string => `units:${tenantId.toLowerCase()}`;

/** stream/…/CentrifugoSink.groupChannel-тэй яг ижил: `groups:<tenant>:<group>` (ADR-0011). */
export const groupChannel = (tenantId: string, groupId: string): string =>
  `groups:${tenantId.toLowerCase()}:${groupId.toLowerCase()}`;

/** stream/…/AlertSink.channel-тэй яг ижил: хэрэглэгчийн хувийн суваг `alerts:<tenant>:<user>` (ADR-0019 §7). */
export const alertsChannel = (tenantId: string, userId: string): string =>
  `alerts:${tenantId.toLowerCase()}:${userId.toLowerCase()}`;

/** Нэг токен дахь сувгийн дээд хязгаар: токены хэмжээ, Centrifugo-гийн subscription (ADR-0011). */
export const MAX_CHANNELS = 200;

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
  channels: string[],
  options: RealtimeTokenOptions,
  nowMs: number = Date.now(),
): Promise<RealtimeToken> {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + options.ttlSec;
  const token = await new SignJWT({ channels })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(new TextEncoder().encode(options.hmacSecret));
  return { token, channels, expires_at: new Date(exp * 1000).toISOString() };
}
