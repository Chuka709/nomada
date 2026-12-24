// Push бүртгэл session-той холбогдоно: төхөөрөмжийг гаргахад мэдэгдэл нь ч зогсдог байх нөхцөл.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { syncPush } from '@/alerts/push';
import { addPushDevice, removePushDevice } from '@/notifications/notifications-api';

vi.mock('@/notifications/notifications-api', () => ({
  getMine: () => Promise.resolve({ push: { public_key: 'AQID' } }),
  addPushDevice: vi.fn(() => Promise.resolve('new')),
  removePushDevice: vi.fn(() => Promise.resolve()),
}));

const KEY = 'nomada.alert-push';
const store = new Map<string, string>();
const saved = () => JSON.parse(store.get(KEY) ?? 'null') as { id: string; session?: string } | null;
const save = (session?: string) => store.set(KEY, JSON.stringify({ id: 'old', user: 'u', at: Date.now(), session }));

beforeEach(() => {
  const sub = {
    options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer },
    toJSON: () => ({ endpoint: 'https://push.example/x', keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: () => Promise.resolve(true),
  };
  const registration = { active: {}, pushManager: { getSubscription: () => Promise.resolve(sub) } };
  const Permission = { permission: 'granted' };
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: () => Promise.resolve(registration),
      register: () => Promise.resolve(registration),
    },
  });
  vi.stubGlobal('Notification', Permission);
  vi.stubGlobal('window', {
    PushManager: {},
    Notification: Permission,
    dispatchEvent: () => true,
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });
});
afterEach(() => {
  store.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('ижил session, эсвэл хараахан мэдэгдээгүй бол дахин бүртгэхгүй', async () => {
  save('s1');
  await syncPush('u', 's1');
  await syncPush('u', null);
  expect(addPushDevice).not.toHaveBeenCalled();
});

it('дахин нэвтэрсэн, эсвэл session-гүй хуучин бүртгэл бол шинэ session-д шилжинэ', async () => {
  for (const old of ['s1', undefined]) {
    save(old);
    await syncPush('u', 's2');
    expect(saved()).toMatchObject({ id: 'new', session: 's2' });
  }
  expect(addPushDevice).toHaveBeenCalledTimes(2);
  await syncPush('u', 's2');
  expect(addPushDevice).toHaveBeenCalledTimes(2);
});

it('өөр хүн нэвтэрсэн бол цуцална', async () => {
  save('s1');
  await syncPush('other', 's2');
  expect(removePushDevice).toHaveBeenCalledWith('old');
  expect(saved()).toBeNull();
});
