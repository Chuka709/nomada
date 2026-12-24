import { describe, expect, it } from 'vitest';
import type { Incoming } from '@/alerts/popups';
import { DEFAULT_PREFS, desktopText, parsePrefs, soundFor, take } from '@/alerts/signal';

const a = (id: string, severity: Incoming['severity'], message: string | null = null): Incoming => ({
  id,
  rule_name: 'Хурд',
  severity,
  unit_name: 'Машин 1',
  fired_at: '2026-12-24T08:00:00.000Z',
  sensors: [],
  message,
});

describe('анхааруулгын дуу, компьютерын мэдэгдэл', () => {
  it('тохиргоо: хоосон, эвдэрсэн бол анхдагч; буруу талбар л анхдагч болно', () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs('{')).toEqual(DEFAULT_PREFS);
    expect(parsePrefs('{"sound":"loud","desktop":true}')).toEqual({ sound: 'critical', desktop: true });
  });
  it('түвшнээр дуугарна; зэрэг ирвэл хамгийн ноцтойгоор нэг удаа', () => {
    expect(soundFor([a('1', 'info')], 'warning')).toBeNull();
    expect(soundFor([a('1', 'info')], 'all')).toBe('soft');
    expect(soundFor([a('1', 'warning')], 'critical')).toBeNull();
    expect(soundFor([a('1', 'info'), a('2', 'critical')], 'critical')).toBe('urgent');
    expect(soundFor([a('1', 'critical')], 'off')).toBeNull();
    expect(soundFor([], 'all')).toBeNull();
  });
  it('мэдэгдлийн текст: дүрмийн өөрийн текст, олон бол тоо ба ноцтой нь', () => {
    expect(desktopText([])).toBeNull();
    expect(desktopText([a('1', 'warning')])).toMatchObject({ title: 'Хурд — Машин 1', href: '/alerts?id=1' });
    expect(desktopText([a('1', 'warning', 'Хурдан явна')])).toMatchObject({ title: 'Хурд', body: 'Хурдан явна' });
    expect(desktopText([a('1', 'info'), a('2', 'critical')])).toMatchObject({
      title: '2 шинэ анхааруулга',
      tag: '2',
      href: '/alerts',
      critical: true,
    });
  });
  it('нэг анхааруулгыг хоёр дахь таб авахгүй; бүртгэл хязгаартай', () => {
    const first = take(null, ['a', 'b']);
    expect(first.mine).toEqual(['a', 'b']);
    expect(take(first.next, ['b', 'c']).mine).toEqual(['c']);
    expect(take('эвдэрсэн', ['a']).mine).toEqual(['a']);
    const many = take(
      null,
      Array.from({ length: 400 }, (_, i) => String(i)),
    );
    expect(JSON.parse(many.next)).toHaveLength(300);
  });
});
