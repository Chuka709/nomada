// Хоёр шатлалт асаахыг зөвлөх сануулга: хэнд, хэзээ (ADR-0048).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hideReminder, reminderDue, reminderSettled } from '@/sessions/mfa-reminder';

const DAY = 86_400_000;
let store: Record<string, string>;
beforeEach(() => {
  store = {};
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
    },
  });
});

describe('хоёр шатлалтын сануулга', () => {
  it('хаавал 30 хоног, асаасан бол өдөртөө дахин асуухгүй; өөр хүнд үйлчлэхгүй', () => {
    expect(reminderDue('a@x.test', 0)).toBe(true);
    hideReminder('a@x.test', 0);
    expect(reminderDue('a@x.test', 30 * DAY - 1)).toBe(false);
    expect(reminderDue('a@x.test', 30 * DAY)).toBe(true);
    expect(reminderDue('b@x.test', 1)).toBe(true);
    reminderSettled('a@x.test', 0);
    expect(reminderDue('a@x.test', DAY - 1)).toBe(false);
    expect(reminderDue('a@x.test', DAY)).toBe(true);
  });

  it('гэмтсэн утга асууна; хадгалах боломжгүй хөтчид залхаахгүй', () => {
    store['nomada.mfa-reminder'] = '{"email":1}';
    expect(reminderDue('a@x.test')).toBe(true);
    vi.stubGlobal('window', {
      get localStorage() {
        throw new Error('хаалттай');
      },
    });
    expect(reminderDue('a@x.test')).toBe(false);
    expect(() => {
      hideReminder('a@x.test');
    }).not.toThrow();
  });
});
