// Шалгалтын мөрүүдийн бичвэр (ADR-0023 §4). «Муу» гэж хэзээ ч хэлэхгүй: болсон, хүлээж байна, илгээдэггүй.
import type { Checks } from './api';
import { t } from '@/i18n/t';

export type Tone = 'ok' | 'waiting' | 'none';
export interface CheckRow {
  key: 'connection' | 'gps' | 'ignition' | 'power';
  title: string;
  tone: Tone;
  text: string;
}
const NOT_SENT = t('Энэ төхөөрөмж илгээдэггүй');
const TONE = { ok: 'ok', waiting: 'waiting', not_sent: 'none', not_wired: 'none' } as const;

export function checkRows(c: Checks): CheckRow[] {
  const heard = c.connection.status === 'ok';
  const { gps, ignition: ign, power } = c;
  return [
    {
      key: 'connection',
      title: t('Холболт'),
      tone: TONE[c.connection.status],
      text: heard ? t('Өгөгдөл ирж байна · {0} мессеж', c.connection.messages) : t('Эхний мессежийг хүлээж байна'),
    },
    {
      key: 'gps',
      title: 'GPS',
      tone: TONE[gps.status],
      text:
        gps.status === 'ok'
          ? gps.satellites === null
            ? t('Байршил тогтлоо')
            : t('Байршил тогтлоо · {0} дагуул', gps.satellites)
          : gps.status === 'not_sent'
            ? t('Байршил ирээгүй байна. Антенны байрлалаа шалгана уу')
            : heard
              ? t('Байршил тогтоож байна. Машинаа ил газар гаргана уу')
              : t('Холболтын дараа шалгана'),
    },
    {
      key: 'ignition',
      title: t('Асаалт'),
      tone: TONE[ign.status],
      text:
        ign.status === 'ok'
          ? t('Асаасан, унтраасан хоёулаа ирлээ')
          : ign.status === 'not_wired'
            ? t('Утас холбоогүй')
            : ign.status === 'not_sent'
              ? NOT_SENT
              : ign.seen_on
                ? t('Асаасан нь ирлээ. Одоо түлхүүрээ унтраана уу')
                : ign.seen_off
                  ? t('Унтраасан нь ирлээ. Одоо түлхүүрээ асаана уу')
                  : heard
                    ? t('Түлхүүрээ асаагаад, дараа нь унтраана уу')
                    : t('Холболтын дараа шалгана'),
    },
    {
      key: 'power',
      title: t('Гадаад тэжээл'),
      tone: TONE[power.status],
      text:
        power.status === 'ok' && power.volts !== null
          ? t('{0} В', power.volts.toFixed(1))
          : power.status === 'not_sent'
            ? NOT_SENT
            : heard
              ? t('Хүлээж байна')
              : t('Холболтын дараа шалгана'),
    },
  ];
}

/** Холбосноос хойш өнгөрсөн минут, серверийн цагаар. */
export const waitedMin = (c: Checks): number =>
  Math.max(0, Math.floor((Date.parse(c.checked_at) - Date.parse(c.since)) / 60_000));
/** Холбогдоогүй удвал шалгах зүйлсийг санал болгоно. */
export const HINT_AFTER_MIN = 3;
export const HINTS = [
  t('Тэжээл: төхөөрөмжийн гэрэл асаж байна уу'),
  t('SIM карт: зөв суусан, дата эрхтэй, PIN кодгүй юу'),
  t('APN, серверийн хаяг, порт: «Тохируулах заавар»-ын командуудыг илгээсэн үү'),
];
