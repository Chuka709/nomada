import { describe, expect, it, vi } from 'vitest';
import { deliveryText, errorText } from '@/notifications/delivery-text';
import { createLink, createWebhook, retryDelivery, saveMine } from '@/notifications/notifications-api';

const reply = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

describe('мэдэгдлийн API', () => {
  it('тохиргоог бүхэлд нь илгээнэ', async () => {
    const mine = {
      email: { address: 'a@b.mn', enabled: true, last_test: null },
      telegram: { available: true, linked: true, name: 'Бат', enabled: false, last_test: null },
      min_severity: 'critical' as const,
      quiet_hours: { from: '22:00', to: '07:00' },
      timezone: 'Asia/Ulaanbaatar',
    };
    const f = reply(mine);
    expect(await saveMine(mine, f)).toEqual(mine);
    const [url, init] = f.mock.calls[0] ?? [];
    expect([url, init?.method]).toEqual(['/api/v1/me/notifications', 'PUT']);
    expect(JSON.parse(init?.body as string)).toEqual({
      email_enabled: true,
      telegram_enabled: false,
      min_severity: 'critical',
      quiet_hours: { from: '22:00', to: '07:00' },
    });
  });
  it('Telegram-аас өөр хаяг руу холбоос нээхгүй', async () => {
    const link = (url: string) => createLink(reply({ url, expires_at: '2026-12-22T00:00:00Z' }, 201));
    expect((await link('https://t.me/bot?start=x')).url).toContain('t.me');
    for (const bad of ['javascript:alert(1)', 'http://t.me/bot', 'https://t.me.evil.mn/bot']) {
      await expect(link(bad)).rejects.toThrow('хэлбэр');
    }
  });
  it('алдааны тайлбар, зам', async () => {
    const input = {
      name: 'A',
      url: 'https://10.0.0.1',
      min_severity: 'info' as const,
      include_location: false,
      events: [],
    };
    await expect(createWebhook(input, reply({ detail: 'url: дотоод сүлжээний хаяг болохгүй' }, 422))).rejects.toThrow(
      'дотоод',
    );
    const f = reply({ id: 'd' }, 202);
    await retryDelivery('w', 'd', f);
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/webhooks/w/deliveries/d/retry');
  });
});

it('хүргэлтийн үр дүнг хүний үгээр', () => {
  expect(deliveryText({ status: 'sent', error: null })).toBe('Илгээсэн');
  expect(deliveryText({ status: 'skipped', error: 'quiet_hours' })).toBe('Илгээгээгүй: чимээгүй цаг');
  expect(deliveryText({ status: 'failed', error: 'http_status', response_code: 500 })).toContain('HTTP 500');
  // Сангийн app.claim_notifications(), finish_notification()-ийн кодууд.
  for (const code of ['quiet_hours', 'channel_off', 'no_access', 'expired', 'telegram_blocked', 'http_status']) {
    expect(errorText(code), code).not.toBe('дотоод алдаа');
  }
  expect(errorText('шинэ_код')).toBe('дотоод алдаа');
});
