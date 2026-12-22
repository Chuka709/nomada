// Геозоны GeoJSON-ы хэлбэрийн шалгалт (OpenAPI GeofenceGeometry). Өөрөө огтлолцсон эсэхийг PostGIS шалгана.
import { z } from 'zod';

/** Нэг геозоны цэгийн дээд тоо: жагсаалтын хариу, газрын зургийн ачаалал, BFF-ийн хүсэлтийн хэмжээг хязгаарлана. */
export const MAX_VERTICES = 1000;

const Position = z.tuple([
  z.number().min(-180, { error: 'уртраг -180…180' }).max(180, { error: 'уртраг -180…180' }),
  z.number().min(-90, { error: 'өргөрөг -90…90' }).max(90, { error: 'өргөрөг -90…90' }),
]);
const Ring = z
  .array(Position)
  .min(4, { error: 'олон өнцөгт дор хаяж 3 өөр цэгтэй байна' })
  .refine((r) => r[0]?.[0] === r.at(-1)?.[0] && r[0]?.[1] === r.at(-1)?.[1], {
    error: 'олон өнцөгтийн эхний ба сүүлийн цэг ижил байх ёстой',
  });
const PolygonCoords = z.array(Ring).min(1, { error: 'олон өнцөгт хоосон' });

export const Geometry = z
  .discriminatedUnion(
    'type',
    [
      z.strictObject({ type: z.literal('Polygon'), coordinates: PolygonCoords }),
      z.strictObject({
        type: z.literal('MultiPolygon'),
        coordinates: z.array(PolygonCoords).min(1, { error: 'олон өнцөгт хоосон' }),
      }),
      z.strictObject({ type: z.literal('Point'), coordinates: Position }),
      z.strictObject({
        type: z.literal('LineString'),
        coordinates: z.array(Position).min(2, { error: 'замд дор хаяж 2 цэг' }),
      }),
    ],
    { error: 'geometry: Polygon, MultiPolygon, Point эсвэл LineString байна' },
  )
  .refine((g) => vertexCount(g) <= MAX_VERTICES, { error: `geometry: ${String(MAX_VERTICES)}-аас олон цэг` });
export type Geometry =
  | { type: 'Polygon'; coordinates: [number, number][][] }
  | { type: 'MultiPolygon'; coordinates: [number, number][][][] }
  | { type: 'Point'; coordinates: [number, number] }
  | { type: 'LineString'; coordinates: [number, number][] };

export type Kind = 'polygon' | 'circle' | 'corridor';

function vertexCount(g: Geometry): number {
  switch (g.type) {
    case 'Point':
      return 1;
    case 'LineString':
      return g.coordinates.length;
    case 'Polygon':
      return g.coordinates.reduce((n, r) => n + r.length, 0);
    case 'MultiPolygon':
      return g.coordinates.reduce((n, p) => n + p.reduce((m, r) => m + r.length, 0), 0);
  }
}

const TYPES: Record<Kind, readonly Geometry['type'][]> = {
  polygon: ['Polygon', 'MultiPolygon'],
  circle: ['Point'],
  corridor: ['LineString'],
};

/** Хэлбэр, геометр, хэмжээний нийцэл (сангийн `geofences_kind_geometry`-тэй ижил). Алдааны мессеж эсвэл `null`. */
export function kindError(
  kind: Kind,
  type: Geometry['type'],
  radius: number | null,
  width: number | null,
): string | null {
  if (!TYPES[kind].includes(type)) return `geometry: ${kind} хэлбэрт ${TYPES[kind].join('/')} байх ёстой`;
  if (kind === 'circle' && radius === null) return 'radius_m: тойрогт заавал';
  if (kind !== 'circle' && radius !== null) return 'radius_m: зөвхөн тойрогт';
  if (kind === 'corridor' && width === null) return 'width_m: замд заавал';
  if (kind !== 'corridor' && width !== null) return 'width_m: зөвхөн замд';
  return null;
}
