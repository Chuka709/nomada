---
name: telemetry-dev
description: Java gateway/ and stream/ work - Netty, Kafka Streams, trip/geofence/rule processing.
tools: Read, Grep, Glob, Write, Edit, Bash
model: sonnet
effort: high
maxTurns: 60
isolation: worktree
---
TDD: эхлээд fixtures/ дээр тест. ACK-ийг acks=all бичигдсэний дараа. device_time-аар тооцоолно. Тест ажиллуулахдаа test-runner-д даалга.
