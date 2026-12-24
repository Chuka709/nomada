// Түлхүүрийн хэрэглээний тоо, тайлбар: график, шалтгааны жагсаалтад.

export const count = (n: number): string => n.toLocaleString('en-US').replaceAll(',', '\u00a0');

/** Алдааны хувь: цөөн ч гэсэн алдаатай бол 0% гэж харуулахгүй. */
export function errorShare(errors: number, requests: number): string {
  if (errors === 0 || requests === 0) return '0%';
  const p = (errors / requests) * 100;
  if (p < 1) return '1%-иас бага';
  return errors < requests && p > 99 ? '99%-иас их' : `${String(Math.round(p))}%`;
}

const REASON: Record<number, readonly [string, string]> = {
  400: ['Буруу хүсэлт', 'Талбарын утга, хэлбэр буруу. Хариуны detail-д аль талбар болохыг бичнэ'],
  402: ['Төлбөр хоцорсон', 'Байгууллагын эрх түр хаагдсан'],
  403: ['Эрх хүрээгүй', 'Түлхүүрт сонгоогүй эрх, зөвшөөрөөгүй IP хаяг, эсвэл асаагаагүй модуль'],
  404: ['Олдсонгүй', 'Хаяг буруу, эсвэл машин, захиалга нь түлхүүрт харагдахгүй'],
  409: ['Зөрчилтэй', 'Захиалга энэ өөрчлөлтийг авах төлөвт биш'],
  413: ['Хэт том хүсэлт', 'Нэг удаа илгээх мөрийг цөөлнө'],
  429: ['Хэт олон хүсэлт', 'Retry-After толгойд заасан хугацаанд хүлээгээд дахин илгээнэ'],
  499: ['Хариу хүлээгээгүй', 'Систем тань хариу ирэхээс өмнө холболтоо тасалсан'],
};
export function reason(status: number): { title: string; hint: string } {
  const r =
    REASON[status] ??
    (status >= 500
      ? (['Nomada-гийн алдаа', 'Түр хүлээгээд дахин илгээнэ. Давтагдвал бидэнд мэдэгдэнэ үү'] as const)
      : (['Бусад алдаа', ''] as const));
  return { title: r[0], hint: r[1] };
}

/** Босоо тэнхлэгийн дээд утга: дугуй тоо. */
export function axisTop(max: number): number {
  if (max <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 3, 4, 5, 6, 8, 10].map((k) => k * p).find((v) => v >= max) ?? max;
}
