import { jwtVerify } from 'jose';
import { describe, expect, it } from 'vitest';
import { groupChannel, signRealtimeToken, unitsChannel } from '../../src/realtime/realtime-token';

const SECRET = 'test_secret_16_chars';
const TENANT = '019b76e9-ea40-7ea1-8569-05cf5691a602';
const USER = '019b76f1-8b66-7ee0-a68f-168240d7a263';

describe('signRealtimeToken', () => {
  it('Centrifugo-гийн HS256 токен: sub, зөвхөн tenant-ийн суваг, богино хугацаа', async () => {
    const now = Date.parse('2026-12-15T08:00:00Z');
    const t = await signRealtimeToken(USER, [unitsChannel(TENANT)], { hmacSecret: SECRET, ttlSec: 600 }, now);
    const { payload, protectedHeader } = await jwtVerify(t.token, new TextEncoder().encode(SECRET), {
      currentDate: new Date(now),
      algorithms: ['HS256'],
    });
    expect(protectedHeader.alg).toBe('HS256');
    expect(payload).toEqual({ sub: USER, channels: [`units:${TENANT}`], iat: now / 1000, exp: now / 1000 + 600 });
    expect(t).toMatchObject({ channels: [`units:${TENANT}`], expires_at: '2026-12-15T08:10:00.000Z' });
  });

  it('өөр түлхүүрээр баталгаажихгүй', async () => {
    const t = await signRealtimeToken(USER, [unitsChannel(TENANT)], { hmacSecret: SECRET, ttlSec: 600 });
    await expect(jwtVerify(t.token, new TextEncoder().encode('other_secret_16_ch'))).rejects.toThrow();
  });

  it('суваг нь stream-ийн CentrifugoSink.channel-тэй ижил (жижиг үсэг)', () => {
    expect(unitsChannel(TENANT.toUpperCase())).toBe(`units:${TENANT}`);
  });

  it('бүлгийн суваг нь stream-ийн CentrifugoSink.groupChannel-тэй ижил (жижиг үсэг)', () => {
    const g = '019b76e9-ea41-74bb-ab30-e1975b66c464';
    expect(groupChannel(TENANT.toUpperCase(), g.toUpperCase())).toBe(`groups:${TENANT}:${g}`);
  });
});
