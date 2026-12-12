# Local хөгжүүлэлтийн командууд. Дэлгэрэнгүй: docs/17-local-development.md
COMPOSE = docker compose -f infra/local/compose.yaml

.PHONY: dev-up dev-up-telemetry dev-up-all dev-down dev-reset dev-ps dev-logs dev-seed dev-sim dev-doctor test-int

dev-up:            ## Суурь: PostgreSQL, PgBouncer, Valkey, Keycloak (~2.5 GB)
	$(COMPOSE) up -d --wait

dev-up-telemetry:  ## Суурь + Kafka, ClickHouse, Centrifugo (~6 GB)
	$(COMPOSE) --profile telemetry up -d --wait

dev-up-all:        ## Бүгд, хэрэгслүүдтэй (~8–9 GB)
	$(COMPOSE) --profile all up -d --wait

dev-down:          ## Зогсоох (өгөгдөл хадгалагдана)
	$(COMPOSE) --profile all down

dev-reset:         ## Бүх local өгөгдлийг устгаж дахин эхлүүлэх
	$(COMPOSE) --profile all down -v
	$(MAKE) dev-up-telemetry dev-seed

dev-ps:
	$(COMPOSE) --profile all ps

dev-logs:
	$(COMPOSE) --profile all logs -f --tail=100

dev-seed:          ## Migration + Kafka topic + хиймэл tenant/unit/хэрэглэгч
	./scripts/dev/seed.sh

dev-sim:           ## Төхөөрөмжийн симулятор (N=200 машин, fixtures-ээс)
	./scripts/dev/simulate.sh $${N:-200}

dev-doctor:        ## Орчныг шалгах: WSL, санах ой, порт, файлын байршил
	./scripts/dev/doctor.sh

test-int:          ## Integration тест (Testcontainers — compose-оос тусдаа)
	./scripts/dev/test-int.sh
