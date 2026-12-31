// Арга хэмжээний жагсаалтын бичвэр: нэг мөрөнд нэг алхам.
import { t } from '@/i18n/t';

export const MAX_STEPS = 10;
export const MAX_STEP = 200;

/** Хоосон мөр, захын зайг хаяна. */
export const cleanSteps = (lines: readonly string[]): string[] => lines.map((s) => s.trim()).filter((s) => s !== '');

export function stepsError(lines: readonly string[]): string | undefined {
  const steps = cleanSteps(lines);
  if (steps.length > MAX_STEPS) return t('{0}-аас олон алхам болохгүй', MAX_STEPS);
  if (steps.some((s) => s.length > MAX_STEP)) return t('Нэг алхам {0} тэмдэгтээс ихгүй', MAX_STEP);
  if (new Set(steps).size !== steps.length) return t('Ижил алхам давхардсан байна');
  return undefined;
}
