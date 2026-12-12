# Хөгжүүлэлтийн хэрэгсэл: Claude Code skills, plugins, MCP

Шийдвэр: **7 хэрэгслийг бүх repo-д суулгаж**, 3-ыг зөвхөн тодорхой ажилд ашиглана. GitHub-ийн star нь чанарын баталгаа биш: нэг шинжилгээгээр хамгийн олон star-тай marketplace нь өөр төслөөс 380k star «өвлөсөн» ганц plugin-тай хоосон загвар байсан ([эх сурвалж](https://www.claudemarket.ai/blog/claude-code-plugin-ecosystem-data-2026)). Тиймээс star + хадгалагч (Anthropic, Microsoft, албан ёсны вендор) + идэвхтэй хөгжүүлэлт гэсэн гуравнаар сонгосон.

| Хэрэгсэл | Төрөл | Зориулалт | GitHub (огноо) | Хадгалагч | Шийдвэр |
| --- | --- | --- | --- | --- | --- |
| [Superpowers](https://www.kunalganglani.com/blog/superpowers-agentic-skills-framework) | Plugin (skills) | Brainstorm → төлөвлөгөө → TDD → code review ажлын урсгал; Claude-ийг буруу зүйл хурдан бичихээс сэргийлнэ | 298,135★ (2026-10-12) | obra, Anthropic-ын албан ёсны marketplace-д | **Суулгана** |
| [Anthropic албан ёсны plugin-ууд](https://www.remoteopenclaw.com/blog/best-claude-code-plugins-2026): code-review, feature-dev, frontend-design, security-guidance, typescript-lsp | Plugin | PR review, функц хөгжүүлэх урсгал, загварлаг бус UI, засвар бүрт аюулгүй байдлын сануулга, TS төрлийн шалгалт | anthropics/claude-code \~155k★ (2026-11) | Anthropic | **Суулгана** |
| [Context7 MCP](https://claudemarketplaces.com/mcp/upstash/context7) | MCP | Next.js, Kafka, ClickHouse, Expo зэргийн хамгийн сүүлийн хувилбарын баримт бичгийг ачаална — хуучирсан API бичихээс сэргийлнэ | 64.3K★ (2026-11-03) | Upstash, MIT | **Суулгана** |
| [Serena MCP](https://rywalker.com/research/serena) | MCP | LSP-д суурилсан symbol түвшний хайлт/засвар (Java, TypeScript) — бүтэн файл уншихгүй тул том кодоос токен хэмнэнэ | 25.2K★ (2026-06) | Oraios AI, MIT | **Суулгана** (gateway ба бизнес API repo-д) |
| [UI UX Pro Max](https://www.anavem.com/skills/claude/ui-ux-pro-max-skill) | Skill | Загвар, өнгө, фонт, UX дүрмийн сан; дизайн систем үүсгэх | 132,780★ (2026-10-03) | nextlevelbuilder, MIT | **Суулгана** (вэб/мобайл repo-д) |
| [Playwright](https://skillselion.com/ja/mcp/tool/io.github.microsoft/playwright-mcp) (CLI + skills, эсвэл MCP) | MCP / CLI | UI-г бодит хөтөч дээр шалгах, E2E тест бичих | 35,937★ (2026-11-06) | Microsoft, Apache-2.0 | **Суулгана**. Кодлох агентад Microsoft өөрөө CLI + skills хувилбарыг санал болгодог |
| [GitHub](https://devtk.ai/en/directory/mcp-servers/context7/) (албан ёсны plugin/MCP) | MCP | Issue, PR, Actions | 29,569★ (2026-05) | GitHub | **Суулгана** |
| [ClickHouse MCP](https://claudemarketplaces.com/mcp/clickhouse/mcp-clickhouse) | MCP | Схем харах, зөвхөн унших SQL — асуулга, гүйцэтгэл шинжлэх | \~780★ (2026-01) | ClickHouse Inc. (албан ёсны) | **Зөвхөн dev/staging-д**, хэзээ ч production-д биш |
| [Chrome DevTools MCP](https://www.remoteopenclaw.com/blog/best-claude-code-plugins-2026) | MCP | Гүйцэтгэл (WebGL газрын зураг, 20k marker), сүлжээ, console-ийг шинжлэх | 45,338★ (2026-07-03) | Google Chrome DevTools | Зөвхөн гүйцэтгэлийн ажилд асаана |
| [Anthropic skills](https://smartscope.blog/en/blog/anthropic-top-10-most-starred-recently-updated-github-2026/) (xlsx, docx, pdf, skill-creator) | Skills | Тайлангийн XLSX/PDF загвар турших, өөрийн skill бичих | \~188K★ (2026-11-07) | Anthropic | Хэрэгтэй үед ашиглана |

**Ашиглахгүй:** 600+ agent, 200+ команд бүхий том багцууд (жишээ нь claude-code-templates): чанар жигд бус, контекст дүүргэнэ. Мөн асуудал шийдэх жижиг plugin нэг бүрчлэн нэмэхгүй. Хадгалагч нь тодорхой бус, сүүлийн 3 сард commit хийгдээгүй хэрэгслийг авахгүй.

**Судалсан боловч үндсэн багцад оруулаагүй:**

- **claude-mem** (2026 оны 5-р сард \~74.8K★). Session бүрийн хэрэгслийн үр дүнг бүртгэж, AI-аар хураангуйлан хадгалдаг. Энэ төсөлд харилцагчийн байршил, нууц тохиргоо санамсаргүй бичигдэх эрсдэлтэй. Оронд нь CLAUDE.md болон ADR баримт ашиглана.
- **Caveman** (гаралтын токеныг дунджаар 65% бууруулна гэж мэдэгддэг). Энгийн засварт хэрэгтэй ч code review, архитектурын тайлбарыг хэт товчилдог. Хүсвэл хөгжүүлэгч өөрийн session-д асаана, багийн стандарт биш.
- **everything-claude-code / wshobson/agents** зэрэг том багц: дээрх «ашиглахгүй» дүрмийн дагуу.
- **ccusage** (токен хэрэглээг локал логоос тооцдог, нэмэлт эрх шаарддаггүй). Токен хэмнэлтийн дүрэм ажиллаж байгааг хэмжихэд ашиглана — **суулгана**.

### Суулгах команд

```bash
# Plugins
/plugin install superpowers@claude-plugins-official
/plugin marketplace add anthropics/claude-code
/plugin install code-review@claude-code-plugins
/plugin install feature-dev@claude-code-plugins
/plugin install frontend-design@claude-code-plugins
/plugin install security-guidance@claude-code-plugins
/plugin install typescript-lsp@claude-plugins-official
/plugin install github@claude-plugins-official
/plugin marketplace add nextlevelbuilder/ui-ux-pro-max-skill
/plugin install ui-ux-pro-max@ui-ux-pro-max-skill

# MCP (repo бүрийн .mcp.json-д тохируулна)
claude mcp add context7 -- npx -y @upstash/context7-mcp
claude mcp add serena -- uvx --from git+https://github.com/oraios/serena serena start-mcp-server
claude mcp add playwright -- npx @playwright/mcp@latest
```

### Токен хэмнэх дүрэм

- **Идэвхтэй MCP ≤ 4 / repo.** MCP-ийн хэрэгслийн тодорхойлолт session бүрт контекст эзэлдэг (Serena-д ч энэ нууц зардал бий). Skill нь хэрэгтэй үедээ л ачаалагддаг тул боломжтой газар MCP-ийн оронд skill/CLI ашиглана.
- **Monorepo, модуль бүрт богино CLAUDE.md** (`gateway/`, `stream/`, `api/`, `web/`, `mobile/`): бүтэц, команд, дүрэм, «юу хийхгүй». Дуудах бүрт бүх төслийн тайлбар ачаалагдахгүй.
- **Хайлтыг subagent-аар** (Explore) хийлгэж, үндсэн сессид зөвхөн дүгнэлтийг авчирна. Урт ажилд `/compact`, ажил солигдоход `/clear`.
- **Код үүсгэгч (codegen) ашиглах**: OpenAPI → TypeScript client, Protobuf → Java/TS төрөл. Claude-аар бойлерплейт бичүүлэхгүй.
- **Төхөөрөмжийн пакетын жишээг файлаар** (`fixtures/teltonika/*.hex`) хадгалж, чат руу урт hex хуулахгүй.

### Өөрсдийн бичих skill-үүд (skill-creator-оор)

| Skill | Юу хийх |
| --- | --- |
| `add-device-protocol` | Шинэ протокол: Traccar decoder-ийг adapter-т холбох, hex fixture-аас unit test, порт/загварын санд бүртгэх, симуляторт нэмэх |
| `clickhouse-schema-change` | Migration бичих, ORDER BY/partition дүрэм шалгах, replica бүрт аюулгүй гүйцэтгэх дараалал |
| `tenant-isolation-review` | Шинэ endpoint/асуулга бүрд `tenant_id` шүүлтүүр, RLS, unit ACL, Centrifugo сувгийн эрх байгаа эсэхийг шалгах |
| `mongolian-ui-terms` | Нэгдсэн нэр томъёо (аялал, зогсоол, суулт, геозон, мэдрэгч…), товч/алдааны мессежийн хэв — апп бүрт ижил үг |
| `runbook-writer` | Осол бүрийн runbook-ийг нэг загвараар бичих, сэргээх туршилтын үр дүнг бүртгэх |

UI/UX-д: frontend-design + UI UX Pro Max-ээр дизайн систем болон shadcn/ui-д суурилсан компонент бүтээнэ. Claude-ийн Design артефактаар дэлгэцийн mockup гаргаж, `design:design-critique`, `design:accessibility-review`, `design:ux-copy` skill-үүдээр шалгана. Playwright-оор бодит хөтөч дээр баталгаажуулна.

Аюулгүй байдал: гуравдагч талын skill-ийн `SKILL.md` болон скриптийг суулгахаас өмнө уншиж шалгана. MCP-д зөвхөн dev/staging-ийн унших эрхтэй хэрэглэгч өгнө. Production сан, нууц түлхүүр AI хэрэгсэлд хэзээ ч холбогдохгүй.
