// Төхөөрөмжийн дугаар унших, шалгах (ADR-0023 §5). Цэвэр функц: тест `test/install.test.ts`.
import { t } from '@/i18n/t';

/** IMEI-ийн сүүлийн орон нь шалгах цифр (Luhn): нэг орон буруу бичсэн, буруу уншсаныг барина. */
export function validImei(s: string): boolean {
  if (!/^\d{15}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    const d = Number(s[i]) * (i % 2 === 1 ? 2 : 1);
    sum += d > 9 ? d - 9 : d;
  }
  return sum % 10 === 0;
}

/** Шошгоны кодоос IMEI. QR-д SN, загвар хамт байж болно; хоёр өөр IMEI (хоёр SIM-тэй) бол сонгохгүй. */
export function imeiFrom(text: string): string | null {
  const found = new Set((text.match(/(?<!\d)\d{15}(?!\d)/g) ?? []).filter(validImei));
  const [only] = found;
  return found.size === 1 && only !== undefined ? only : null;
}

const SHAPE = /^[0-9A-Za-z_-]{4,32}$/;
/** `error` — илгээхгүй; `doubt` — асууж баталгаажуулна: IMEI биш дугаартай төхөөрөмж ч бий. */
export function checkSerial(s: string): { error: string } | { doubt: string } | null {
  if (!SHAPE.test(s)) return { error: t('Дугаар 4–32 үсэг, тоо байна') };
  if (/^\d{14,16}$/.test(s) && !validImei(s)) {
    return {
      doubt:
        s.length === 15
          ? t('Энэ IMEI-ийн шалгах цифр таарахгүй байна. Шошготой дахин тулгана уу')
          : t('IMEI 15 оронтой байдаг, энэ нь {0} оронтой байна. Шошготой дахин тулгана уу', s.length),
    };
  }
  return null;
}

/** 4 оронгоор: шошготой нүдээр тулгахад. Таслагдахгүй зайтай: дугаар мөр дундуур хуваагдахгүй. */
export const spaced = (s: string): string => (/^\d{12,}$/.test(s) ? s.replace(/(\d{4})(?=\d)/g, '$1\u00a0') : s);
