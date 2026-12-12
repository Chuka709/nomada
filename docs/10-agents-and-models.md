# Agent-ууд ба загварын сонголт

**Зарчим:** үр дүн эхэнд, токен дараа нь. Алдаа нь өгөгдөл алдагдах, tenant хооронд мэдээлэл алдагдах, буруу төлбөр эсвэл буцаах боломжгүй migration-д хүргэдэг ажилд хамгийн хүчтэй загварыг ашиглана. Харин давтагддаг, бага эрсдэлтэй, их хэмжээний өгөгдөл уншдаг ажлыг хямд загварт өгнө.

## Загварууд (2026-11 байдлаар, API үнэ $/1M токен)

| Загвар | Оролт / гаралт | Хэзээ |
|---|---|---|
| Opus 5.5 (`opus`) | 4 / 20 | Үндсэн session (захирагч), архитектур, сангийн схем, чухал review, аюулгүй байдал, үе шатны гарц |
| Sonnet 5.5 (`sonnet`) | 2 / 10 | Код бичих, энгийн review, ачааллын тест — ажлын ихэнх хэсэг |
| Haiku 5.5 (`haiku`) | 0.10 / 0.50 (оролт ≤ 100k) | Хайлт, тест ажиллуулах, лог хураангуйлах, баримт шинэчлэх, нэр томъёо шалгах |
| Fable 5.2 (`fable`) | Fable 5.1 нь 10 / 50 байсан (5.2-ийн үнийг ашиглахаас өмнө шалгана) | Зөвхөн дэвшүүлэлтээр (доор) |

Haiku-гийн оролтын үнэ 100k токеноос дээш бол 5 дахин өсдөг. Тиймээс Haiku-д өгөх ажлын контекстыг 100k-аас доош байлгана (`maxTurns`, богино даалгавар).
Fable 5.2-т кибер аюулгүй байдлын нэмэлт хамгаалалт бий. Тиймээс аюулгүй байдлын шалгалтыг Opus-оор хийнэ.

## Agent-уудын бүрэлдэхүүн (`.claude/agents/`)

| Agent | Загвар / effort | Эрх | Үүрэг |
|---|---|---|---|
| Үндсэн session | opus / high | Бүгд | Төлөвлөх, даалгавар хуваах, нэгтгэх, merge |
| `Explore` (built-in-г орлоно) | haiku | Зөвхөн унших | Кодоос хайх, файл:мөр буцаах |
| `architect` | opus / xhigh | docs, schemas | ADR, Protobuf/OpenAPI гэрээ, олон модульд нөлөөлөх шийдвэр |
| `db-engineer` | opus / high | Бүгд, worktree | ClickHouse/PostgreSQL схем, migration, RLS, нөөцлөлтийн скрипт |
| `telemetry-dev` | sonnet / high | Бүгд, worktree | Java gateway, Kafka Streams |
| `protocol-dev` | sonnet / high | Бүгд, worktree | Төхөөрөмжийн decoder + fixture тест |
| `api-dev` | sonnet / medium | Бүгд, worktree | NestJS API |
| `web-dev` | sonnet / high | Бүгд, worktree | Next.js UI, газрын зураг, админ |
| `mobile-dev` | sonnet / high | Бүгд, worktree | Expo аппууд |
| `perf-engineer` | sonnet / high | Бүгд | Симулятор, ачааллын тест, тохируулга |
| `test-runner` | haiku | Унших + Bash | Тест ажиллуулж зөвхөн алдааг буцаах |
| `log-analyst` | haiku | Унших + Bash | CI/апп/ачааллын лог хураангуйлах |
| `docs-keeper` | haiku / medium | docs | Чеклист, runbook, нэр томъёо шинэчлэх |
| `code-reviewer` | sonnet / high | Зөвхөн унших | PR бүрийн анхны review |
| `critical-reviewer` | opus / xhigh | Зөвхөн унших | Чухал замд бие даасан 2 дахь review |
| `security-auditor` | opus / high | Зөвхөн унших | OWASP ASVS L2, auth/API/ingestion |
| `phase-gate-verifier` | opus / xhigh | Зөвхөн унших | Үе шатны гарц шалгуурыг нотолгоогоор шалгах |

## Нэг функцийн ажлын урсгал

1. **Үндсэн session (Opus)** plan mode-д `docs/modules/Mxx` + `phase-N`-ээс даалгаврыг тодорхойлно.
2. **Explore (Haiku)** холбогдох кодыг олж, файл:мөрийг буцаана. Үндсэн session бүтэн файл уншихгүй.
3. Олон модульд нөлөөлөх бол **architect (Opus)** ADR эсвэл гэрээг гаргана.
4. **Хөгжүүлэгч agent (Sonnet)** нь тусдаа git worktree-д TDD-ээр ажиллана. Хамааралгүй модулиудыг зэрэг (≤ 6) явуулж болно.
5. **test-runner (Haiku)** нь зөвхөн алдааг буцаана.
6. **code-reviewer (Sonnet)** бүх PR-ийг шалгана. Өөрчлөлт чухал замд хүрвэл **critical-reviewer (Opus)** нэмэлтээр шалгана. Auth/API өөрчлөлтөд **security-auditor (Opus)** шалгана.
7. Үндсэн session merge хийнэ. **docs-keeper (Haiku)** чеклист, баримтыг шинэчилнэ.
8. Үе шатны төгсгөлд **phase-gate-verifier (Opus)** ажиллана.

**Чухал зам** гэж үзэх газрууд: `gateway/` ACK/Kafka, `stream/` аялал/түлш, RLS/ACL, auth, billing, migration, backup/DR скрипт.

## Загварыг дэвшүүлэх дүрэм

- Sonnet agent нэг ажилд **2 удаа** амжилтгүй болбол (тест унасан, review-д ноцтой олдвор) дуудлагын `model` параметрээр **Opus**-оор дахин ажиллуулна.
- Opus 2 удаа амжилтгүй болбол даалгаврыг хувааж, хүнээр хянуулна. Хэрэглэгч зөвшөөрвөл тухайн ганц даалгаварт **Fable** ашиглана (жишээ нь давхцлын/гүйцэтгэлийн гүн шалтгааны шинжилгээ).
- Haiku-гийн хураангуй эргэлзээтэй, зөрчилтэй бол тухайн хайлтыг Sonnet-оор давтана.
- Хэзээ ч `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` асаахгүй: энэ нь чухал agent-уудыг ч хямд загварт шилжүүлнэ.

## Токен хэмнэх дүрэм

- **Agent-ын description богино.** Бүх agent-ын description контекстэд ачаалагддаг. Дэлгэрэнгүйг системийн prompt-д (body) бичнэ.
- **Хамгийн бага эрх.** Унших agent-ууд `Write/Edit`-гүй. Бүх agent `maxTurns`-тэй.
- **Давхарлалт ≤ 2** (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=2`), **зэрэгцээ ≤ 6**.
- **Их гаралтыг agent-д даалгана.** Тест, лог, ачааллын тестийн гаралт үндсэн session руу шууд орохгүй, зөвхөн хураангуй нь буцна.
- **Fork (`/subtask`)-ыг ховор ашиглана.** Fork нь бүх яриаг өвлөдөг тул том session-д үнэтэй.
- Ажил солигдоход `/clear`, урт ажилд `/compact`. Модуль бүрийн CLAUDE.md богино байх.
- `ccusage` болон `/usage`-аар долоо хоног бүр agent тус бүрийн зардлыг харж, энэ хүснэгтийг тохируулна.

## Үе шат бүрийн гол agent-ууд

| Шат | Гол agent-ууд | Тэмдэглэл |
|---|---|---|
| 0 | architect, db-engineer, perf-engineer, telemetry-dev | ADR ба схемийн чанар хамгийн чухал тул Opus-ын хувь их |
| 1 | бүх хөгжүүлэгч agent, code-reviewer, critical-reviewer, security-auditor | Зэрэгцээ ажил; pentest-ээс өмнө security-auditor |
| 2 | protocol-dev, telemetry-dev (түлш/мэдрэгч), web-dev | Түлшний алгоритмд critical-reviewer заавал |
| 3–4 | api-dev, web-dev, perf-engineer | 100k тэлэлтэд perf-engineer + db-engineer |

Загварын нэр (alias) шинэ хувилбар гарахад автоматаар шилжиж болно. Үе шатны гарц шалгалтын үед тогтвортой байлгахын тулд бүтэн ID-г (жишээ нь `claude-opus-5-5`) `.claude/settings.json`-д бэхэлнэ.

Эх сурвалж: [Claude Code subagents](https://code.claude.com/docs/en/sub-agents), [Claude Code зардал](https://code.claude.com/docs/en/costs.md), [5.5 загваруудын үнэ](https://tech-insider.org/claude-opus-vs-sonnet-vs-haiku-5-5-2026/), [Haiku 5.5 үнэ](https://techenclave.com/news/items/claude-haiku-5-5-launches-with-0-10-input-pricing-for-shorter-prompts).
