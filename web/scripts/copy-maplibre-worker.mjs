// MapLibre 6-ийн worker нь өөрийн JS-ийн хажуугаас (`import.meta.url`) `maplibre-gl-worker.mjs` ба
// `maplibre-gl-shared.mjs`-ийг ачаалдаг; Turbopack эдгээрийг bundle-д оруулдаггүй. Тиймээс суулгасан
// хувилбараас public/maplibre/<хувилбар>/ руу хуулж, MongoliaMap `setWorkerUrl`-ээр заана. Хувилбарын хавтас:
// шинэчлэлд хуучин кэш (immutable) хэзээ ч хольцолдохгүй. Git-д орохгүй (.gitignore).
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pkgPath = require.resolve('maplibre-gl/package.json');
const { version } = JSON.parse(readFileSync(pkgPath, 'utf8'));
const dist = join(dirname(pkgPath), 'dist');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'maplibre');

rmSync(root, { recursive: true, force: true });
const out = join(root, version);
mkdirSync(out, { recursive: true });
for (const f of ['maplibre-gl-worker.mjs', 'maplibre-gl-shared.mjs']) copyFileSync(join(dist, f), join(out, f));
console.log(`maplibre-gl ${version}: worker → public/maplibre/${version}/`);
