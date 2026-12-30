// `openapi.json`-ийг (scripts/api-docs.mjs) хуудсанд зурахад бэлэн хэлбэрт оруулна. Зөвхөн серверт.
import 'server-only';
import doc from './openapi.json';

interface Schema {
  $ref?: string;
  type?: string | string[];
  format?: string;
  enum?: (string | null)[];
  const?: string;
  description?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  maxItems?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  additionalProperties?: boolean | Schema;
  required?: string[];
  allOf?: Schema[];
  oneOf?: Schema[];
}
interface Param {
  $ref?: string;
  name: string;
  in: string;
  required?: boolean;
  description?: string;
  schema: Schema;
}
interface Media {
  description?: string;
  schema?: Schema;
}
interface Response {
  $ref?: string;
  description: string;
  content?: Record<string, Media>;
}
interface RawOperation {
  operationId: string;
  summary: string;
  description?: string;
  tags: string[];
  'x-api-key-scope': string;
  parameters?: Param[];
  requestBody?: { content: Record<string, Media> };
  responses: Record<string, Response>;
}

export interface Field {
  name: string;
  /** `string`, `date-time`, `array<object>`; `null` ирж болох нь тусдаа. */
  type: string;
  nullable: boolean;
  required: boolean;
  text: string | null;
  values: string[];
  initial: string | null;
  range: string | null;
  /** `range` нь тэмдэгтийн тоо. */
  chars: boolean;
  children: Field[];
}
export interface Operation {
  id: string;
  slug: string;
  method: string;
  path: string;
  scope: string;
  tag: string;
  title: string;
  text: string | null;
  params: (Field & { in: string })[];
  body: Field[];
  responses: { status: string; text: string }[];
  result: Field[];
  /** JSON биш хариу: зураг, GeoJSON. */
  media: { type: string; text: string | null }[];
}

const paths = doc.paths as unknown as Record<string, Record<string, RawOperation>>;

function deref<T extends object>(node: T): T {
  const ref = (node as { $ref?: string }).$ref;
  if (ref === undefined) return node;
  const found = ref
    .slice(2)
    .split('/')
    .reduce<unknown>((at, key) => (at as Record<string, unknown>)[key], doc);
  if (found === undefined) throw new Error(ref);
  return deref(found as T);
}

/** `allOf`-ийг нэгтгэж, `oneOf: [X, null]`-ийг `X | null` болгоно. */
function flat(raw: Schema): Schema & { nullable: boolean } {
  const s = deref(raw);
  const text = raw.description ?? s.description;
  if (s.oneOf) {
    const real = s.oneOf.filter((o) => o.type !== 'null');
    const nullable = real.length < s.oneOf.length;
    const only = real.length === 1 ? real[0] : undefined;
    if (only) return { ...flat(only), ...(text !== undefined && { description: text }), nullable };
    return { type: 'object', ...(text !== undefined && { description: text }), nullable };
  }
  if (s.allOf) {
    const parts = s.allOf.map(flat);
    const out = Object.assign({}, ...parts, s) as Schema;
    delete out.allOf;
    out.properties = Object.assign({}, ...parts.map((p) => p.properties), s.properties) as Record<string, Schema>;
    out.required = [...parts.flatMap((p) => p.required ?? []), ...(s.required ?? [])];
    if (Object.keys(out.properties).length === 0) delete out.properties;
    return { ...out, ...(text !== undefined && { description: text }), nullable: parts.some((p) => p.nullable) };
  }
  const types = typeof s.type === 'string' ? [s.type] : (s.type ?? []);
  const own = types.find((x) => x !== 'null');
  return {
    ...s,
    ...(text !== undefined && { description: text }),
    ...(own !== undefined && { type: own }),
    nullable: types.includes('null'),
  };
}

function typeName(s: Schema): string {
  if (s.type === 'array') return `array<${s.items ? typeName(flat(s.items)) : 'any'}>`;
  if (s.format !== undefined) return s.format;
  return typeof s.type === 'string' ? s.type : s.const !== undefined || s.enum ? 'string' : 'any';
}
function range(s: Schema): string | null {
  if (s.minimum !== undefined && s.maximum !== undefined) return `${String(s.minimum)}–${String(s.maximum)}`;
  if (s.minimum !== undefined) return `≥ ${String(s.minimum)}`;
  const most = s.maximum ?? s.maxLength ?? s.maxItems;
  return most === undefined ? null : `≤ ${String(most)}`;
}

function fieldOf(name: string, raw: Schema, required: boolean): Field {
  const s = flat(raw);
  const item = s.type === 'array' && s.items ? flat(s.items) : s;
  const values = (item.enum ?? (item.const === undefined ? [] : [item.const])).filter((v) => v !== null);
  return {
    name,
    type: typeName(s),
    nullable: s.nullable,
    required,
    text: s.description ?? (item === s ? null : (item.description ?? null)),
    values,
    initial: s.default === undefined || s.default === null ? null : JSON.stringify(s.default).replaceAll('"', ''),
    range: range(s),
    chars: s.maxLength !== undefined && s.maximum === undefined,
    children: fieldsOf(item),
  };
}
function fieldsOf(raw: Schema): Field[] {
  const s = flat(raw);
  const inner = s.type === 'array' && s.items ? flat(s.items) : s;
  if (typeof inner.additionalProperties === 'object' && !inner.properties) {
    const value = flat(inner.additionalProperties);
    // Түлхүүр нь мэдрэгчийн id г.м.: `{…}` нэртэй нэг мөр.
    return value.properties ? [fieldOf('{id}', value, false)] : [];
  }
  return Object.entries(inner.properties ?? {}).map(([k, v]) => fieldOf(k, v, inner.required?.includes(k) === true));
}

function operation(path: string, method: string, op: RawOperation): Operation {
  const ok = Object.entries(op.responses).find(([status]) => status.startsWith('2'));
  const content = ok ? (deref(ok[1]).content ?? {}) : {};
  const json = content['application/json']?.schema;
  const body = op.requestBody?.content['application/json']?.schema;
  return {
    id: op.operationId,
    slug: op.operationId.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
    method: method.toUpperCase(),
    path,
    scope: op['x-api-key-scope'],
    tag: op.tags[0] ?? '',
    title: op.summary,
    text: op.description ?? null,
    params: (op.parameters ?? []).map((raw) => {
      const p = deref(raw);
      const field = fieldOf(p.name, p.schema, p.required === true);
      return { ...field, text: p.description ?? field.text, in: p.in };
    }),
    body: body ? fieldsOf(body) : [],
    responses: Object.entries(op.responses).map(([status, r]) => ({ status, text: deref(r).description })),
    result: json ? fieldsOf(json) : [],
    media: Object.entries(content)
      .filter(([type]) => type !== 'application/json')
      .map(([type, m]) => ({ type, text: m.description ?? null })),
  };
}

export const OPERATIONS: readonly Operation[] = Object.entries(paths).flatMap(([path, item]) =>
  Object.entries(item).map(([method, op]) => operation(path, method, op)),
);
export const findOperation = (slug: string): Operation | undefined => OPERATIONS.find((o) => o.slug === slug);

/** Цэсийн дараалал: нэгтгэх ажил ихэвчлэн машинаас эхэлж захиалгаар дуусдаг. */
export const GROUPS: readonly { title: string; tags: readonly string[] }[] = [
  { title: 'Машин, бүлэг', tags: ['Units', 'Groups'] },
  { title: 'Сүүлийн төлөв', tags: ['States'] },
  { title: 'Зам, аялал', tags: ['History'] },
  { title: 'Анхааруулга', tags: ['Events'] },
  { title: 'Жолооч', tags: ['Drivers'] },
  { title: 'Геозон', tags: ['Geofences'] },
  { title: 'Захиалга', tags: ['Orders'] },
];
export const inGroup = (tags: readonly string[]): Operation[] => OPERATIONS.filter((o) => tags.includes(o.tag));

/** Татаж авах файл: Postman, SDK үүсгэгчид бодит хаягтай нь. */
export const openApiFile = (api: string) => ({ ...doc, servers: [{ url: `${api}/v1` }] });
