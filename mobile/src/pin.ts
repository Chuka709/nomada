// PIN-ий дүрмийг бичих явцад хэлнэ. Эцсийн шийдвэр API-д (`api/src/driver-app/invite.ts` `weakPin`): хоёулаа ижил байна.
export const PIN_LENGTH = 6;

export function pinProblem(pin: string, login: string): string | null {
  if (!/^\d{6}$/.test(pin)) return `${PIN_LENGTH} оронтой тоо байна`;
  const d = Array.from(pin, Number);
  const step = (d[1] ?? 0) - (d[0] ?? 0);
  if ([0, 1, -1].includes(step) && d.every((x, i) => i === 0 || x - (d[i - 1] ?? 0) === step)) {
    return 'Дараалсан эсвэл ижил тоо байж болохгүй';
  }
  if (pin === pin.slice(0, 2).repeat(3) || pin === pin.slice(0, 3).repeat(2)) return 'Давтагдсан тоо байж болохгүй';
  if (login.replace(/\D/g, '').includes(pin)) return 'Утасны дугаарын хэсэг байж болохгүй';
  return null;
}
