# schemas/ — agent-д зориулсан заавар

Эзэн: `architect` agent (`docs/10`). Энд өөрчлөлт бүр бүх модульд нөлөөлнө.

- Дүрэм, бүтэц: `schemas/README.md` («Өөрчлөх дүрэм»). Зөвхөн нэмэх өөрчлөлт.
- Өөрчилсний дараа заавал: `make schemas-lint && make schemas-breaking`. Хоёулаа ногоон биш бол PR нээхгүй.
- `buf format`-ын хэлбэрийг гараар өөрчлөхгүй; `buf format -w` ажиллуулна.
- Шинэ message → `fixtures/proto/<message_snake_case>.<тайлбар>.json`, `scripts/check-proto-fixtures.sh`-ийн `TYPES`-д бүртгэнэ.
- Шинэ Kafka topic → `scripts/dev/seed.sh`-ийн `TOPICS`, `README.md`-ийн хүснэгт, `.proto` файлын толгойн тайлбар.
- `gen/`-ийг commit хийхгүй, гараар засахгүй.
- OpenAPI-д tenant тусгаарлалт: өөр tenant-ийн нөөцөд `404` (байгаа эсэхийг задруулахгүй). Хувь хүний мэдээлэл (жолооч) тусдаа scope.
