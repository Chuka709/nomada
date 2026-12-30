# release/ — хувилбар гаргах цагираг

Шинэ хувилбарыг (вэб + API хос) хуучинтай зэрэг ажиллуулж, эхлээд «Шинэ хувилбарыг эрт авах» тохиргоотой байгууллагад, дараа нь бүгдэд
нээнэ. Алдаа, удаашрал гарвал хянагч өөрөө буцаана (ADR-0041). Ажиллуулах заавар: `infra/runbooks/release.md`.

- `nginx/default.conf.template` — хүсэлт бүрийг хувилбар руу. Үе шатыг `early`, `all` файлаар мэднэ: reload хэрэггүй.
- `src/watch.ts` + `src/judge.ts` — nginx-ийн логоос 5 минутын алдаа, саатлыг харьцуулна.

## Дүрэм
- `dependencies` нэмэхгүй: шинэ хувилбар бүрэн эвдэрсэн үед ажиллах ёстой. Сан, Kafka, `web/`, `api/`-ийн кодоос хамаарахгүй.
- Буцаалт хэзээ ч нөхцөл шалгахгүй. Гаргалт (start, promote) хянагчгүй бол татгалзана.
- Логт хаяг, хэрэглэгч, байгууллага, cookie бичихгүй.
- nginx-ийн тохиргоо өөрчилбөл `pnpm test:router` (Docker).
- `canary` гэдэг нь энд шинэ хувилбар. `simulator canary` (хяналтын төхөөрөмж) өөр зүйл.

## Команд
`make dev-release-router` · `make dev-release-watch` · `pnpm release status` · `pnpm test` · `pnpm test:router` · `pnpm lint` · `pnpm typecheck`
