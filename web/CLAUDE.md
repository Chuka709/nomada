# web/ — вэб (Next.js App Router + MapLibre)

## Командууд
```bash
pnpm install
cp .env.example .env.local   # NEXT_PUBLIC_MAP_BASE
pnpm dev                     # http://localhost:3000 (make dev-map — tile сервер :8082 шаардлагатай)
pnpm lint && pnpm typecheck && pnpm test
pnpm build
```

## Бүтэц
- `src/app/` — хуудсууд. Server Component анхдагч; `'use client'` зөвхөн хэрэгтэй навчинд (docs/14).
- `src/map/` — суурь газрын зураг: `MongoliaMap` (client), `load-style` (timeout + хэлбэрийн шалгалт),
  `prepare-style` (харьцангуй замыг tile серверийн хаяг болгоно), `map3d` (3D товч).
- `scripts/copy-maplibre-worker.mjs` — MapLibre 6-ийн worker-ийг `public/maplibre/<хувилбар>/` руу (dev/build-ийн
  өмнө автоматаар; git-д орохгүй). Turbopack нь `import.meta.url`-ийн хөрш файлыг bundle-д оруулдаггүй.

## Дүрэм
- Газрын зургийн төлөв (машин, байршил) React state-д **биш**: store → `GeoJSONSource.setData`, 1 сек /
  `requestAnimationFrame` тутам нэг удаа багцалж (docs/15). Машиныг HTML marker-аар биш, circle/symbol layer-аар.
- maplibre-gl, pmtiles-ийг зөвхөн `useEffect` дотор `import()`-оор — эхний JS ≤ 250 KB gzip (docs/15).
- Гадагш дуудлага бүр timeout-той (`AbortSignal.timeout`), `res.ok` болон хариуны хэлбэрийг шалгана.
- `NEXT_PUBLIC_*` нь JS-д шингэнэ — нууц хэзээ ч бүү тавь. Токеныг localStorage-д хадгалахгүй.
- Хамаарлын хувилбарыг яг бэхэлнэ; `pnpm-workspace.yaml`-ийн `minimumReleaseAge`, `allowBuilds`-ийг сулруулахгүй.
- eslint 9 (10 биш): `eslint-config-next`-ийн plugin-ууд (react, jsx-a11y, import) 10-ыг хараахан дэмжээгүй.
