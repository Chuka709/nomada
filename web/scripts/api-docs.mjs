// Хөгжүүлэгчийн баримтын (`/developers`) өгөгдөл: гэрээнээс (schemas/openapi) зөвхөн API түлхүүрээр дуудаж болох
// (`x-api-key-scope`) үйлдлийг салгаж `src/api-docs/openapi.json` бичнэ. Гэрээг өөрчилсөн бол `pnpm api-docs`;
// файл хоцорсныг `test/api-docs.test.ts` барина.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '../../schemas/openapi/v1/openapi.yaml');
const OUT = join(here, '../src/api-docs/openapi.json');
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
/** Түлхүүртэй программистад хамаагүй өгүүлбэр: хүний эрх, дотоод баримт, аль сангаас уншсан. */
const INTERNAL = /positions\.view|orders\.manage|docs\/|ADR|Valkey|ClickHouse|listStates|drivers:read|\(P2\)|Хоёулаа боломжгүй|API түлхүүрт `[a-z]+:[a-z]+`/;

const clean = (text) =>
  text
    .trim()
    .split(/\n\s*\n/)
    .map((p) =>
      p
        .replace(/\s*\n\s*/g, ' ')
        .split(/(?<=[.;])\s+(?=[\p{Lu}`])/u)
        .filter((s) => !INTERNAL.test(s))
        .join(' '),
    )
    .filter((p) => p !== '')
    .join('\n\n');

export function buildApiDocs() {
  const files = new Map();
  const read = (path) => {
    if (!files.has(path)) files.set(path, load(readFileSync(path, 'utf8')));
    return files.get(path);
  };
  const components = {};
  const origin = new Map();
  /** Гадаад файлын `$ref`-ийг нэг файл дотор `#/components/…` болгоно. */
  const inline = (node, file) => {
    if (Array.isArray(node)) return node.map((n) => inline(n, file));
    if (node === null || typeof node !== 'object') return node;
    if (typeof node.$ref === 'string') {
      const [rel, pointer] = node.$ref.split('#');
      const target = rel === '' ? file : resolve(dirname(file), rel);
      const [, , kind, name] = pointer.split('/');
      const id = `${kind}/${name}`;
      const known = origin.get(id);
      if (known !== undefined && known !== target) throw new Error(`${id}: хоёр файлд ижил нэртэй`);
      if (known === undefined) {
        origin.set(id, target);
        const found = read(target).components[kind]?.[name];
        if (found === undefined) throw new Error(`${node.$ref}: олдсонгүй`);
        (components[kind] ??= {})[name] = inline(found, target);
      }
      return { $ref: `#/components/${id}` };
    }
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === 'description' && typeof v === 'string') {
        const text = clean(v);
        if (text !== '') out[k] = text;
      } else out[k] = inline(v, file);
    }
    return out;
  };

  const root = read(ROOT);
  const paths = {};
  for (const [path, item] of Object.entries(root.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (op?.['x-api-key-scope'] === undefined) continue;
      const { 'x-api-key-description': own, ...rest } = op;
      const parameters = [...(item.parameters ?? []), ...(op.parameters ?? [])];
      (paths[path] ??= {})[method] = inline(
        {
          ...rest,
          ...(own !== undefined && { description: own }),
          ...(parameters.length > 0 && { parameters }),
          security: [{ ApiKey: [] }],
        },
        ROOT,
      );
    }
  }
  const used = new Set(Object.values(paths).flatMap((p) => Object.values(p).flatMap((op) => op.tags)));
  const sorted = Object.fromEntries(
    Object.entries(components).map(([kind, all]) => [
      kind,
      Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1))),
    ]),
  );
  return {
    openapi: root.openapi,
    info: { title: 'Nomada API', version: root.info.version },
    tags: root.tags.filter((t) => used.has(t.name)),
    paths,
    components: { ...sorted, securitySchemes: { ApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' } } },
  };
}
export const apiDocsText = () => `${JSON.stringify(buildApiDocs(), null, 1)}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(OUT, apiDocsText());
  console.log(OUT);
}
