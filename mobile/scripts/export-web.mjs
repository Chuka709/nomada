// Вэб build → `web/public/m/` (Next.js `/m/`-ээр өгнө). `pnpm export:web`
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const fonts = join(root, '../web/public/fonts');
const target = join(root, '../web/public/m');

// Баркод уншигч (`src/capabilities/Scanner.web.tsx`). Нэрэнд нь хувилбар: хөтөч, прокси хуучныг барихгүй.
const zxing = join(root, 'node_modules/zxing-wasm');
const wasm = `zxing_reader-${JSON.parse(readFileSync(join(zxing, 'package.json'), 'utf8')).version}.wasm`;

rmSync(dist, { recursive: true, force: true });
execFileSync('npx', ['expo', 'export', '--platform', 'web', '--output-dir', 'dist'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1', EXPO_PUBLIC_ZXING_WASM: wasm },
});
mkdirSync(join(dist, 'fonts'), { recursive: true });
for (const f of readdirSync(fonts)) {
  if (/^ibm-plex-sans-.*-(400|600)-.*\.woff2$|^OFL\.txt$/.test(f)) cpSync(join(fonts, f), join(dist, 'fonts', f));
}

mkdirSync(join(dist, 'assets'), { recursive: true });
cpSync(join(zxing, 'dist/reader/zxing_reader.wasm'), join(dist, 'assets', wasm));
cpSync(join(zxing, 'LICENSE'), join(dist, 'assets', 'zxing-wasm-LICENSE.txt'));

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
const files = walk(dist)
  // Уншигчийн wasm (~1 MB) урьдчилж татагдахгүй: зөвхөн уншуулах дэлгэц нээхэд, жолоочид хэзээ ч.
  .filter((f) => !/\/(sw\.js|metadata\.json|OFL\.txt|zxing-wasm-LICENSE\.txt)$|\.(map|wasm)$/.test(f))
  .sort();
const hash = createHash('sha256');
for (const f of files) hash.update(relative(dist, f)).update(readFileSync(f));
const sw = join(dist, 'sw.js');
const source = readFileSync(sw, 'utf8');
const built = source
  .replace("'__VERSION__'", JSON.stringify(hash.digest('hex').slice(0, 16)))
  .replace('self.__FILES__', JSON.stringify(files.map((f) => `/m/${relative(dist, f)}`)));
if (built.includes('__VERSION__') || built.includes('__FILES__;')) throw new Error('sw.js бөглөгдсөнгүй');
writeFileSync(sw, built);

// CSP-д inline скрипт хориотой (web/next.config.ts).
if (/<script(?![^>]*\bsrc=)[^>]*>/.test(readFileSync(join(dist, 'index.html'), 'utf8')))
  throw new Error('index.html-д inline скрипт байна');
rmSync(target, { recursive: true, force: true });
cpSync(dist, target, { recursive: true });
console.log(`✓ web/public/m: ${files.length} файл`);
