import { t } from '@/i18n/t';
import type { DeliveryStatus, WebhookEvent } from './notifications-api';

export const CHANNEL_LABEL: Record<string, string> = {
  email: t('И-мэйл'),
  telegram: 'Telegram',
  webhook: 'Webhook',
  push: 'Push',
};
export const STATUS_LABEL: Record<DeliveryStatus, string> = {
  pending: t('Илгээж байна'),
  sent: t('Илгээсэн'),
  failed: t('Хүргэгдсэнгүй'),
  skipped: t('Илгээгээгүй'),
};
export const EVENT_LABEL: Record<string, string> = {
  triggered: t('Эхэлсэн'),
  resolved: t('Дууссан'),
  test: t('Туршилт'),
  order_status_changed: t('Захиалгын төлөв'),
  order_arrived: t('Цэгт очсон'),
  order_delivered: t('Хүргэсэн'),
};
export const WEBHOOK_EVENT_LABEL: Record<WebhookEvent, string> = {
  'alert.triggered': t('Анхааруулга эхэлсэн'),
  'alert.resolved': t('Анхааруулга дууссан'),
  'order.status_changed': t('Захиалгын төлөв өөрчлөгдсөн'),
  'order.arrived': t('Машин цэгт очсон'),
  'order.delivered': t('Захиалга хүргэсэн'),
};

const ERROR: Record<string, string> = {
  quiet_hours: t('чимээгүй цаг'),
  no_access: t('машиныг харах эрхгүй болсон'),
  channel_off: t('суваг унтраалттай'),
  expired: t('хугацаа нь дууссан'),
  email_rejected: t('и-мэйл хаягийг сервер хүлээж авсангүй'),
  email_service: t('и-мэйлийн үйлчилгээ хариу өгсөнгүй'),
  telegram_blocked: t('Telegram дээр bot-ыг хаасан'),
  telegram_service: t('Telegram хариу өгсөнгүй'),
  telegram_rejected: t('Telegram мессежийг хүлээж авсангүй'),
  push_gone: t('хөтөч дээр унтраасан'),
  rate_limited: t('хэт олон мессеж, хүлээж байна'),
  forbidden_address: t('хаяг нь дотоод сүлжээ рүү заасан'),
  timeout: t('10 секундэд хариу өгсөнгүй'),
  dns: t('домэйн нэр олдсонгүй'),
  tls: t('TLS гэрчилгээ буруу'),
  connection: t('холбогдож чадсангүй'),
};

/** Алдааны кодыг хүний үгээр. Танихгүй код нууцлагдахгүй, ерөнхий үгээр гарна. */
export function errorText(error: string | null, code: number | null = null): string {
  if (error === null) return '';
  if (error === 'http_status') return t('хүлээн авагч HTTP {0} буцаасан', String(code ?? ''));
  return ERROR[error] ?? t('дотоод алдаа');
}
export function deliveryText(d: {
  status: DeliveryStatus;
  error: string | null;
  response_code?: number | null;
}): string {
  const why = errorText(d.error, d.response_code);
  return why === '' ? STATUS_LABEL[d.status] : `${STATUS_LABEL[d.status]}: ${why}`;
}
