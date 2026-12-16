# ADR-0002: Kafka-г өгөгдлийн гол шугам болгоно
- Төлөв: батлагдсан (2026-12-16)
- Огноо: 2026-11-12

## Шийдвэр
Kafka (KRaft, RF=3), topic-ийг unit_id-аар partition хийнэ; ACK-ийг acks=all бичигдсэний дараа.

## Хувилбарууд
Redpanda (BSL лиценз), NATS JetStream (Kafka Streams/ClickHouse интеграц сул).

## Үр дагавар
Replay боломжтой, мессеж алдагдахгүй; MirrorMaker 2-оор DC2.

Дэлгэрэнгүй: docs/02-architecture.md
