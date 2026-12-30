import { describe, expect, it } from 'vitest';
import type { UsageTenant } from '@/usage/usage-api';
import { alerts, heavyTenants, perUnitDay, sortTenants } from '@/usage/usage-text';

const t = (name: string, messages: number, unit_days: number, more: Partial<UsageTenant> = {}): UsageTenant => ({
  tenant_id: name,
  name,
  status: 'active',
  messages,
  unit_days,
  reports: 0,
  api_requests: 0,
  alert_emails: 0,
  alert_telegrams: 0,
  alert_pushes: 0,
  webhooks: 0,
  ...more,
});

describe('хэрэглээ', () => {
  it('нэг машин өдөрт; мессежгүй бол алга', () => {
    expect(perUnitDay(t('A', 100, 3))).toBe(33);
    expect(perUnitDay(t('A', 0, 0))).toBeNull();
  });

  it('голчоос 3 дахин их нь «өндөр»; байгууллага цөөн бол тэмдэглэхгүй', () => {
    const few = [t('A', 100, 1), t('B', 100, 1), t('C', 1000, 1)];
    expect(heavyTenants(few).size).toBe(0);
    // D чимээгүй тул голчид орохгүй. Том парк нийт мессежээр их ч нэг машинд хэвийн.
    const items = [...few, t('D', 0, 0), t('E', 100_000, 1000)];
    expect([...heavyTenants(items)]).toEqual(['C']);
  });

  it('эрэмбэ: сонгосон хэмжүүрээр ихээс нь, тэнцвэл нэрээр', () => {
    const items = [t('B', 10, 10), t('A', 10, 1), t('C', 5, 0, { api_requests: 9, webhooks: 2, alert_pushes: 1 })];
    expect(sortTenants(items, 'messages').map((x) => x.name)).toEqual(['A', 'B', 'C']);
    expect(sortTenants(items, 'rate').map((x) => x.name)).toEqual(['A', 'B', 'C']);
    expect(sortTenants(items, 'api')[0]?.name).toBe('C');
    expect(alerts(items[2] as UsageTenant)).toBe(3);
  });
});
