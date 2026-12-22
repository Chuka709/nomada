// Геозон зурах/засах төлөв: цэг нэмэх, чирэх, дунд цэг оруулах, устгах, буцаах. Цэвэр reducer — газрын зураггүй.
import { type Kind, MAX_RADIUS, MAX_VERTICES, MAX_WIDTH } from './geofence-api';
import { DEFAULT_RADIUS, DEFAULT_WIDTH, distance, type LngLat, type Shape } from './geometry';

interface Snapshot {
  shape: Shape;
  /** Зурж байна: дарах бүрт цэг нэмэгдэнэ. */
  drawing: boolean;
}
export interface EditorState extends Snapshot {
  selected: number | null;
  past: Snapshot[];
  /** Дараалсан ижил өөрчлөлт (радиус бичих гэх мэт) буцаалтад нэг алхам болно. */
  tag: string | null;
}

export type EditorAction =
  | { type: 'add'; at: LngLat }
  | { type: 'finish' }
  | { type: 'grab' }
  | { type: 'move'; index: number; at: LngLat }
  | { type: 'insert'; index: number; at: LngLat }
  | { type: 'select'; index: number | null }
  | { type: 'remove'; index: number }
  | { type: 'resize'; at: LngLat }
  | { type: 'radius'; value: number }
  | { type: 'width'; value: number }
  | { type: 'kind'; kind: Kind }
  | { type: 'undo' };

const HISTORY = 100;
export const minPoints = (kind: Kind): number => ({ polygon: 3, circle: 1, corridor: 2 })[kind];

export function startEditor(shape: Shape | null): EditorState {
  return {
    shape: shape ?? { kind: 'polygon', points: [], radius: DEFAULT_RADIUS, width: DEFAULT_WIDTH },
    drawing: shape === null || shape.points.length === 0,
    selected: null,
    past: [],
    tag: null,
  };
}

const push = (s: EditorState, tag: string | null = null): EditorState =>
  tag !== null && s.tag === tag
    ? s
    : { ...s, past: [...s.past.slice(1 - HISTORY), { shape: s.shape, drawing: s.drawing }], tag };
const withShape = (s: EditorState, shape: Partial<Shape>): EditorState => ({ ...s, shape: { ...s.shape, ...shape } });
const clamp = (v: number, max: number): number => Math.min(max, Math.max(1, Math.round(v)));

export function editorReducer(s: EditorState, a: EditorAction): EditorState {
  const { points, kind } = s.shape;
  switch (a.type) {
    case 'add': {
      if (!s.drawing || points.length >= MAX_VERTICES - 1) return s;
      const next = withShape(push(s), { points: [...points, a.at] });
      return { ...next, selected: null, drawing: kind !== 'circle' };
    }
    case 'finish':
      return s.drawing && points.length >= minPoints(kind) ? { ...s, drawing: false, tag: null } : s;
    case 'grab':
      return push(s);
    case 'move':
      return withShape(s, { points: points.map((p, i) => (i === a.index ? a.at : p)) });
    case 'insert': {
      if (points.length >= MAX_VERTICES - 1) return s;
      const next = withShape(push(s), { points: [...points.slice(0, a.index), a.at, ...points.slice(a.index)] });
      return { ...next, selected: a.index };
    }
    case 'select':
      return { ...s, selected: a.index };
    case 'remove': {
      // Хэлбэр эвдрэхгүй: доод тооноос цөөрүүлэхгүй (зурж байхад чөлөөтэй).
      if (!points[a.index] || kind === 'circle' || (!s.drawing && points.length <= minPoints(kind))) return s;
      return { ...withShape(push(s), { points: points.filter((_, i) => i !== a.index) }), selected: null };
    }
    case 'resize': {
      const c = points[0];
      return c ? withShape(s, { radius: clamp(distance(c, a.at), MAX_RADIUS) }) : s;
    }
    case 'radius':
      return withShape(push(s, 'radius'), { radius: clamp(a.value, MAX_RADIUS) });
    case 'width':
      return withShape(push(s, 'width'), { width: clamp(a.value, MAX_WIDTH) });
    case 'kind':
      return a.kind === kind
        ? s
        : { ...withShape(push(s), { kind: a.kind, points: [] }), drawing: true, selected: null };
    case 'undo': {
      const last = s.past.at(-1);
      return last ? { ...last, past: s.past.slice(0, -1), selected: null, tag: null } : s;
    }
  }
}
