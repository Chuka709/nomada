# mobile/ — жолоочийн апп (Expo; эхлээд PWA)

## Командууд
```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test
pnpm export:web              # вэб build → ../web/public/m/ (вэб сервер /m/-ээр өгнө)
```
Local-д турших: docs/17, «Жолоочийн апп».

## Бүтэц
- `src/app/` — дэлгэцүүд (expo-router): `start` (нэг удаагийн холбоос, PIN тавих), `login`, `home`.
- `src/capabilities/` — платформоос хамаарах **бүх** зүйл: `index.web.ts` (PWA), `index.ts` (native, store-ийн хувилбарт).
  Дэлгэцэд `Platform.OS`, `window`, `navigator` бичихгүй (ADR-0017).
- `src/app/(driver)/` — нэвтэрсэн жолоочийн дэлгэцүүд; хаалга нь `_layout.tsx` (эрх, танилцуулга, ачаалалт).
- `src/app/install/`, `src/install/` — суурилуулагчийн горим (ADR-0023): тусдаа realm, cookie, API (`/m/install/api/*`). Жолоочийн
  дараалал, чат, мэдэгдэлтэй холбоогүй.
- `src/queue.ts` — сүлжээгүй дараалал; `src/work.tsx` — хадгалсан хуулбар, синк, дэлгэцийн төлөв; `src/progress.ts` — явц.
- `src/chat.tsx` — чатын төлөв (хадгалсан хуулбар, дохио, асуулга, уншсан тэмдэг); `src/chat-list.ts` — цэвэр хэсэг;
  `src/realtime.ts` — Centrifugo-гийн агуулгагүй дохио.
- `src/push.tsx` — мэдэгдэл (зөвшөөрөл, бүртгэл, асаах/унтраах); `src/push-plan.ts` — цэвэр шийдвэр. Харуулах бичвэр нь
  `public/sw.js`-д: сервер зөвхөн төрөл (`kind`) илгээнэ, нэр, хаяг, мессежийг push-ээр **хэзээ ч** дамжуулахгүй.
- `src/api.ts` — `/m/api/*` (вэбийн BFF). Token аппад хэзээ ч ирэхгүй; cookie автоматаар явна.
- `src/ui.tsx`, `theme.ts` — батлагдсан дизайн систем (`web/src/styles/tokens.css`-тэй ижил өнгө).
- `public/` — manifest, service worker, icon (`docs/brand`-ээс). `sw.js`-ийн хувилбар, файлын жагсаалтыг build бөглөнө.

## Дүрэм
- Service worker нь `/m/api`, `/m/auth`, `/m/install/api`, `/m/install/auth`-ыг **хэзээ ч** кэшлэхгүй. Scope `/m/` (`/m` биш: `/map`-тай давхцана).
- CSP-д `unsafe-eval`, inline скрипт байхгүй (`web/next.config.ts`). Build шалгана.
- Нэг удаагийн token зөвхөн хаягийн `#`-ийн ард: лог, query, storage-д бичихгүй. Ашигласны дараа арилгана.
  Ганц үл хамаарах зүйл: бүртгэлтэй суурилуулагч нэвтэрч ирэх хооронд `capabilities.pendingInvite` (sessionStorage, тэр цонхонд,
  уншмагц устгана). Ийм холбоос PIN тавиулахгүй, зөвхөн тэр утсаар нэвтэрсэн хүнд ажиллана.
- PIN-ий дүрэм (`src/pin.ts`), танилцуулгын хувилбар (`src/consent.ts`, `src/install/consent.ts`) нь API-тай ижил: тест шалгана.
- Жолоочийн үйлдэл бүр `act`/`tap`-аар дараалалд орно: API-г дэлгэцээс шууд дуудахгүй. Сервер хүлээж авах хүртэл устгахгүй,
  татгалзсаныг ч үлдээж харуулна. Чатын мессеж мөн адил, хүргэлтийн үйлдлийн **ард** илгээгдэнэ; зөвхөн «уншсан» тэмдэг
  шууд явна (алдагдвал дараагийн шинэчлэлтэд давтагдана). Дарааллын талбарыг зөвхөн нэмнэ: шинэчилсэн апп хуучин дарааллыг уншина.
- Өдөр, цагийг байгууллагын цагийн бүсээр. Hermes-д `mn` locale байхгүй: нэрийг өөрсдөө бичнэ.
- Хүрэх талбай ≥ 48 px. Хамаарлыг яг бэхэлнэ; `minimumReleaseAge`, `allowBuilds`-ийг сулруулахгүй.
  Expo-гийн багцыг `node_modules/expo/bundledNativeModules.json`-ийн хувилбараар нэмнэ.
