// Танигдсан параметрийн бэлэн тохиргоо (ADR-0025 §4). Санал болгоно, автоматаар үүсгэхгүй.
import type { SensorKind, Source } from './sensor';

export interface Preset {
  name: string;
  kind: SensorKind;
  unit: string;
  /** Нэр нь төхөөрөмж, дамжуулагчаас хамаарна: Traccar-ийн нэр, Wialon-ы нэр, Teltonika-гийн AVL ID. */
  sources: Source[];
}
const s = (param: string, factor = 1): Source => ({ param, factor });

export const PRESETS: readonly Preset[] = [
  { name: 'Тэжээлийн хүчдэл', kind: 'voltage', unit: 'В', sources: [s('power'), s('pwr_ext'), s('io_66', 0.001)] },
  { name: 'Төхөөрөмжийн батарей', kind: 'battery', unit: 'В', sources: [s('battery'), s('pwr_int'), s('io_67', 0.001)] },
  { name: 'Гүйлтийн тоолуур', kind: 'odometer', unit: 'км', sources: [s('odometer', 0.001), s('io_16', 0.001)] },
  { name: 'Мото цагийн тоолуур', kind: 'engine_hours', unit: 'цаг', sources: [s('hours', 1 / 3_600_000)] },
  { name: 'Түлшний түвшин', kind: 'fuel_level', unit: '%', sources: [s('fuelLevel')] },
  { name: 'Түлш', kind: 'fuel_level', unit: 'л', sources: [s('fuel')] },
  // Нэгж нь мэдрэгчээс хамаарна: хүн сонгоно.
  { name: 'Түлшний мэдрэгч', kind: 'fuel_level', unit: '', sources: [s('fuel_level')] },
  ...[1, 2, 3, 4].map((i): Preset => ({
    name: `Температур ${String(i)}`, kind: 'temperature', unit: '°C', sources: [s(`temp${String(i)}`), s(`bleTemp${String(i)}`)],
  })),
  { name: 'Хөдөлгүүрийн эргэлт', kind: 'custom', unit: 'эрг/мин', sources: [s('rpm')] },
  { name: 'Хаалга', kind: 'digital', unit: '', sources: [s('door')] },
];

/** Зөвхөн бодитоор ирсэн параметртэй нь. */
export const suggest = (seen: ReadonlySet<string>): Preset[] =>
  PRESETS.flatMap((p) => {
    const sources = p.sources.filter((x) => seen.has(x.param));
    return sources.length > 0 ? [{ ...p, sources }] : [];
  });
