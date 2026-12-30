// Хэмжих нэгж (ADR-0035): сан, API, тооцоо км, км/ц, литрээр; зөвхөн хүнд харуулах мөчид хөрвүүлнэ.
import { z } from 'zod';
import type { T } from '../i18n/t';

export const DISTANCE_UNITS = ['km', 'mi'] as const;
export const VOLUME_UNITS = ['l', 'gal'] as const;
export const Measures = z.object({ distance: z.enum(DISTANCE_UNITS), volume: z.enum(VOLUME_UNITS) });
export type Measures = z.infer<typeof Measures>;
export const METRIC: Measures = { distance: 'km', volume: 'l' };

const KM_IN_MILE = 1.609344;
/** АНУ-ын галлон. */
const LITRES_IN_GALLON = 3.785411784;

// i18n-raw: мэдрэгчийн нэгжийг хэрэглэгч чөлөөт бичвэрээр бичдэг, гурван хэлний ердийн бичлэг.
const KNOWN: Readonly<Record<string, 'km' | 'kmh' | 'l'>> = { км: 'km', km: 'km', 'км/ц': 'kmh', 'км/ч': 'kmh', 'km/h': 'kmh', kmh: 'kmh', л: 'l', l: 'l', литр: 'l', liter: 'l', litre: 'l' };

export interface Local {
  unit: string;
  /** Утгыг үүгээр үржүүлнэ. */
  factor: number;
}
/** Нэгжийг тухайн хүнийхээр: «л» → «галлон». Танихгүй, эсвэл өөрчлөх шаардлагагүй бол хэвээр. */
export function localUnit(unit: string, m: Measures, t: T): Local {
  const known = KNOWN[unit.trim().toLowerCase().replace(/\.$/, '')];
  if (known === 'km' && m.distance === 'mi') return { unit: t('миль'), factor: 1 / KM_IN_MILE };
  if (known === 'kmh' && m.distance === 'mi') return { unit: t('миль/ц'), factor: 1 / KM_IN_MILE };
  if (known === 'l' && m.volume === 'gal') return { unit: t('галлон'), factor: 1 / LITRES_IN_GALLON };
  return { unit, factor: 1 };
}
/** «80 км/ц», «50 миль/ц». Миль рүү `digits` оронтой; км/ц нь өгөгдсөнөөрөө. */
export function speedText(kmh: number, m: Measures, t: T, digits = 0): string {
  const { unit, factor } = localUnit('км/ц', m, t); // i18n-raw: KNOWN-ийн түлхүүр
  return factor === 1 ? `${String(kmh)} ${t('км/ц')}` : `${String(Number((kmh * factor).toFixed(digits)))} ${unit}`;
}
