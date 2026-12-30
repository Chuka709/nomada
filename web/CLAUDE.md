# web/ — вэб (Next.js App Router + MapLibre)

## Командууд
```bash
pnpm install
cp .env.example .env.local   # tile сервер, API, Keycloak, SESSION_SECRET
pnpm dev                     # http://localhost:3000 — make dev-up, make dev-map, API (:3100) шаардлагатай
pnpm lint && pnpm typecheck && pnpm test
pnpm build
```
Local нэвтрэлт: `owner@small.demo.local` / `demo` (docs/17, Keycloak-ийн мөр).

## Бүтэц
- `src/app/` — хуудсууд. Server Component анхдагч; `'use client'` зөвхөн хэрэгтэй навчинд (docs/14).
- `src/app/auth/{login,callback,logout}` — Keycloak (authorization code + PKCE) сервер талд.
- `src/app/api/v1/[...path]` — API proxy: session-ийн access token-ийг Bearer болгож `API_URL/v1/*` руу.
- `src/app/m/{auth,api}` — жолоочийн аппын BFF (ADR-0022): тусдаа realm, cookie `nomada_driver_session` (`Path=/m`),
  зөвхөн `/v1/my/*`, `/v1/driver-activation*`. Аппын build нь `public/m/` (`mobile/`, git-д орохгүй).
- `src/server/` — зөвхөн серверийн код (`import 'server-only'`): env, шифрлэсэн cookie, OIDC, proxy.
- `src/units/` — машины давхарга: `load-states` (`/api/v1/states` cursor-оор), `units-store` (zustand vanilla,
  React-аас гадуур), `units-layer` (circle layer, кадр тутамд нэг `setData`), `UnitsMap` (client).
- `src/realtime/` — Centrifugo: токен (`/api/v1/realtime/token`, 403 бол бүлгийн эрх — шинэчлэлгүй),
  `PositionBuffer` (машин бүрийн хамгийн шинэ цэг, 1 сек тутам store руу), `connect` (сан lazy, `getToken`-оор шинэчилнэ).
- `src/map/` — суурь газрын зураг: `MongoliaMap` (client), `load-style` (timeout + хэлбэрийн шалгалт),
  `prepare-style` (харьцангуй замыг tile серверийн хаяг болгоно), `map3d` (3D товч).
- `scripts/copy-maplibre-worker.mjs` — MapLibre 6-ийн worker-ийг `public/maplibre/<хувилбар>/` руу (dev/build-ийн
  өмнө автоматаар; git-д орохгүй). Turbopack нь `import.meta.url`-ийн хөрш файлыг bundle-д оруулдаггүй.

## Нэвтрэлт (BFF)
- Keycloak-ийн token браузерт **хэзээ ч** очихгүй (docs/05): access/refresh token нь `nomada_session` HttpOnly,
  SameSite=Lax cookie-д JWE-ээр шифрлэгдсэн. Браузер API руу шууд биш, `/api/v1/*`-аар хандана.
- Client компонент `fetch('/api/v1/...')` — cookie автоматаар явна; 401 бол `/auth/login?to=<одоогийн зам>`.
- Шинэ хуудсыг хамгаалах: Server Component-д `readSession(...)` → байхгүй бол `redirect('/auth/login?to=…')`.
- POST/төлөв өөрчлөх route нь `isSameOrigin`-оор шалгана (CSRF). Гаргах (`/auth/logout`) зөвхөн POST.
- Refresh нь proxy дотор, нэг процесс дотор давхардуулахгүй. Олон instance-д ажиллуулахаас өмнө Valkey-ийн
  түгжээ эсвэл sticky session хэрэгтэй (Keycloak-ийн refresh token rotation).

## Хэл (ADR-0031)
- Дэлгэцэд гарах бичвэр бүр `t('Монгол бичвэр {0}', утга)`; орчуулгыг `src/i18n/en.json`, `ru.json`-д хамт нэмнэ. Өгүүлбэрийг хэсэглэж
  нийлүүлэхгүй: үгийн дараалал хэлэнд өөр. Тоотой бол `{one, few, many, other}`. Ижил бичвэр өөр утгатай бол `t('Загвар#тохиргоо')`.
- Файлд `t` нэртэй хувьсагч байвал `t as tr`. Файлаас уншдаг үг мэт орчуулахгүй бичвэрийн өмнө `// i18n-raw`.
- Өгүүлбэр дунд элемент (`<b>`, `<code>`) орвол `rich(t('… {0} …'), <b>…</b>)` (`src/i18n/rich.tsx`).
- Тоо, эрэмбэ: `localeTag()`. Гарчиг: `export const generateMetadata = pageTitle(t('…'))`.
- `t` сервер дээр үргэлж монгол: бичвэртэй компонент `'use client'`, Server Component дотор `<Text k={t('…')} />`.
- Шинэ хавтас орчуулж дуусмагц `test/i18n.test.ts`-ийн `DONE`-д нэмнэ.

## API баримт (`/developers`)
- `src/api-docs/openapi.json`-ийг гараар засахгүй: гэрээг засаад `pnpm api-docs`. Түлхүүрт шинэ endpoint нээвэл гэрээнд `x-api-key-scope`,
  `examples.json`-д жишээ, `texts.{en,ru}.json`-д орчуулга нэмнэ (тест барина). Орчуулга нь `i18n/*.json`-д орохгүй: хөтчид ачаалагдахгүй.
- Түлхүүр, webhook-ийн зан төлөв (хязгаар, хугацаа, гарын үсэг) өөрчлөгдвөл `Guide.tsx`, `WebhookGuide.tsx`-ийг хамт засна.

## Дүрэм
- Газрын зургийн төлөв (машин, байршил) React state-д **биш**: store → `GeoJSONSource.setData`, 1 сек /
  `requestAnimationFrame` тутам нэг удаа багцалж (docs/15). Машиныг HTML marker-аар биш, circle/symbol layer-аар.
- maplibre-gl, pmtiles-ийг зөвхөн `useEffect` дотор `import()`-оор — эхний JS ≤ 250 KB gzip (docs/15).
- Гадагш дуудлага бүр timeout-той (`AbortSignal.timeout`), `res.ok` болон хариуны хэлбэрийг шалгана (zod).
- `NEXT_PUBLIC_*` нь JS-д шингэнэ — нууц хэзээ ч бүү тавь. `process.env.NEXT_PUBLIC_X` (цэгтэй) хэлбэрээр л уншина.
- CSP (`src/server/csp.ts`, `src/proxy.ts`): inline `<script>`, `<style>`, `eval` ажиллахгүй (`style={…}` болно). Гадны хаяг руу холбогдвол
  `proxy.ts`-д нэмнэ. `next dev` сул тул production build-ээр (`pnpm build && pnpm start`) шалгана.
- Хамаарлын хувилбарыг яг бэхэлнэ; `pnpm-workspace.yaml`-ийн `minimumReleaseAge`, `allowBuilds`-ийг сулруулахгүй.
- eslint 9 (10 биш): `eslint-config-next`-ийн plugin-ууд (react, jsx-a11y, import) 10-ыг хараахан дэмжээгүй.
