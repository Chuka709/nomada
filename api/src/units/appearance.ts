// Машины icon ба өнгөний түлхүүр — батлагдсан дизайн системийн каталог (web/src/ui/unit-visuals.ts UNIT_ICONS,
// UNIT_COLORS). Вэбд icon нэмбэл энд нэмнэ; сан зөвхөн хэлбэрийг шалгадаг (migration 20261222000100), өнгө — жагсаалт.

export const UNIT_ICON_KEYS = [
  // Суудлын
  'car',
  'suv',
  'offroad',
  'minivan',
  'bus',
  // Ачааны
  'truck',
  'delivery',
  'semi',
  'loading',
  'trailer',
  'container',
  'cargo',
  // Тусгай техник
  'excavator',
  'bulldozer',
  'tractor',
  'forklift',
  'crane-truck',
  'tower-crane',
  'fire-truck',
  'ambulance',
  'generator',
  // Хоёр дугуйт
  'motorcycle',
  'moped',
  'e-scooter',
  'bicycle',
  // Агаар, ус, төмөр зам
  'plane',
  'helicopter',
  'drone',
  'ship',
  'ferry',
  'boat',
  'sailboat',
  'train',
  'sleigh',
  // Амьд
  'person',
  'pedestrian',
  'horse',
  'reindeer',
  'dog',
  // Бусад
  'phone',
  'pin',
] as const;

export const UNIT_COLOR_KEYS = [
  'white',
  'silver',
  'black',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'navy',
  'purple',
  'pink',
  'brown',
  'beige',
] as const;

export const UNIT_TYPES = ['car', 'truck', 'bus', 'special', 'trailer', 'motorcycle', 'other'] as const;

/** `none`: асаалтын утас холбогдоогүй — API асаалтыг харуулахгүй (түүхий `ign` ClickHouse-д хэвээр). */
export const IGNITION_SENSORS = ['connected', 'none'] as const;
export type IgnitionSensor = (typeof IGNITION_SENSORS)[number];

/** Түлшний төрөл (M05 зарцуулалт, CO₂ тайлан). */
export const FUEL_TYPES = ['gasoline', 'diesel', 'lpg', 'cng', 'electric', 'hybrid', 'other'] as const;
