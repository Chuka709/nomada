# ADR-0002: Kafka-г өгөгдлийн гол шугам болгоно
- Төлөв: санал (Шат 0-д батлана)
- Огноо: 2026-11-12

## Шийдвэр
Kafka (KRaft, RF=3), topic-ийг unit_id-аар partition хийнэ; ACK-ийг acks=all бичигдсэний дараа.

## Хувилбарууд
Redpanda (BSL лиценз), NATS JetStream (Kafka Streams/ClickHouse интеграц сул).

## Үр дагавар
Replay боломжтой, мессеж алдагдахгүй; MirrorMaker 2-оор DC2.

Дэлгэрэнгүй: docs/02-architecture.md
