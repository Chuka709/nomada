// Жолоочийн (ADR-0022 §7) ба анхааруулгын push: RFC 8291-ийн жишиг, зөвшөөрөгдсөн үйлчилгээ, толгой мэдээлэл, хариуны утга.
import { createPublicKey, randomBytes } from 'node:crypto';
import { jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { METRIC } from '../../src/common/measures';
import { isPushEndpoint } from '../../src/notify/push-endpoint';
import { alertPushSender, driverPushSender, encryptPush, pushPoster, vapidPublicKey } from '../../src/notify/push-sender';
import type { DriverPush, Message } from '../../src/notify/types';
import { decryptPush, startFakePush } from '../int/helpers/fake-push';

const b = (v: string) => Buffer.from(v, 'base64url');

describe('шифрлэлт', () => {
  it('RFC 8291 Appendix A', () => {
    const out = encryptPush(
      'When I grow up, I want to be a watermelon',
      b('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'),
      b('BTBZMqHH6r4Tts7J_aSIgg'),
      { salt: b('DGv6ra1nlYgDCS1FRnbzlw'), privateKey: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') },
    );
    expect(out.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
    expect(decryptPush(out, b('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94'), b('BTBZMqHH6r4Tts7J_aSIgg'))).toContain('watermelon');
  });
});

describe('push үйлчилгээний хаяг', () => {
  const strict = { allowLocal: false };
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc:def',
    'https://web.push.apple.com/QH1x',
    'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://wns2-par02p.notify.windows.com/w/?token=x',
  ])('зөв: %s', (u) => {
    expect(isPushEndpoint(u, strict)).toBe(true);
  });
  it.each([
    'http://fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'https://fcm.googleapis.com.evil.test/x',
    'https://evilpush.apple.com.test/x',
    'https://notify.windows.com.evil/x',
    'https://user:pw@fcm.googleapis.com/x',
    'https://10.0.0.5/x',
    'http://localhost:9/x',
    `https://fcm.googleapis.com/${'x'.repeat(1000)}`,
    'биш',
  ])('буруу: %s', (u) => {
    expect(isPushEndpoint(u, strict)).toBe(false);
  });
  it('local зөвхөн зөвшөөрсөн үед', () => {
    expect(isPushEndpoint('http://127.0.0.1:9/x', { allowLocal: true })).toBe(true);
    expect(isPushEndpoint('http://10.0.0.5/x', { allowLocal: true })).toBe(false);
  });
});

describe('илгээх', () => {
  const privateKey = randomBytes(32).toString('base64url');
  let push: Awaited<ReturnType<typeof startFakePush>>;
  beforeAll(async () => {
    push = await startFakePush();
  });
  afterAll(() => push.close());
  const post = () => pushPoster({ privateKey, subject: 'https://nomada.test', policy: { allowLocal: true }, timeoutMs: 2_000 });
  const send = () => driverPushSender(post());
  const job = (x: Partial<DriverPush> = {}): { m: DriverPush; open: (v: Buffer) => string } => {
    const br = push.browser('a');
    return {
      open: br.open,
      m: {
        tenant_id: 't', device_id: 'd', kind: 'message', claim_id: 'c', message_id: 'c', endpoint: br.endpoint,
        p256dh: Buffer.from(br.p256dh, 'base64url').toString('base64'), auth: Buffer.from(br.auth, 'base64url').toString('base64'), ...x,
      },
    };
  };

  it('зөвхөн төрөл явна; VAPID гарын үсэг хүчинтэй', async () => {
    const { m, open } = job();
    expect(await send()(m)).toEqual({ ok: true, code: 201 });
    const hit = push.hits.at(-1);
    expect(open(hit?.body ?? Buffer.alloc(0))).toBe('{"kind":"message"}');
    expect(hit?.headers).toMatchObject({ 'content-encoding': 'aes128gcm', urgency: 'high', topic: 'message', ttl: '43200' });
    const [, jwt = '', k = ''] = /^vapid t=([^,]+), k=(.+)$/.exec(String(hit?.headers.authorization)) ?? [];
    const pub = vapidPublicKey(privateKey);
    expect(k).toBe(pub.toString('base64url'));
    const key = createPublicKey({
      format: 'jwk',
      key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
    });
    const { payload } = await jwtVerify(jwt, key, { audience: push.base, algorithms: ['ES256'] });
    expect(payload.sub).toBe('https://nomada.test');
    expect((payload.exp ?? 0) * 1000 - Date.now()).toBeLessThan(24 * 3_600_000);
  });

  it.each([
    [410, {}, { gone: true }],
    [404, {}, { gone: true }],
    [403, {}, { permanent: true }],
    [429, { 'retry-after': '7' }, { retryAfterS: 7 }],
    [429, { 'retry-after': '99999999999' }, { retryAfterS: 3600 }],
    [503, {}, {}],
  ])('хариу %i', async (status, headers, want) => {
    push.reply.status = status;
    push.reply.headers = headers;
    expect(await send()(job().m)).toEqual({ ok: false, error: 'http_status', code: status, ...want });
    push.reply.status = 201;
    push.reply.headers = {};
  });

  it('буруу түлхүүр, жагсаалтаас гадуурх хаяг руу холбогдохгүй', async () => {
    const n = push.hits.length;
    const bad = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64');
    expect(await send()(job({ p256dh: bad }).m)).toMatchObject({ ok: false, error: 'bad_key', gone: true });
    expect(await send()(job({ endpoint: 'https://evil.test/x' }).m)).toMatchObject({ ok: false, error: 'forbidden_address', gone: true });
    expect(push.hits).toHaveLength(n);
  });

  it('анхааруулга: бүх хөтөч рүү; нэгэнд нь хүрвэл хангалттай, байхгүй болсныг хасна', async () => {
    const devices = ['a', 'b'].map((id) => {
      const br = push.browser(id);
      return { id, endpoint: br.endpoint, p256dh: Buffer.from(br.p256dh, 'base64url').toString('base64'), auth: Buffer.from(br.auth, 'base64url').toString('base64') };
    });
    const m: Message = {
      message_id: 'm', tenant_id: 't', language: 'mn', measures: METRIC, event: 'test', urgent: false, total: 1, target: { timezone: 'Asia/Ulaanbaatar', devices }, items: [],
    };
    const dropped: string[] = [];
    const run = (codes: Record<string, number>) =>
      alertPushSender(
        (to) => {
          const code = codes[to.endpoint.slice(-1)] ?? 0;
          return Promise.resolve(code === 201 ? { ok: true, code } : { ok: false, error: 'http_status', code, ...(code === 410 ? { gone: true } : {}) });
        },
        (tenant, d) => {
          dropped.push(`${tenant}/${d.id}`);
          return Promise.reject(new Error('сан'));
        },
      )(m);
    expect(await run({ a: 410, b: 201 })).toEqual({ ok: true, code: 201 });
    expect(dropped).toEqual(['t/a']);
    expect(await run({ a: 410, b: 503 })).toMatchObject({ ok: false, code: 503 });
    expect(await run({ a: 410, b: 410 })).toEqual({ ok: false, error: 'push_gone', code: null, permanent: true });

    push.hits.length = 0;
    expect(await alertPushSender(post(), () => Promise.resolve())(m)).toEqual({ ok: true, code: 201 });
    expect(push.hits.map((h) => h.path).sort()).toEqual(['/a', '/b']);
    expect(push.hits[0]?.headers).toMatchObject({ ttl: '3600', urgency: 'high' });
    expect(push.hits[0]?.headers).not.toHaveProperty('topic');
  });
});
