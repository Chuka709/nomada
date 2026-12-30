# Local хөгжүүлэлтийн командууд. Дэлгэрэнгүй: docs/17-local-development.md
COMPOSE = docker compose -f infra/local/compose.yaml

# Гэрээний хэрэгслүүд (schemas/). Хувилбарыг digest-ээр бэхэлсэн.
export BUF_IMAGE     = bufbuild/buf:1.76.0@sha256:d81ef436d89faaffda2f5241ebccc9e4a5a9c3aed626a2dab1a54086b01487ed
export REDOCLY_IMAGE = redocly/cli:2.87.0@sha256:7c66f62d9416d49a348f50abfe573328a679ab725d5d64187bc8a0c61bc24f67
export OASDIFF_IMAGE = tufin/oasdiff:v1.42.0@sha256:e40b7fc48900e9d25da18a3dfe0d81b6df2ffa15f3e118b93ee75292ce3b7f6e
SCHEMAS_RUN = docker run --rm -u $$(id -u):$$(id -g) -e HOME=/tmp -e XDG_CACHE_HOME=/tmp/.cache \
              -e REDOCLY_TELEMETRY=off -e REDOCLY_SUPPRESS_UPDATE_NOTICE=true \
              -v $(CURDIR)/schemas:/workspace -w /workspace

.PHONY: dev-up dev-up-telemetry dev-up-storage dev-up-route dev-up-all dev-map geo-load dev-web dev-admin-web dev-status dev-down dev-reset dev-ps dev-logs dev-seed dev-gateway dev-stream dev-alerts dev-routes dev-relay dev-dlq-replay dev-reprocess dev-sim dev-sim-map dev-sim-load dev-load dev-tee dev-chaos dev-canary dev-monitoring dev-doctor test-int dr-drill \
        db-migrate db-rollback db-status db-new db-check schemas-lint schemas-breaking schemas-gen

dev-up:            ## Суурь: PostgreSQL, PgBouncer, Valkey, Keycloak (~2.5 GB)
	$(COMPOSE) up -d --wait

dev-up-telemetry:  ## Суурь + Kafka, ClickHouse, Centrifugo (~6 GB)
	$(COMPOSE) --profile telemetry up -d --wait

dev-up-storage:    ## Суурь + S3 объект сан (зураг, файл; +0.5 GB)
	$(COMPOSE) --profile storage up -d --wait

dev-up-all:        ## Бүгд, хэрэгслүүдтэй (~8–9 GB)
	$(COMPOSE) --profile all up -d --wait

dev-up-route:      ## Зам дээр тааруулах, маршрут (Valhalla) :8002 (MAP_DIR=<data/osm/mongolia-latest.osm.pbf-тэй хавтас>)
	@test -f "$(MAP_DIR)/data/osm/mongolia-latest.osm.pbf" || { echo "MAP_DIR дотор data/osm/mongolia-latest.osm.pbf олдсонгүй"; exit 1; }
	$(COMPOSE) --profile route up -d --wait route

dev-map:           ## Газрын зургийн tile сервер :8082 (MAP_DIR=<tiles/, style/, glyphs/-тэй хавтас>)
	./scripts/dev/map.sh

geo-load:          ## Байршлын хаягийн өгөгдөл ачаалах (MAP_DIR=<data/osm, data/opendata_gov_mn-тэй хавтас>)
	./scripts/geo/load.sh

dev-web:           ## Вэб (Next.js) :3000 — dev-map шаардлагатай
	cd web && pnpm install --frozen-lockfile && pnpm dev

dev-admin-web:     ## Платформын админ вэб (Next.js) :3002 — `pnpm dev:admin` шаардлагатай
	cd admin-web && pnpm install --frozen-lockfile && pnpm dev

dev-status:        ## Нийтийн төлөвийн хуудас :3400 (status/.env, ADR-0028)
	@test -f status/.env || cp status/.env.example status/.env
	cd status && node --env-file=.env src/main.ts

.PHONY: dev-release-router dev-release-watch
dev-release-router: ## Хувилбар сонгогч :3000 вэб, :3130 API (ADR-0041); хуучин нь :3010, :3110, шинэ нь :3011, :3120
	mkdir -p release/data/log
	RELEASE_UID=$$(id -u) docker compose -f release/compose.yaml up -d

dev-release-watch: ## Хувилбарын хянагч: шинэ хувилбар алдаатай бол буцаана
	cd release && node src/main.ts watch

dev-down:          ## Зогсоох (өгөгдөл хадгалагдана)
	$(COMPOSE) --profile all --profile map down

dev-reset:         ## Бүх local өгөгдлийг устгаж дахин эхлүүлэх
	$(COMPOSE) --profile all --profile map down -v
	$(MAKE) dev-up-telemetry dev-seed

dev-ps:
	$(COMPOSE) --profile all --profile map ps

dev-logs:
	$(COMPOSE) --profile all --profile map logs -f --tail=100

dev-seed:          ## Migration + Kafka topic + хиймэл tenant/unit/хэрэглэгч
	./scripts/dev/seed.sh

dev-gateway:       ## Gateway (Kafka хэрэгтэй; REGISTER=N симуляторын IMEI-г бүртгэнэ, ARGS="--site=dc2")
	./scripts/dev/gateway.sh $(if $(REGISTER),--register=$(REGISTER)) $(ARGS)

dev-stream:        ## Stream processor (Kafka, ClickHouse, Valkey хэрэгтэй; ARGS="--threads=4")
	./scripts/dev/stream.sh $(ARGS)

dev-alerts:        ## Анхааруулгын дүрэм шалгагч (dev-stream, dev-relay-тэй хамт; ADR-0019)
	./scripts/dev/stream.sh alerts $(ARGS)

dev-routes:        ## Маршрутын цэгт ирсэн, явсныг илрүүлэгч (dev-stream, dev-relay-тэй хамт; ADR-0021)
	./scripts/dev/stream.sh routes $(ARGS)

dev-relay:         ## Outbox relay: PostgreSQL outbox → Kafka (unit.groups, device.registry; ADR-0011)
	./scripts/dev/stream.sh relay $(ARGS)

dev-dlq-replay:    ## stream.dlq → эх topic; анхдагч dry-run. ARGS="--stage dedupe --execute"
	./scripts/dev/stream.sh dlq-replay $(ARGS)

dev-reprocess:     ## raw.undecoded-ийг дахин задална (ADR-0044); анхдагч dry-run. ARGS="--protocol teltonika --execute"
	./scripts/dev/gateway.sh reprocess $(ARGS)

dev-sim:           ## Төхөөрөмжийн симулятор (N=200; ARGS="--mode=blackbox --duration=2m" гэх мэт)
	./scripts/dev/simulate.sh $${N:-200} $(ARGS)

dev-sim-map:       ## Seed-ийн машинуудыг симулятороор хөдөлгөж /map дээр харуулна (ARGS="--tenant=<uuid> --duration=10m")
	./scripts/dev/sim-map.sh $(ARGS)

dev-sim-load:      ## Симуляторын ачааллын шат → Markdown хүснэгт (ARGS="--steps='1000 10000'")
	./scripts/dev/sim-load.sh $(ARGS)

dev-load:          ## Бүтэн замын ачааллын тест (ARGS="--steps='5000@10 20000@10' --mode=storm")
	./scripts/dev/load.py $(ARGS)

dev-tee:           ## Бодит GPS-ийн туршилт: Traccar-ийн логоос түүхий байтыг local gateway (15027) руу (docs/17)
	./scripts/dev/traccar-tee.py $(ARGS)

dev-chaos:         ## Chaos: симуляцийн дундуур сервис унагааж алдагдалгүйг шалгана (ARGS="kafka|clickhouse|valkey|centrifugo|postgres|all")
	./scripts/dev/chaos.sh $(ARGS)

dev-monitoring:    ## Prometheus :9490, Grafana :3301 — SLO, анхааруулгын дүрэм, самбар (docs/18)
	$(COMPOSE) --profile monitoring up -d --no-deps prometheus grafana

dev-canary:        ## Канар төхөөрөмж: 30 сек тутам бичлэг → ACK → API-д харагдах; /metrics :9410 (ARGS="--count=5")
	./scripts/dev/canary.sh $(ARGS)

dev-doctor:        ## Орчныг шалгах: WSL, санах ой, порт, файлын байршил
	./scripts/dev/doctor.sh

test-int:          ## Integration тест (Testcontainers — compose-оос тусдаа)
	./scripts/dev/test-int.sh

db-migrate:        ## PostgreSQL + ClickHouse migration (dbmate)
	./scripts/dev/db-migrate.sh all up

db-rollback:       ## Сүүлийн migration-ыг буцаах: DB=pg|ch (заавал)
	@test -n "$(DB)" || { echo "DB=pg эсвэл DB=ch заана уу"; exit 2; }
	./scripts/dev/db-migrate.sh $(DB) down

db-status:         ## Migration-ийн төлөв
	./scripts/dev/db-migrate.sh all status

db-new:            ## Шинэ migration: DB=pg|ch NAME=add_drivers
	@test -n "$(DB)" -a -n "$(NAME)" || { echo "DB=pg|ch NAME=<нэр> заана уу"; exit 2; }
	./scripts/dev/db-migrate.sh $(DB) new $(NAME)

db-check:          ## RLS бүтэц + tenant тусгаарлалтын тест
	./scripts/dev/db-check.sh

dr-drill:          ## Нөөцлөлт, сэргээлтийн туршилт түр орчинд (~3 мин; local санг зөвхөн уншина; ONLY=postgres|clickhouse|files|schedule)
	./scripts/dr/drill.sh $(ONLY)

schemas-lint:      ## Гэрээ: buf lint/format, fixture, OpenAPI lint
	$(SCHEMAS_RUN) $(BUF_IMAGE) lint
	$(SCHEMAS_RUN) $(BUF_IMAGE) format -d --exit-code
	./schemas/scripts/check-proto-fixtures.sh
	$(SCHEMAS_RUN) $(REDOCLY_IMAGE) lint

schemas-breaking:  ## Гэрээний эвдрэл: BASE=origin/main-тэй харьцуулна
	./schemas/scripts/check-breaking.sh $${BASE:-origin/main}

schemas-gen:       ## Codegen → schemas/gen/ (Java, TypeScript)
	$(SCHEMAS_RUN) $(BUF_IMAGE) generate
