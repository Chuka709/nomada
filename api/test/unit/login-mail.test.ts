// Шинэ төхөөрөмжийн и-мэйл: хэрэглэгчийн цагаар, танигдаагүй хөтөч, дахин оролдоход ижил id.
import { expect, it } from 'vitest';
import { composeLogin, html, plain } from '../../src/notify/messages';
import { LoginMail } from '../../src/notify/types';

const mail = (o: object = {}): LoginMail =>
  LoginMail.parse({
    tenant_id: 't', user_id: 'u', session_id: 's', attempt: 1, email: 'a@b.test', name: 'Бат', browser: 'Chrome', os: 'Windows',
    signed_in_at: new Date('2026-12-24T11:30:00Z'), timezone: 'Asia/Hovd', ...o,
  });

it('төхөөрөмж, цаг, шалгах холбоос', () => {
  const t = composeLogin(mail(), 'https://w');
  expect(t.subject).toBe('Шинэ төхөөрөмжөөс нэвтэрлээ: Chrome, Windows');
  expect(t.lines.slice(0, 2)).toEqual(['Төхөөрөмж: Chrome, Windows', 'Цаг: 2026-12-24 18:30 (Asia/Hovd)']);
  expect(plain(t)).toContain('https://w/settings/sessions');
  expect(html(t, { label: 'x', url: 'y' })).toContain('https://w/settings/sessions');
});

it('танигдаагүй хөтөч; дахин оролдлого ижил message_id', () => {
  expect(composeLogin(mail({ browser: null, os: null }), 'https://w').subject).toContain('Танигдаагүй хөтөч');
  expect(mail({ attempt: 2 }).message_id).toBe(mail().message_id);
});
