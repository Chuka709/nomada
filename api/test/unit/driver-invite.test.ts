import { describe, expect, it } from 'vitest';
import { loginFromPhone, newInvite, parseInvite, weakPin } from '../../src/driver-app/invite';

describe('жолоочийн холбоос', () => {
  const tenant = '019b76f9-2c80-770c-af2b-08bf1473d029';
  it('байгууллагын id, hash буцаж гарна', () => {
    const { token, hash } = newInvite(tenant);
    expect(token).toMatch(/^drv_[\w-]{64}$/);
    expect(parseInvite(token)).toEqual({ tenantId: tenant, hash });
    expect(newInvite(tenant).token).not.toBe(token);
  });
  it('суурилуулагчийн холбоос жолоочийнхтой солигдохгүй', () => {
    const ins = newInvite(tenant, 'ins');
    expect(parseInvite(ins.token, 'ins')).toEqual({ tenantId: tenant, hash: ins.hash });
    expect(parseInvite(ins.token)).toBeNull();
    expect(parseInvite(newInvite(tenant).token, 'ins')).toBeNull();
  });
  it.each(['', 'drv_', 'nmd_' + 'a'.repeat(64), 'drv_' + 'a'.repeat(63), 'drv_' + 'a'.repeat(63) + '+'])('хэлбэр буруу: %s', (t) => {
    expect(parseInvite(t)).toBeNull();
  });
});

describe('нэвтрэх нэр утаснаас', () => {
  it.each([
    ['9911-2233', '99112233'],
    ['+976 9911 2233', '99112233'],
    ['99112233, 88001122', '99112233'],
    ['ажлын; 88001122', '88001122'],
    ['123', null],
    [null, null],
  ])('%s → %s', (phone, login) => {
    expect(loginFromPhone(phone)).toBe(login);
  });
});

describe('сул PIN', () => {
  it.each(['000000', '111111', '123456', '654321', '012345', '121212', '123123', '991122', '112233'])('%s татгалзана', (pin) => {
    expect(weakPin(pin, '99112233')).not.toBeNull();
  });
  it.each(['482917', '135790', '100200', '224466'])('%s болно', (pin) => {
    expect(weakPin(pin, '99112233')).toBeNull();
  });
});
