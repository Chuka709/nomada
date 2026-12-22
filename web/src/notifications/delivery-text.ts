import type { DeliveryStatus } from './notifications-api';

export const CHANNEL_LABEL: Record<string, string> = { email: 'И-мэйл', telegram: 'Telegram', webhook: 'Webhook' };
export const STATUS_LABEL: Record<DeliveryStatus, string> = {
  pending: 'Илгээж байна',
  sent: 'Илгээсэн',
  failed: 'Хүргэгдсэнгүй',
  skipped: 'Илгээгээгүй',
};
export const EVENT_LABEL: Record<string, string> = {
  triggered: 'Эхэлсэн',
  resolved: 'Дууссан',
  test: 'Туршилт',
};

const ERROR: Record<string, string> = {
  quiet_hours: 'чимээгүй цаг',
  no_access: 'машиныг харах эрхгүй болсон',
  channel_disabled: 'суваг унтраалттай',
  expired: 'хугацаа нь дууссан',
  email_rejected: 'и-мэйл хаягийг сервер хүлээж авсангүй',
  email_service: 'и-мэйлийн үйлчилгээ хариу өгсөнгүй',
  telegram_blocked: 'Telegram дээр bot-ыг хаасан',
  telegram_service: 'Telegram хариу өгсөнгүй',
  telegram_rejected: 'Telegram мессежийг хүлээж авсангүй',
  rate_limited: 'хэт олон мессеж, хүлээж байна',
  forbidden_address: 'хаяг нь дотоод сүлжээ рүү заасан',
  timeout: '10 секундэд хариу өгсөнгүй',
  dns: 'домэйн нэр олдсонгүй',
  tls: 'TLS гэрчилгээ буруу',
  connection: 'холбогдож чадсангүй',
};

/** Алдааны кодыг хүний үгээр. Танихгүй код нууцлагдахгүй, ерөнхий үгээр гарна. */
export function errorText(error: string | null, code: number | null = null): string {
  if (error === null) return '';
  if (error === 'http_status') return `хүлээн авагч HTTP ${String(code ?? '')} буцаасан`;
  return ERROR[error] ?? 'дотоод алдаа';
}
export function deliveryText(d: { status: DeliveryStatus; error: string | null; response_code?: number | null }): string {
  const why = errorText(d.error, d.response_code);
  return why === '' ? STATUS_LABEL[d.status] : `${STATUS_LABEL[d.status]}: ${why}`;
}
