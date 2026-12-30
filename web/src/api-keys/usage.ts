// Түлхүүрийн хэрэглээний тоо, тайлбар: график, шалтгааны жагсаалтад.
import { t } from '@/i18n/t';

export const count = (n: number): string => n.toLocaleString('en-US').replaceAll(',', '\u00a0');

/** Алдааны хувь: цөөн ч гэсэн алдаатай бол 0% гэж харуулахгүй. */
export function errorShare(errors: number, requests: number): string {
  if (errors === 0 || requests === 0) return '0%';
  const p = (errors / requests) * 100;
  if (p < 1) return t('1%-иас бага');
  return errors < requests && p > 99 ? t('99%-иас их') : `${String(Math.round(p))}%`;
}

const REASON: Record<number, readonly [string, string]> = {
  400: [t('Буруу хүсэлт'), t('Талбарын утга, хэлбэр буруу. Хариуны detail-д аль талбар болохыг бичнэ')],
  402: [t('Төлбөр хоцорсон'), t('Байгууллагын эрх түр хаагдсан')],
  403: [t('Эрх хүрээгүй'), t('Түлхүүрт сонгоогүй эрх, зөвшөөрөөгүй IP хаяг, эсвэл асаагаагүй модуль')],
  404: [t('Олдсонгүй'), t('Хаяг буруу, эсвэл машин, захиалга нь түлхүүрт харагдахгүй')],
  409: [t('Зөрчилтэй'), t('Захиалга энэ өөрчлөлтийг авах төлөвт биш')],
  413: [t('Хэт том хүсэлт'), t('Нэг удаа илгээх мөрийг цөөлнө')],
  429: [t('Хэт олон хүсэлт'), t('Retry-After толгойд заасан хугацаанд хүлээгээд дахин илгээнэ')],
  499: [t('Хариу хүлээгээгүй'), t('Систем тань хариу ирэхээс өмнө холболтоо тасалсан')],
};
export function reason(status: number): { title: string; hint: string } {
  const r =
    REASON[status] ??
    (status >= 500
      ? ([t('Nomada-гийн алдаа'), t('Түр хүлээгээд дахин илгээнэ. Давтагдвал бидэнд мэдэгдэнэ үү')] as const)
      : ([t('Бусад алдаа'), ''] as const));
  return { title: r[0], hint: r[1] };
}

/** Босоо тэнхлэгийн дээд утга: дугуй тоо. */
export function axisTop(max: number): number {
  if (max <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 3, 4, 5, 6, 8, 10].map((k) => k * p).find((v) => v >= max) ?? max;
}
