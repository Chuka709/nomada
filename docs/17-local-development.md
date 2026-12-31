# Local хөгжүүлэлтийн орчин (хөгжүүлэгчийн компьютер)

Зорилго: хөгжүүлэгч болон Claude Code agent нэг командаар production-той **ижил бүтэцтэй** (гэхдээ жижиг) орчин асаагаад, хиймэл өгөгдлөөр бүх модулийг ажиллуулж, тестлэх. Орчнуудын жагсаалт: `docs/11-engineering-practices.md`.

## Зарчим
1. **Сангууд контейнерт, код шууд компьютер дээр.** PostgreSQL, Kafka, ClickHouse зэргийг Docker Compose-оор; gateway (Java), stream (Java), API (NestJS), вэб (Next.js)-ийг WSL/Linux дотор шууд ажиллуулна. Hot reload хурдан, debugger шууд холбогдоно.
2. **Production-той ижил хувилбар, ижил тохиргооны хэв маяг.** PostgreSQL 17 + PostGIS, PgBouncer **transaction mode**, Kafka KRaft, ClickHouse — нэг major хувилбар. Ялгаа нь зөвхөн хэмжээ (1 node, RF=1, санах ойн хязгаар).
3. **Зөвхөн хиймэл өгөгдөл.** Production-ийн dump-ийг local руу хэзээ ч татахгүй (жолоочийн байршил = хувь хүний мэдээлэл).
4. **Профайлаар хэсэгчлэн асаана** — бүгдийг үргэлж асаах шаардлагагүй, санах ой хэмнэнэ.
5. **Нэг тушаал:** `make dev-up` → `make dev-seed` → `make dev-sim`. Шинэ хөгжүүлэгч 30 минутад ажиллаж эхлэх ёстой.
6. Портуудыг зөвхөн `127.0.0.1`-д нээнэ — кафе, оффисын сүлжээнээс local сан руу хандах боломжгүй.

## Файлууд
| Файл | Агуулга |
|---|---|
| `infra/local/compose.yaml` | Бүх сервис, профайл, санах ойн хязгаар |
| `infra/local/clickhouse/` | ClickHouse-ийг ~2 GB-д багтаах тохиргоо, dev профайл |
| `infra/local/centrifugo/`, `infra/local/keycloak/` | Local тохиргоо, realm импорт |
| `infra/local/tiles/` | Газрын зургийн tile сервер (nginx): зөвшөөрөгдсөн замууд, CORS, кэш |
| `Makefile` | `dev-up`, `dev-up-telemetry`, `dev-up-all`, `dev-map`, `dev-down`, `dev-reset`, `dev-seed`, `dev-sim`, `dev-sim-map`, `dev-doctor`, `test-int` |
| `scripts/dev/doctor.sh` | Орчныг шалгах (WSL, кодын байршил, санах ой, порт) |
| `scripts/dev/map.sh` | Газрын зургийн tile серверийг асааж, хэв маягийн бүх эх сурвалжийг шалгах (`--check`) |
| `scripts/dev/seed.sh`, `simulate.sh`, `test-int.sh` | Шат 0-д бичнэ (доорх жагсаалт) |

## Профайл ба санах ой
| Команд | Асах сервис | Ойролцоо RAM | Хэзээ |
|---|---|---|---|
| `make dev-up` | PostgreSQL, PgBouncer, Valkey, Keycloak | ~2.5 GB | API, вэб, админ, тариф, логистик |
| `make dev-up-telemetry` | + Kafka, ClickHouse, Centrifugo | ~6 GB | Gateway, stream, газрын зураг, тайлан |
| `make dev-up-storage` | Суурь + S3 | ~3 GB | Зураг, файл |
| `make dev-up-route` | Valhalla (`MAP_DIR` шаардана) | +0.2 GB | Замыг зам дээр тааруулах |
| `make dev-up-all` | + S3, Kafka UI, Mailpit, Grafana LGTM | ~8–9 GB | Бүрэн шалгалт, ажиглалт |

Санах ойн тоо нь контейнерийн `mem_limit`-ийн нийлбэр (дээд хязгаар). Үүн дээр компьютер дээрх код нэмэгдэнэ: gateway + stream (JVM) ~1 GB, NestJS ~0.5 GB, Next.js dev ~1–2 GB, IDE, хөтөч, Claude Code.

## Компьютерийн шаардлага
| | Хамгийн бага | Санал болгох |
|---|---|---|
| RAM | 16 GB (зөвхөн `dev-up` эсвэл `dev-up-telemetry`) | **32 GB** |
| CPU | 4 цөм | 8+ цөм |
| Диск | 50 GB сул, SSD | 100 GB+ сул, NVMe |
| OS | Windows 11 + WSL2, macOS, Linux | Windows 11 (22H2+) + WSL2 Ubuntu 24.04, эсвэл Linux |

## Windows + WSL2 тохиргоо (гол орчин)
1. WSL2 + Ubuntu 24.04 суулгана; `wsl --update`-ээр шинэчилнэ.
2. **Кодыг WSL-ийн файлын системд clone хийнэ** (`~/projects/gps`), Windows диск (`C:\`, `F:\` → `/mnt/c`, `/mnt/f`) дээр **биш**. Windows дискнээс bind mount хийхэд гүйцэтгэл эрс буурдаг тул Docker өөрөө Linux файлын системд хадгалахыг зөвлөдөг. `make dev-doctor` үүнийг шалгана.
3. Засварлагч: VS Code + «WSL» өргөтгөл (эсвэл JetBrains Gateway). Claude Code-ийг WSL дотор ажиллуулна.
4. `%USERPROFILE%\.wslconfig`:
   ```ini
   [wsl2]
   memory=16GB          # 32 GB компьютерт; 16 GB компьютерт 10GB
   processors=6
   swap=4GB
   networkingMode=mirrored

   [experimental]
   autoMemoryReclaim=gradual
   sparseVhd=true
   hostAddressLoopback=true
   ```
   Өөрчилсний дараа `wsl --shutdown`.
   - `networkingMode=mirrored` (Windows 11 22H2+) нь WSL-ийг Windows-той ижил IP-тэй болгодог тул **утсан дээрх Expo апп** local API, Metro сервер рүү LAN-аар холбогдоно. Ажиллахгүй бол `npx expo start --tunnel`.
5. Docker: **Docker Desktop** (WSL2 backend) эсвэл WSL дотор шууд **Docker Engine** (`apt install docker-ce`). Docker Desktop нь 250-аас цөөн ажилтантай, жилийн орлого 10 сая ам.доллараас бага компанид үнэгүй; давбал төлбөртэй. Docker Engine нь Apache 2.0 тул үргэлж үнэгүй.
6. Хэрэгслүүдийг WSL дотор: JDK 21 (Temurin, SDKMAN), Node.js LTS + pnpm (corepack), `buf`, `clickhouse-client` (сонголтоор).

macOS: Docker Desktop эсвэл OrbStack; кодыг шууд home-д. Linux: Docker Engine, нэмэлт тохиргоогүй.

## Сервисүүд ба портууд
| Сервис | Порт (127.0.0.1) | Тайлбар |
|---|---|---|
| PostgreSQL 17 + PostGIS | 5432 | Migration, админ хэрэгсэл шууд холбогдоно |
| PgBouncer (transaction) | 6432 | **API зөвхөн үүгээр холбогдоно** — production-той адил `SET LOCAL` дүрмийг шалгана. Хэрэглэгч нь `gps_api` (NOINHERIT, superuser биш; `make db-migrate`/`dev-seed` үүсгэнэ) — эзэн `gps` PgBouncer-оор холбогдохгүй |
| Valkey 8 | 6379 | Сүүлийн төлөв, кэш |
| Keycloak 26 | 8180 | Бүртгэл нь PostgreSQL-ийн `keycloak` санд: контейнерийг дахин үүсгэхэд үлдэнэ (хуучин H2-той контейнерийг `make dev-up`-аас өмнө `infra/local/keycloak/h2-to-postgres.sh`-ээр шилжүүлнэ). `gps` realm автоматаар импортлогдоно: seed-ийн 9 demo хэрэглэгч (нууц үг `demo`), token-д `tenant_id` ба `aud: gps-api`. Token: `./scripts/dev/token.sh owner@small.demo.local`. Realm-ийг өөрчилбөл `docker compose … up -d --force-recreate keycloak` (импорт зөвхөн шинэ realm-д) |
| Kafka 4 (KRaft, 1 node) | 9092 | Topic автоматаар үүсэхгүй — `seed.sh` prod-той ижил нэр, partition-оор үүсгэнэ |
| ClickHouse 25.8 | 8123 (HTTP), 9009 (native) | 2 GB хязгаартай; асуулга 1 GB, 30 сек |
| Centrifugo v6 | 8000 | WebSocket |
| Valhalla | 8002 | Зам дээр тааруулах (ADR 0018). Монголын OSM: `$MAP_DIR/data/osm/mongolia-latest.osm.pbf`, эхний асаалтад ~15 с бэлдэнэ. Унтарсан бол зөвхөн «Зам дээр тааруулах» ажиллахгүй |
| S3 (SeaweedFS) | 8333 | Зөвхөн S3 API: цэгийн зураг. `make dev-up-storage`; асаагаагүй бол зураг нэмэх, харах нь 503, бусад нь хэвийн. Bucket-ийг API үүсгэнэ (`S3_CREATE_BUCKET=true`, зөвхөн local). Production сонголт: ADR 0007 |
| Kafka UI | 8081 | Topic, мессеж харах |
| Газрын зургийн tile (nginx) | 8082 | `make dev-map` (`map` профайл) — PMTiles, хэв маяг, фонт |
| Mailpit | 8025 (UI), 1025 (SMTP) | И-мэйлийг гадагш илгээхгүй баривчилна |
| Grafana LGTM | 3001 (Grafana), 4317/4318 (OTLP) | Local trace, лог, метрик |
| Next.js (компьютер дээр) | 3000 | `make dev-web` → http://localhost:3000/map: Keycloak-оор нэвтэрнэ, API руу `/api/v1/*` proxy-гоор (суурь зураг `make dev-map`-аас) |
| Хэрэглэгч урих (M09) | 3000 `/settings/users` | `api/.env`-д `USER_IDP_CLIENT_SECRET` (`.env.example`-д утга бий). Урилга Mailpit-д (http://localhost:8025) очно: `docker compose --profile tools up -d mailpit`. Хуучин local realm-д урилгын client байхгүй бол realm-ийг дахин импортлох шаардлагатай (`infra/keycloak/README.md`) |
| Жолоочийн апп (PWA, ADR-0022) | 3000 `/m/` | `cd mobile && pnpm install && pnpm export:web` — build-ийг `web/public/m/`-д тавина, вэб dev сервер `/m/`-ээр өгнө. Эрх: диспетчер «Жолооч» → «Аппын эрх» → холбоос; жолооч PIN-ээ өөрөө тавина (demo PIN байхгүй). `api/.env`, `web/.env.local`-д `DRIVER_*` мөрүүд хэрэгтэй (`.env.example`). `nomada-drivers` realm нь Keycloak **анх** асахад импортлогдоно: хуучин сан бол `infra/keycloak/README.md`. Сүлжээгүйг турших: Chrome DevTools → Network → Offline (маршрутыг өмнө нь нэг нээсэн байна); зөрчилтэй хүргэлт «Захиалга» → «Шалгах»-д гарна. Чатын дохио: Centrifugo-гийн `chat` namespace (`docker compose … restart centrifugo`), API-д `CENTRIFUGO_API_URL`, `CENTRIFUGO_API_KEY`; аппын CSP-д WebSocket-ийн хаяг `REALTIME_ORIGIN` (local-д анхнаасаа `ws://localhost:8000`). Production-д `REALTIME_ORIGIN=wss://…`-ийг вэбийн **build** дээр өгнө: мартвал чат асуулгаар (20 сек) ажиллана |
| Суурилуулагчийн горим (ADR-0023) | 3000 `/m/install/` | Жолоочийн апптай нэг build. Холбоосыг вэбийн «Тохиргоо → Суурилуулалт»-аас авна. `api/.env`, `web/.env.local`-д `INSTALLER_*` мөрүүд, `nomada-installers` realm хэрэгтэй: `docker compose … up -d --force-recreate keycloak` (local Keycloak-ийн бүх бүртгэл шинээр үүснэ, жолооч нарын PIN ч арилна). Шалгалтад ClickHouse (`CLICKHOUSE_*`), зурагт S3 (`S3_*`, `make dev-up-storage`) хэрэгтэй. Өгөгдөл ирэхийг турших: `make dev-gateway`, `make dev-stream`, дараа нь холбосон IMEI-ээр `simulator replay --imei=… --file=….wln` (бичлэгийн цаг төхөөрөмж холбосноос **хойш** байвал л тооцогдоно). Камер зөвхөн `localhost` эсвэл HTTPS дээр нээгдэнэ: өөр утаснаас `http://192.168…`-ээр орвол гараар бичих хэсэг гарна |
| API (компьютер дээр) | 3100 | `cd api && cp .env.example .env && pnpm dev` — вэбийн 3000, Grafana-гийн 3001-тэй давхцахгүй |
| Админ API (компьютер дээр, ADR-0016) | 3200 | `cd api && set -a && . ./.env && set +a && pnpm dev:admin` — платформын ажилтан, `nomada-staff` realm (demo `support@staff.local`, `admin@staff.local`, нууц үг `demo`; seed `platform.staff`-д нэмнэ). Token: `OIDC_ISSUER=http://localhost:8180/realms/nomada-staff CLIENT_ID=gps-admin-dev-cli ./scripts/dev/token.sh support@staff.local`. Сангийн login `gps_admin_api`-г `make db-migrate` үүсгэнэ. ClickHouse-д `gps_admin` хэрэглэгч (зөвхөн `undecoded_packets`, `infra/local/clickhouse/users.d/gps-admin.xml`; шинэ файл бол `docker compose … up -d clickhouse`). Танигдаагүй төхөөрөмж: `GET /admin/v1/unknown-devices`, оноох: `POST /admin/v1/unknown-devices/{imei}/assign` (`{tenant_id, unit_id, model_id|protocol, reason}`, support/super_admin; аудиттай, gateway секундэд хүлээж авна). DLQ: `GET /admin/v1/undecoded/summary` (шалтгаан/протоколоор тоо), `GET /admin/v1/undecoded/packets?identifier=…` (нэг төхөөрөмжийн түүхий hex; уншилт бүр `platform.audit_log`-д `dlq.read`). Харилцагч: `GET/POST /admin/v1/tenants`, `PATCH /admin/v1/tenants/{id}` (`{name?, unit_limit?, status?, reason}`; үүсгэх — super_admin, лимит/блок — super_admin/finance). `unit_limit`-ийг сан мөрдүүлнэ (units trigger). Анхааруулгын дүрмийн ачааллын хязгаар: `PUT /admin/v1/tenants/{id}/rule-limit` (`{limit|null, reason}`; null — машины тооноос). Харилцагчийн өмнөөс суурилуулалтын ажил (support/super_admin, аудиттай): машины id-г `GET /admin/v1/tenants/{id}/units?q=6929`-өөр олж, `POST /admin/v1/tenants/{id}/installation-jobs` (`{installer_name, installer_phone, unit_ids, new_unit_limit?, expires_on, note?, reason}`); хариуны `invite.token`-оос холбоос `<вэб>/m/install/start#<token>` (нэг л удаа харагдана). Жагсаалт `GET …/installation-jobs?status=open|closed`, сунгах `PATCH …/{job}`, шинэ холбоос `POST …/{job}/invite` (`{reset_pin?, reason}`), цуцлах `POST …/{job}/cancel`. Token авахад код асуухгүй (зөвхөн local-ийн `gps-admin-dev-cli`) |
| Админ вэб (компьютер дээр, ADR-0024 §6) | 3002 | `cd admin-web && cp .env.example .env.local`, дараа нь `make dev-admin-web` → http://localhost:3002: `nomada-staff`-ийн ажилтнаар нэвтэрнэ, админ API асаалттай байна. Анх нэвтрэхэд утасны апп (Google Authenticator г.м.) холбоно (ADR-0038); өмнө нь үүсгэсэн realm-д `infra/local/keycloak/enable-staff-mfa.sh` нэг удаа ажиллуулна. Зөвхөн 127.0.0.1 дээр сонсоно |
| Төлөвийн хуудас (компьютер дээр, ADR-0028) | 3400 | `make dev-status` → http://localhost:3400. Вэб, API, Keycloak-ийг минут тутам шалгана; процессуудын төлөвийг API-ийн `GET /v1/service-status`-аас авна (`api/.env`-д `STATUS_*_URL`). Ажилтны тайлбар: `cd status && pnpm note open "Гарчиг" "Тайлбар"` |
| Хувилбар сонгогч (ADR-0041) | 3000, 3130 | `make dev-release-router` (вэб :3000, API :3130), `make dev-release-watch`. Хуучин хувилбарыг :3010 (вэб), :3110 (API), шинийг :3011, :3120 дээр өөрөө асаана; вэбийн `APP_URL` нь http://localhost:3000. Команд, дараалал: `infra/runbooks/release.md` |
| Анхааруулга хүргэгч (компьютер дээр, ADR-0019) | 9403 (`/healthz`, `/metrics`) | `cd api && set -a && . ./.env && set +a && pnpm dev:notify` — и-мэйл, Telegram, webhook, push (жолооч, анхааруулга). И-мэйлийг Mailpit барина: `docker compose -f infra/local/compose.yaml --profile tools up -d mailpit`. Telegram: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` (хоосон бол суваг унтарна). Webhook-ийг `http://localhost:…` руу зөвхөн `WEBHOOK_ALLOW_LOCAL=true` үед илгээнэ. Сангийн login `gps_notifier`-ийг `make db-migrate` үүсгэнэ. Олон процесс зэрэг ажиллаж болно, `TELEGRAM_POLL=true` зөвхөн нэгд нь. Нэвтрэлтийн түүхийг мөн энэ процесс Keycloak-оос хуулна (`LOGIN_EVENTS_*`, `.env.example`; хуучин local realm-д `infra/local/keycloak/enable-login-events.sh`). Дохио: `notify_oldest_due_seconds` > 60, `notify_paused` = 1, `notify_login_events_last_success_timestamp_seconds` 10 минутаас хуучин |
| Тайлан гаргагч (компьютер дээр, ADR-0020) | 9404 (`/healthz`, `/metrics`) | `make dev-up-storage` (S3), дараа нь `cd api && set -a && . ./.env && set +a && pnpm dev:reports`. Дараалал PostgreSQL-д (`report_runs`), тооцоо ClickHouse-ийн `gps_reports` хэрэглэгчээр, дүн S3-ийн `reports/`-д 30 хоног. `gps_reporter` login-ийг `make db-migrate` үүсгэнэ; ClickHouse хэрэглэгчийн файл шинэ тул контейнерийг нэг удаа дахин үүсгэнэ (`make dev-up-telemetry`). Хуваарийн цагийг мөн энэ процесс шалгана (`REPORTS_SCHEDULE_POLL_MS`), и-мэйлийг `notify` илгээнэ. Төлбөрийн шинэ сарыг мөн эндээс нээнэ (10 минут тутам). Дохио: `reports_oldest_queued_seconds` > 300, `reports_schedule_lag_seconds` > 300, `reports_runs_total{result="failed"}`. Production-д S3-ийн `reports/`-д 45 хоногийн lifecycle дүрэм тавина: процесс унахад эзэнгүй үлдсэн файлыг арилгана |
| Ирэх цаг тооцогч (компьютер дээр, ADR-0021) | 9406 (`/healthz`, `/metrics`) | `make dev-up-route` (Valhalla), дараа нь `cd api && set -a && . ./.env && set +a && pnpm dev:dispatch`. Явж буй маршрут бүрийн ирэх цагийг минут тутам Valkey-ийн сүүлийн байршлаас тооцож, цонхноосоо хоцрох бол нэг удаа мэдэгдэнэ; машины хурдны засварыг өдөрт нэг удаа ClickHouse-ийн түүхээс (`gps_reports`) шинэчилнэ. `gps_dispatcher` login-ийг `make db-migrate` үүсгэнэ. Дохио: `dispatch_oldest_eta_seconds` > 180, `dispatch_etas_total{result="unavailable"}` |
| Байгууллага устгагч (компьютер дээр, M09) | 9407 (`/healthz`, `/metrics`) | `cd api && set -a && . ./.env && set +a && pnpm dev:purge`. Админ вэбээс баталсан байгууллагын өгөгдлийг бүх сангаас **бүрмөсөн** устгана: зөвхөн зориуд үүсгэсэн туршилтын байгууллагаар турш. Дуусахын тулд `relay` ажиллаж байх ёстой. `gps_purger` login-ийг `make db-migrate` үүсгэнэ; ClickHouse-ийн `gps_purge` хэрэглэгч шинэ файлаас орох тул `make dev-up-telemetry` нэг удаа. Дохио: `purge_oldest_unfinished_seconds` > 86400, `purge_resurrected_tenants` > 0 |
| Prometheus, Grafana (`18-slo.md`) | 9490, 3301 | `make dev-monitoring`: SLO, анхааруулгын дүрэм, самбар; компьютер дээр ажиллаж буй процессуудаас уншина |
| Gateway / stream / alerts / routes / API / relay / канар `/metrics` | 9400 / 9401 / 9402 / 9405 / 9408 / 9409 / 9410 | Prometheus формат: `curl -s localhost:9400/metrics \| grep gateway_ack` (docs/15) |
| Gateway (компьютер дээр) | 5027 (Teltonika), 5023 (GT06), 5039 (Wialon IPS), 5013 (H02), 5001 (GPS103/TK103B), 5046 (Ruptela), 5020 (Meitrack), 5124 (Fifotrack) | Симулятор энд холбогдоно |

### Жолоочийн мэдэгдэл (Web Push, ADR-0022 §7)
- `api/.env`: `VAPID_PUBLIC_KEY` (API), `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (notify). Хоосон бол апп мэдэгдэл санал болгохгүй.
  Хуучин `.env`-д `.env.example`-ийн тэр хэсгийг хуулна. `pnpm dev`, `pnpm dev:notify` хоёулаа ажиллаж байх ёстой.
- Шинэ хос (production-д заавал):
  `node -e "const e=require('crypto').createECDH('prime256v1');e.generateKeys();console.log(e.getPublicKey('base64url'),Buffer.from(e.getPrivateKey('hex').padStart(64,'0'),'hex').toString('base64url'))"`.
- Турших: Chrome-д `http://localhost:3000/m/` → «Мэдэгдэл авах» → аппын цонхыг хаагаад `/chat`-аас мессеж бичнэ (5 секунд
  хүлээнэ: аппад уншсан бол илгээхгүй). Мэдэгдэл Google-ийн серверээр дамжина, агуулга нь зөвхөн төрөл. Маршрутынх 30 секунд.
- Хяналт: `notify_pending{channel="driver_push"}`, `notify_messages_total{channel="driver_push",result=…}` (9403 `/metrics`).

### Анхааруулгын push (вэб, M02)
- Дээрх VAPID хосыг ашиглана. Chrome-д Тохиргоо → Миний мэдэгдэл → «Компьютерын мэдэгдэл» асаана → «Туршиж үзэх».
- Хуудас харагдаж байвал мэдэгдэл гарахгүй (апп доторх цонх гарна); таб далд эсвэл хаалттай үед гарна.
- Хяналт: `notify_pending{channel="push"}`, `notify_messages_total{channel="push",result=…}`.

## Өгөгдөл ба симулятор
- `make dev-seed`: Kafka topic → PostgreSQL migration → ClickHouse migration → хиймэл өгөгдөл: 3 tenant (жижиг/дунд/логистик), tenant бүрт 20–200 машин, бүлэг, геозон, жолооч, үүрэг бүрийн хэрэглэгч (`owner@small.demo.local` гэх мэт — Keycloak-ийн мөрийг үз), тариф.
  - Одоогийн байдал (`api/src/seed/`): 3 tenant (20/80/200 машин), бүлэг, төхөөрөмж, геозон, 6 анхны үүрэг, tenant бүрт 3 хэрэглэгч — `owner@<small|medium|logistics>.demo.local` (бүх unit), `dispatcher@…` (бүх unit), `viewer@…` (зөвхөн эхний бүлэг ба дэд бүлэг — ACL шалгахад) — тогтмол ID-тай, дахин ажиллуулахад өөрчлөгдөхгүй. Нэвтрэлт нь Keycloak (`gps` realm; хэрэглэгчийн ID = `users.idp_subject` — `api/test/unit/keycloak-realm.test.ts` нийцлийг шалгана). Tenant-аас бусад мөрийг `withTenant()`-аар (RLS-ийн дор) оруулна. Жолооч, тариф, `--history` нь хүснэгт нь үүстэл «ХИЙГДЭЭГҮЙ» гэж хэвлэгдэнэ.
- Migration: `db/{postgres,clickhouse}/migrations/` (dbmate, цэвэр SQL, файл бүр `-- migrate:up` / `-- migrate:down`). Командууд: `make db-migrate`, `db-status`, `db-rollback DB=pg`, `db-new DB=pg NAME=…`, `db-check` (RLS бүтэц + tenant тусгаарлалтын тест). Дэлгэрэнгүй: `db/README.md`.
- `make dev-sim N=200`: `fixtures/`-ийн жинхэнэ hex пакет + бэлэн трек (Улаанбаатар, хот хоорондын зам)-ээр N төхөөрөмжийг gateway рүү TCP-ээр илгээнэ. Горимууд: хэвийн, сүлжээ тасрах → хар хайрцаг хоослох, хоцорсон мессеж, буруу пакет.
  - Одоогийн байдал (`tools/simulator/`, Java 21 + Netty): Teltonika Codec 8/8E, GT06, Wialon IPS 2.0, H02, GPS103 (TK103B), Ruptela, Meitrack (AAA, CCC), Fifotrack (A01, A03); горим `normal`, `blackbox` (сүлжээ тасрах → хар хайрцаг хоослох), `storm` (бүгд нэг зэрэг дахин холбогдох), `late` (хоцорсон цагийн тэмдэг), `malformed` (CRC эвдэрсэн пакет; gateway хүлээж авбал гарах код 4). JDK 21 хэрэгтэй. Gateway-д хэрэгжсэн протокол (Teltonika, GT06, Wialon, H02, GPS103, Ruptela, Meitrack, Fifotrack) gateway-ийн эсрэг ажиллана — gateway сонсохгүй бол `simulate.sh` алдаа өгнө; бусад протоколд (эсвэл `--sink`-ээр) туршилтын **sink**-ийг (ACK-ийг Kafka-гүйгээр шууд өгнө) асааж түүн рүү илгээнэ. Нэмэлт сонголт: `make dev-sim N=1000 ARGS="--protocol=wialon --duration=2m --interval=5s"`. Эцэст нь JSON тайлан (үүссэн/ACK/хар хайрцагт үлдсэн/хаягдсан, ACK p50/p99/max); алдагдалтай бол гарах код 2. GT06, H02, GPS103, Meitrack AAA (`meitrack`), Fifotrack A01 (`fifotrack`) сервер байршлыг баталгаажуулдаггүй тул тэдний «ACK» нь TCP-д бичигдсэн гэсэн үг (`"server_ack": false`). Жишээ: `make dev-sim N=5000 ARGS="--mode=blackbox --duration=2m --at=20s --outage=45s"`. Ачааллын шат: `make dev-sim-load` (протокол × N → Markdown хүснэгт). Chaos: `make dev-chaos ARGS=kafka` — ажиллаж буй gateway, stream-ийн дор симуляцийн дундуур сервисийг унагааж, ACK авсан бүх бичлэг ClickHouse-д орсныг шалгана (docs/12 «Эвдрэлийн үеийн зан төлөв»). Канар: `make dev-canary` — 30 сек тутам нэг бичлэг илгээж ACK-ийг, дараа нь API-д (`/v1/states`) харагдахыг шалгана (gateway, stream, API :3100, Keycloak асаалттай; метрик `http://127.0.0.1:9410/metrics`). Дэлгэрэнгүй: `tools/simulator/CLAUDE.md`.
- `make dev-gateway REGISTER=200`: gateway (`gateway/`, Java 21 + Netty + Traccar decoder)-г компьютер дээр асаана (Kafka: `make dev-up-telemetry && make dev-seed`). `REGISTER=N` нь симуляторын эхний N IMEI-г `device.registry`-д бүртгэнэ — бүртгэлгүй төхөөрөмжийг gateway татгалзаж `raw.undecoded`-д бичнэ. Өөр терминалд `make dev-sim N=200`. Симулятор → gateway → Kafka-г нэг командаар шалгах: `./scripts/dev/gateway-e2e.sh 1000 --protocol=gt06 --duration=30s` (алдагдал, Kafka-д бичигдсэн тоо ≥ ACK, malformed-д хүлээн авсан 0). Дэлгэрэнгүй: `gateway/CLAUDE.md`.
- `make dev-reprocess ARGS="--protocol teltonika"`: decoder-ийг зассаны дараа `raw.undecoded`-ийн пакетыг дахин задална (ADR-0044). Анхдагч нь зөвхөн тоолно; `--execute` үед нөхнө. Хуучин topic-ийн хадгалах хугацааг `make dev-seed` 30 хоног болгоно.
- `make geo-load MAP_DIR=/mnt/f/Projects/Map`: координатаас хаяг олох өгөгдөл (баг/хорооны хил, гудамж; ADR-0027) — `make db-migrate`-ийн дараа нэг удаа. GDAL-ийн image (~500 МБ) татна. Ачаалаагүй бол дэлгэц, тайланд координат гарна
- `make dev-load`: бүтэн замын ачааллын тест (docs/15). Gateway-г тусдаа 15027 порт дээр, stream-ийг өөрөө асааж зогсооно; `make dev-gateway`, `make dev-stream` зогссон байх ёстой. Жишээ: `ARGS="--steps='20000@10' --mode=storm"`.
- `make dev-tee`: бодит төхөөрөмжийн өгөгдлийг ажиллаж буй Traccar-ийн логоос gateway руу дамжуулна (Teltonika). Traccar-ийг зөвхөн уншина, төхөөрөмжид юу ч буцаахгүй. Өмнө нь машин, IMEI-г бүртгээд `make dev-gateway ARGS="--teltonika-port=15027 --gps103-port=0"` (5027, 5001 портыг Traccar эзэлсэн бол). `ARGS=--once` бол логийн төгсгөлд зогсоно. Төлөв `~/.cache/nomada-tee/`-д: IMEI агуулдаг тул repo-д бүү хий. Gateway «device.registry … уншиж дууссангүй» гэвэл `--registry-timeout=5m` нэм: ачааллын тестийн хуучин бүртгэл хуримтлагдсан байна.
- `scripts/dev/teltonika-split.py`: бодит Teltonika төхөөрөмжийн нэг холболтыг Nomada gateway, Traccar хоёрт зэрэг өгнө (төхөөрөмжийн тохиргоо өөрчлөхгүй). Docker Desktop-ын контейнероос WSL доторх gateway-д `host.docker.internal:15027`-оор хүрнэ; Windows-д харагдуулахын тулд gateway-г `JAVA_OPTS=-Djava.net.preferIPv4Stack=true`-тэй асаана. Лог JSON, IMEI-ийн сүүлийн 4 орон л бичигдэнэ.
- `make dev-sim-map`: бүх урсгалыг вэб дээр харах — seed-ийн tenant-ийн (анхдагч: «Демо Жижиг ХХК») идэвхтэй машинуудыг симуляторын IMEI-д холбож (`gateway register --unit-ids`) хөдөлгөнө: симулятор → gateway → Kafka → stream → Valkey + Centrifugo → `http://localhost:3000/map`. Өмнө нь `make dev-gateway`, `make dev-stream`, API (`cd api && set -a && . ./.env && set +a && pnpm dev` — :3100) ба вэб (`make dev-web`) асаалттай байна. Өөр tenant: `make dev-sim-map ARGS="--tenant=<uuid> --duration=10m"`.
- `make dev-relay`: outbox relay — PostgreSQL `outbox` → Kafka (`unit.groups`, `unit.sensors`, `device.registry`). Бүлгийн гишүүнчлэлийн өөрчлөлт stream-д (бүлгийн бодит цагийн суваг, ADR-0011) хүрэхэд хэрэгтэй. Дэлгэрэнгүй: `stream/CLAUDE.md` «Outbox relay».
- `make dev-alerts`: анхааруулгын дүрэм шалгагч (ADR-0019) — `telemetry.clean` + дүрэм, геозон (outbox) → `alert.events` → PostgreSQL `alerts` ба дэлгэцийн цонх (Centrifugo). `make dev-stream`, `make dev-relay` хамт ажиллаж байх ёстой. Дэлгэрэнгүй: `stream/CLAUDE.md` «Анхааруулга».
- `make dev-routes`: маршрутын цэгт ирсэн, явсныг илрүүлэгч (ADR-0021) — `telemetry.clean` + `route.stops` (outbox) → `route.events` → PostgreSQL `route_stops`. `make dev-stream`, `make dev-relay` хамт. Шинэ topic тул нэг удаа `make dev-seed`. Дэлгэрэнгүй: `stream/CLAUDE.md` «Маршрут».
- `make dev-stream`: stream processor (`stream/`, Java 21 + Kafka Streams) — `telemetry.decoded` → давхардал арилгах, байршлын чанар (үсрэлт, хурд, хүрээ) → `telemetry.clean` → ClickHouse `positions` (багцаар) + Valkey сүүлийн төлөв (`unit_state:{tenant}:<unit>`). ClickHouse migration хэрэгтэй (`make db-migrate` эсвэл `./scripts/dev/db-migrate.sh ch up`). Симулятор → gateway → stream → ClickHouse/Valkey-г нэг командаар: `./scripts/dev/stream-e2e.sh 500 --protocol=h02 --duration=20s` (ажиллагаа бүр шинэ tenant, ClickHouse-ийн мөр = stream-ийн дамжуулсан, Valkey-д бүх unit). Дэлгэрэнгүй: `stream/CLAUDE.md`.
- Хоёр хоногийн өмнөх түүхтэй өгөгдөл (тайлан тестлэхэд) — `seed.sh --history=7d`.
- `make dev-reset` бүх local өгөгдлийг устгаж дахин дүүргэнэ.

## Суурь газрын зураг (tile)
- Өгөгдөл (Монголын OSM vector tile, рельеф, изогипс, аймаг/сумын хил, фонт; ~550 MB) **git-д орохгүй** — тусдаа хавтаст:
  `tiles/*.pmtiles`, `style/mongolia.json`, `style/data/*.geojson`, `glyphs/<фонт>/*.pbf`.
- `MAP_DIR=/mnt/f/Projects/Map make dev-map` — nginx-ийг `127.0.0.1:8082`-д асааж, хэв маягийн бүх эх сурвалжийг
  шалгана (PMTiles Range 206/416, GeoJSON gzip, фонт, CORS, хаалттай замууд). Байнга ашиглах бол `~/.bashrc`-д
  `export MAP_DIR=...`. Вэб: `NEXT_PUBLIC_MAP_BASE=http://localhost:8082/`. Дахин шалгах: `./scripts/dev/map.sh --check`.
- Зөвхөн зөвшөөрөгдсөн жагсаалтыг өгнө, бусад зам 404: газрын зургийн хавтсанд арилжаанд хориотой эх өгөгдөл
  (`data/`-д GADM, Global Map) байж болох тул хавтсыг бүхэлд нь нээхгүй. CORS нь зөвхөн `localhost:3000`.
- `map` профайл `all`-д ороогүй: газрын зургийн өгөгдөлгүй компьютер дээр `make dev-up-all` унахгүй.
- Production: ижил бүтцээр nginx/объект сан + CDN-д байршуулж зөвхөн `*_MAP_BASE`-ийг солино (docs/13).

## Тест ба local орчин
- **Integration тест нь compose-ийг ашиглахгүй** — Testcontainers өөрийн тусгаарлагдсан контейнерийг асаана (CI-д адил ажиллана). Тест удаан болохоос сэргийлж «singleton» хэв маяг: нэг тестийн ажиллагаанд контейнер нэг удаа асаж, бүх тестийн класс хуваалцана.
- Local дээр л контейнерийг дахин ашиглах (`testcontainers.reuse.enable=true` + `withReuse(true)`) — CI-д хэзээ ч.
- Тест бүр өөрийн schema/tenant/topic нэр (санамсаргүй дагавартай) ашиглаж, хоорондоо нөлөөлөхгүй.

## Claude Code ба agent-ууд
- Agent орчныг `make dev-up*`-ээр асаана; `docker compose down -v`-ийг зөвхөн хүн шийднэ (settings.json-д хориглосон).
- MCP (ClickHouse, PostgreSQL) зөвхөн **local эсвэл staging**-д, зөвхөн уншихаар. Production холболтын мэдээлэл local компьютер дээр байхгүй.
- Worktree-д ажиллаж буй хэд хэдэн agent нэг local орчныг хуваалцана; тест нь Testcontainers-оор тусгаарлагдсан тул зөрчилдөхгүй.
- Том лог, контейнерийн гаралтыг `log-analyst` (haiku) уншина — үндсэн session-д биш.

## Бодит төхөөрөмжөөр турших
Local компьютер интернэтээс хандах боломжгүй (тэгэх ч ёсгүй). Бодит Teltonika/GT06 төхөөрөмжийг **staging gateway** руу (хувийн APN эсвэл тусгай туршилтын IP) холбож, staging-ийн Kafka-аас local stream-ийг уншуулахгүй — staging дээр шалгана. Local-д зөвхөн симулятор + `fixtures/`.

## Компьютерээсээ дэд домэйнээр үзэх
Туршилтын нэг машиныг өөрийн утас, өөр компьютерээс харах түр арга (төлөвлөгөө: `docs/phases/phase-1-deploy.md`, 0-р үе). Repo нээлттэй, demo
нууц үг дотор нь байгаа тул `make dev-*`-ийн орчныг **хэзээ ч шууд бүү нээ**. `scripts/home/home.sh` тусдаа Keycloak, шинэ түлхүүртэй вэб ба API асаана;
сан, Kafka нь local-ийнх. Домэйн, түлхүүр `~/.nomada-home`-д хадгалагдана, repo-д орохгүй.

```bash
export MAP_DIR=/mnt/f/…                                   # газрын зургийн хавтас
scripts/home/home.sh setup --unit=<машины id> --email=<и-мэйл> [--domain=nomada.example.mn]
scripts/home/home.sh up          # асаана, интернэтэд нээхгүй. --domain-гүй бол http://localhost:18090
scripts/home/home.sh check       # demo хэрэглэгч, админ консол, эрх, түлхүүрийн шалгалт
scripts/home/home.sh open        # шалгаад нээнэ. close — хаана, down — бүгдийг унтраана
scripts/home/home.sh link --new  # нууц холбоосыг солино: хуучин холбоос, танигдсан бүх хөтөч хүчингүй болно
```

Хэрэглэгч зөвхөн `--unit`-ийн машиныг харна (Паркийн менежер, «Гаднаас үзэх» бүлэг). Түр нууц үг `~/.nomada-home/first-login.txt`-д; эхний нэвтрэлтэд
шинэ нууц үг тавина; хоёр шатлалтыг дараа нь өөрөө асааж болно (ADR-0048). `up`, `down` нь local Centrifugo-г нэг удаа дахин асаана (секундүүд).
Нээлттэй үед `make dev-up*` **бүү ажиллуул**: Centrifugo-г repo-д бичигдсэн түлхүүртэй нь буцаана (`status` анхааруулна).

**Нууц холбоос:** вэб зөвхөн танигдсан хөтчид нээгдэнэ, бусдад бүх зам 404. `~/.nomada-home/link.txt`-ийн холбоосыг хөтөч бүр дээр нэг удаа нээнэ
(180 хоног хүчинтэй). Түүнийг бусдад дамжуулахгүй; алдагдвал `link --new`. Энэ нь нэмэлт хаалт: ард нь нууц үг, утасны код хэвээр.

Cloudflare талд (Networking → Tunnels) нэг tunnel, хоёр нэр (Routes → Add route → Published application):

| Нэр | Service |
|---|---|
| `nomada.example.mn` | `http://home-router:8080` |
| `nomada-auth.example.mn` | `http://home-router:8081` |

Tunnel-ийн түлхүүрийг `~/.nomada-home/tunnel-token` файлд өөрөө хуулна: чат, тушаалын мөр, repo-д бичихгүй. Хоёр нэрийг зөвхөн Монголоос нээхийн
тулд Security → Security rules-д Custom rule (Block): `(http.host in {"nomada.example.mn" "nomada-auth.example.mn"} and ip.src.country ne "MN")`. Хүснэгтийн хоёроос өөр Service **бүү нэм**: tunnel компьютерийн бусад порт руу хүрч чадна. Компьютер
дахин асахад tunnel өөрөө нээгдэхгүй. API түлхүүрээр гаднаас дуудах (`/v1/*`) нээгдээгүй.

## Түгээмэл асуудал
| Шинж тэмдэг | Шалтгаан | Засвар |
|---|---|---|
| Бүх зүйл маш удаан, `pnpm install` хэдэн минут | Код `/mnt/c` дээр | WSL `~/` руу clone хийх |
| Контейнер 137 кодтой унасан | Санах ой дутсан (OOM) | `.wslconfig` `memory` нэмэх эсвэл жижиг профайл |
| Утас Expo/API руу холбогдохгүй | WSL NAT горим | `networkingMode=mirrored` эсвэл `--tunnel` |
| Kafka-д компьютерээс холбогдохгүй | Listener буруу | `localhost:9092` (компьютер), `kafka:9093` (контейнер) |
| ClickHouse «Memory limit exceeded» | Local хязгаар | Асуулгаа шүүх (энэ нь production-д ч удаан болохыг илтгэнэ) |
| WSL-ийн диск дүүрсэн | Docker image, volume хуримтлагдсан | `docker system prune`, `sparseVhd=true` |
| Kafka/ClickHouse хэдэн арван сек хариу өгөхгүй (`Failed to get offsets`, тест container асахгүй) | Санах ой дутаж swap → диск I/O дүүрсэн; Error Prone-ийн javac worker Gradle daemon-ий дор хуримтлагдсан (тус бүр 200–400 MB) | `make dev-doctor` (санах ой, I/O дарамт, Gradle worker); `(cd stream && ./gradlew --stop)`, зогсохгүй бол `pkill -f GradleDaemon`. ClickHouse `trace_log` local-д унтраалттай (`config.d/system-logs.xml`) |
| Ачаалалгүй үед ч ClickHouse хэдэн цөм бүтэн эзэлнэ; Kafka «leader: -1», `NOT_COORDINATOR`, relay `Expiring … record(s)` | `system.metric_log`-ийн нэгтгэл 2 GB-д багтахгүй тасралтгүй унаж дахин эхэлнэ (`system.errors`-д `MEMORY_LIMIT_EXCEEDED` өснө). Процессор дүүрэхэд Kafka-г controller салгана | Одоо `metric_log` унтраалттай, Kafka-гийн хугацаа 30 сек. Хуучин volume-д нэг удаа: `docker compose -f infra/local/compose.yaml --profile telemetry up -d --no-deps --force-recreate kafka clickhouse`, асмагц `docker exec gps-local-clickhouse-1 clickhouse-client -q "DROP TABLE IF EXISTS system.metric_log"` |

## Onboarding-ийн хэмжилт (2026-12-16)
**Нөхцөл:**
- Шинэ clone, Gradle-ийн кэш хоосон (`GRADLE_USER_HOME` тусдаа, 240 MB татсан).
- Docker image аль хэдийн татагдсан, Docker-ийн диск 5400 rpm HDD.
- WSL2 Ubuntu 20.04, 8 цөм.

**Хийсэн дараалал:** `gh repo clone` → `make dev-doctor` → `make dev-up-telemetry` → `make dev-seed` → `make dev-sim N=200` → `make test-int`.

| Алхам | Хугацаа | Тайлбар |
|---|---|---|
| clone + doctor | 14 сек | |
| `dev-up-telemetry` | 2 мин | Image татагдсан. Анх удаа бол + ≈ 6 GB татах: 100 Mbit/s-д ≈ 8 мин |
| `dev-seed` | 8 мин | ≈ 6 мин нь Kafka-г дахин асаасны дараах хүлээлт (хуучин 812 partition). Шинэ volume-д ≈ 1–2 мин |
| `dev-sim N=200` | 7.5 мин | Үүнд симуляторын build ≈ 1 мин орно |
| `test-int` | 14 мин | Тестийн Postgres контейнер HDD дээр > 2 мин асаж хязгаарт хүрсэн |
| **Нийт** | **31.5 мин** | |

**Олдож засагдсан алдаа:**
- `test-int.sh` нь gateway, stream дээр байхгүй `integrationTest` task-ийг дууддаг байсан. Одоо `test` task-ийг дуудна.
- `test-int.sh` нь integration тестгүй `web/`-ийг алдаа гэж үздэг байсан. Одоо алгасна.
- API-ийн Testcontainers Postgres-ийн хязгаар 120 сек байсныг 300 сек болгосон.

**Дүгнэлт:**
- SSD ба шинэ volume дээр зорилт (≤ 30 мин) хангагдана гэж тооцож байна. Тооцоо: 31.5 мин − seed-ийн Kafka хүлээлт ≈ 5 мин − HDD-ийн контейнерийн хүлээлт.
- HDD дээр хил дээр байна. **Санал:** Docker-ийн өгөгдлийг SSD дээр байлгах (дээрх «Компьютерийн шаардлага»).
- `dev-sim` нь ACK-гүй бичлэгээс болж гарах код 2 өгсөн. Kafka дахин асаасны дараах эхний минутад ACK 10 сек-ээс удааширч, төхөөрөмж тасарсан (gateway-д `kafka_алдаа=0`, хаягдсан ACK 505). Энэ нь орчны ачааллаас болсон, бичлэг алдагдаагүй. Шинэ орчинд Kafka бэлэн болсны дараа `dev-sim`-ийг ажиллуулна.
- **Нэг stack:** compose-ийн project нэр тогтмол (`gps-local`). Хоёр дахь clone-оос `make dev-up*` ажиллуулбал ижил контейнерийг тэр clone-ийн mount-оор дахин үүсгэнэ. Буцаахдаа үндсэн clone-оос `make dev-up-telemetry` ажиллуулна.

## Шат 0-д хийх
- [ ] `seed.sh`, `simulate.sh`, `test-int.sh` бичих; `doctor.sh`-ийг өргөтгөх
- [x] Image бүрийн хувилбарыг digest-ээр бэхлэх (`latest`-ийг арилгах), Renovate-ээр шинэчлэх
- [x] Шинэ хөгжүүлэгчийн onboarding-ийг цаг хэмжиж турших (зорилт ≤ 30 мин). Доорх «Onboarding-ийн хэмжилт»-ийг үз.
- [ ] 16 GB компьютер дээр `dev-up-telemetry` + 200 машины симулятор тогтвортой ажиллахыг шалгах
- [ ] (Сонголтоор) Dev Container тодорхойлолт — компьютер бүр дээр хэрэгсэл суулгахгүй байх хувилбар
