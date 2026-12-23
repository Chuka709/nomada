// Шалгалтын мөрүүдийн бичвэр (ADR-0023 §4). «Муу» гэж хэзээ ч хэлэхгүй: болсон, хүлээж байна, илгээдэггүй.
import type { Checks } from './api';

export type Tone = 'ok' | 'waiting' | 'none';
export interface CheckRow {
  key: 'connection' | 'gps' | 'ignition' | 'power';
  title: string;
  tone: Tone;
  text: string;
}
const NOT_SENT = 'Энэ төхөөрөмж илгээдэггүй';
const TONE = { ok: 'ok', waiting: 'waiting', not_sent: 'none', not_wired: 'none' } as const;

export function checkRows(c: Checks): CheckRow[] {
  const heard = c.connection.status === 'ok';
  const { gps, ignition: ign, power } = c;
  return [
    {
      key: 'connection',
      title: 'Холболт',
      tone: TONE[c.connection.status],
      text: heard ? `Өгөгдөл ирж байна · ${c.connection.messages} мессеж` : 'Эхний мессежийг хүлээж байна',
    },
    {
      key: 'gps',
      title: 'GPS',
      tone: TONE[gps.status],
      text:
        gps.status === 'ok'
          ? `Байршил тогтлоо${gps.satellites === null ? '' : ` · ${gps.satellites} дагуул`}`
          : gps.status === 'not_sent'
            ? 'Байршил ирээгүй байна. Антенны байрлалаа шалгана уу'
            : heard
              ? 'Байршил тогтоож байна. Машинаа ил газар гаргана уу'
              : 'Холболтын дараа шалгана',
    },
    {
      key: 'ignition',
      title: 'Асаалт',
      tone: TONE[ign.status],
      text:
        ign.status === 'ok'
          ? 'Асаасан, унтраасан хоёулаа ирлээ'
          : ign.status === 'not_wired'
            ? 'Утас холбоогүй'
            : ign.status === 'not_sent'
              ? NOT_SENT
              : ign.seen_on
                ? 'Асаасан нь ирлээ. Одоо түлхүүрээ унтраана уу'
                : ign.seen_off
                  ? 'Унтраасан нь ирлээ. Одоо түлхүүрээ асаана уу'
                  : heard
                    ? 'Түлхүүрээ асаагаад, дараа нь унтраана уу'
                    : 'Холболтын дараа шалгана',
    },
    {
      key: 'power',
      title: 'Гадаад тэжээл',
      tone: TONE[power.status],
      text:
        power.status === 'ok' && power.volts !== null
          ? `${power.volts.toFixed(1)} В`
          : power.status === 'not_sent'
            ? NOT_SENT
            : heard
              ? 'Хүлээж байна'
              : 'Холболтын дараа шалгана',
    },
  ];
}

/** Холбосноос хойш өнгөрсөн минут, серверийн цагаар. */
export const waitedMin = (c: Checks): number =>
  Math.max(0, Math.floor((Date.parse(c.checked_at) - Date.parse(c.since)) / 60_000));
/** Холбогдоогүй удвал шалгах зүйлсийг санал болгоно. */
export const HINT_AFTER_MIN = 3;
export const HINTS = [
  'Тэжээл: төхөөрөмжийн гэрэл асаж байна уу',
  'SIM карт: зөв суусан, дата эрхтэй, PIN кодгүй юу',
  'APN: операторынхоо APN-ийг тохируулсан уу',
  'Серверийн хаяг, порт: загвартаа тохирох уу',
];
