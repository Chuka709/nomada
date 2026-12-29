import { describe, expect, it } from 'vitest';
import { readyCommand, stepTitle, validApn } from '@/units/setup-text';

describe('төхөөрөмж тохируулах команд', () => {
  it('APN нөхөж, эхний зайг хэвээр үлдээнэ; дутуу бол хуулуулахгүй', () => {
    const c = '  setparam 2001:{apn}';
    expect(readyCommand(c, ' internet ')).toBe('  setparam 2001:internet');
    expect(readyCommand(c, '')).toBeNull();
    expect(readyCommand(c, 'a;2004:evil.test')).toBeNull();
    expect(readyCommand('PARAM#', '')).toBe('PARAM#');
    expect(readyCommand(null, 'internet')).toBeNull();
  });
  it('APN-ий `$&` мэт орлуулах тэмдэгт хүчингүй; үл мэдэгдэх алхам нэртэй', () => {
    expect(validApn('$&')).toBe(false);
    expect(validApn('m2m.operator-1')).toBe(true);
    expect(stepTitle('future')).toBe('Нэмэлт тохиргоо');
  });
});
