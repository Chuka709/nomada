// Жолооч машинаа өөрөө сонгох (M04 [P1]): нэр, хайлт, нэвтрэх үеийн автомат оноолт.
import { ApiError, autoTakeUnit, type MyUnit } from './api';

export const unitLabel = (u: { name: string; plate_number: string | null }): string =>
  [u.name, u.plate_number].filter((x, i, a) => x && a.indexOf(x) === i).join(' · ');

const squash = (s: string): string => s.toLocaleLowerCase('mn').replace(/[\s·-]+/g, '');
export const matchUnits = (units: readonly MyUnit[], q: string): MyUnit[] =>
  units.filter((u) => squash(unitLabel(u)).includes(squash(q)));

/** Дөнгөж нэвтэрсэн, машингүй жолоочид л. Бүтэлгүйтвэл жолооч өөрөө сонгоно: ажлыг нь саатуулахгүй. */
export async function takeOnLogin(p: { unit: unknown; can_choose_unit: boolean }): Promise<boolean> {
  if (p.unit !== null || !p.can_choose_unit) return false;
  try {
    return (await autoTakeUnit()).assigned;
  } catch (err) {
    if (err instanceof ApiError && err.kind === 'signed_out') throw err;
    return false;
  }
}
