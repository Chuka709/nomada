// Танигдсан параметрийн бэлэн тохиргоо (ADR-0025 §4). Санал болгоно, автоматаар үүсгэхгүй.
import { MN, type T } from '../i18n/t';
import type { SensorKind, Source } from './sensor';

export interface Preset {
  name: string;
  kind: SensorKind;
  unit: string;
  /** Нэр нь төхөөрөмж, дамжуулагчаас хамаарна: Traccar-ийн нэр, Wialon-ы нэр, Teltonika-гийн AVL ID. */
  sources: Source[];
}
const s = (param: string, factor = 1): Source => ({ param, factor });

export const presets = (t: T): Preset[] => [
  { name: t('Тэжээлийн хүчдэл'), kind: 'voltage', unit: t('В'), sources: [s('power'), s('pwr_ext'), s('io_66', 0.001)] },
  { name: t('Төхөөрөмжийн батарей'), kind: 'battery', unit: t('В'), sources: [s('battery'), s('pwr_int'), s('io_67', 0.001)] },
  { name: t('Гүйлтийн тоолуур'), kind: 'odometer', unit: t('км'), sources: [s('odometer', 0.001), s('io_16', 0.001)] },
  { name: t('Мото цагийн тоолуур'), kind: 'engine_hours', unit: t('цаг'), sources: [s('hours', 1 / 3_600_000)] },
  { name: t('Түлшний түвшин'), kind: 'fuel_level', unit: '%', sources: [s('fuelLevel')] },
  { name: t('Түлш'), kind: 'fuel_level', unit: t('л'), sources: [s('fuel')] },
  // Нэгж нь мэдрэгчээс хамаарна: хүн сонгоно.
  { name: t('Түлшний мэдрэгч'), kind: 'fuel_level', unit: '', sources: [s('fuel_level')] },
  ...[1, 2, 3, 4].map((i): Preset => ({
    name: t('Температур {0}', i), kind: 'temperature', unit: '°C', sources: [s(`temp${String(i)}`), s(`bleTemp${String(i)}`)],
  })),
  { name: t('Хөдөлгүүрийн эргэлт'), kind: 'custom', unit: t('эрг/мин'), sources: [s('rpm')] },
  { name: t('Хаалга'), kind: 'digital', unit: '', sources: [s('door')] },
];

/** Зөвхөн бодитоор ирсэн параметртэй нь. */
export const suggest = (seen: ReadonlySet<string>, t: T = MN): Preset[] =>
  presets(t).flatMap((p) => {
    const sources = p.sources.filter((x) => seen.has(x.param));
    return sources.length > 0 ? [{ ...p, sources }] : [];
  });
