// Хуудас бүрийн эхний ачааллын JS (gzip) docs/15-ын төсөвт багтаж байгаа эсэх. `next build`-ийн дараа, build хийсэн
// хавтаснаас ажиллуулна (web, admin-web): `pnpm size`.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const LIMIT_KB = 250;

const stats = JSON.parse(readFileSync('.next/diagnostics/route-bundle-stats.json', 'utf8'));
const sizes = new Map();
const gzip = (file) => {
  if (!sizes.has(file)) sizes.set(file, gzipSync(readFileSync(file)).length / 1024);
  return sizes.get(file);
};
const routes = stats
  .map(({ route, firstLoadChunkPaths }) => ({ route, kb: firstLoadChunkPaths.reduce((sum, f) => sum + gzip(f), 0) }))
  .sort((a, b) => b.kb - a.kb);
// Next-ийн тайлангийн хэлбэр өөрчлөгдвөл чимээгүй «давлаа» гэхгүй.
if (routes.length === 0 || !(routes.at(-1).kb > 0)) throw new Error('route-bundle-stats.json: хэмжээ уншигдсангүй');

for (const { route, kb } of routes.slice(0, 5)) console.log(`${kb.toFixed(1).padStart(7)} KB  ${route}`);
const over = routes.filter((r) => r.kb > LIMIT_KB);
if (over.length > 0) {
  console.error(`Эхний JS ${LIMIT_KB} KB-аас их: ${over.map((r) => `${r.route} (${r.kb.toFixed(1)})`).join(', ')}`);
  console.error('Товч дарахад нээгддэг хэсгийг `next/dynamic`-аар, том санг `import()`-оор хойшлуул (docs/15).');
  process.exit(1);
}
console.log(`${routes.length} хуудас, бүгд ≤ ${LIMIT_KB} KB`);
