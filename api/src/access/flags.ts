// Туршилтын функц (ADR-0029). Тодорхойлолт энд, асаалттай эсэх нь санд (админ вэб → «Туршилтын функц»). Анхдагч нь унтраалттай.
// Функц бүгдэд нээгдмэгц шалгалтыг нь, энд байгаа мөрийг нь арилгана.
export interface FlagDefinition {
  key: string;
  /** Админ вэбд ажилтанд харагдана. */
  title: string;
  about: string;
  /** Арилгах үүрэгтэй хэсэг. */
  owner: string;
  added: string;
  /** Энэ өдрөөс өмнө кодоос арилгана: нэмснээс хойш 180 хоног хүртэл. */
  removeBy: string;
}

export const FLAGS = [
  {
    key: 'languages',
    title: 'Англи, орос хэл',
    about: 'Хэрэглэгч Тохиргоо → «Дэлгэцийн тохиргоо»-ноос хэлээ сонгоно. Газрын зураг, машин, анхааруулга, жолооч, геозон, цэг, захиалга, маршрут, чат, мессежийн түүх, тайлан, мэдрэгч, хэрэглэгч, үүрэг, API түлхүүр, нэвтрэлт, бүлэг, нэмэлт талбарын тохиргоо орчуулагдсан, бусад нь монголоор',
    owner: 'Вэб',
    added: '2026-12-30',
    removeBy: '2027-06-01',
  },
] as const satisfies readonly FlagDefinition[];
export type Flag = (typeof FLAGS)[number]['key'];
export const isFlag = (x: string): x is Flag => FLAGS.some((f) => f.key === x);
