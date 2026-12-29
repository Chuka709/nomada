# status/ — нийтийн төлөвийн хуудас

Харилцагч Nomada ажиллаж байгаа эсэхийг нэвтрэлгүй харна (ADR-0028). Систем унасан үед хамгийн хэрэгтэй тул **юунаас ч
хамаарахгүй**: сан, Kafka, `web/`, `api/`-ийн код, runtime-ийн гадны багц ашиглахгүй. Node 22 TypeScript-ийг build-гүй ажиллуулна.

## Дүрэм
- `dependencies` нэмэхгүй. Зөвхөн Node-ийн стандарт сан; `enum`, parameter property хориотой (`erasableSyntaxOnly`).
- Хуудсанд JavaScript байхгүй, CSP `default-src 'none'`. Ажилтны бичсэн бүх текст `esc()`-ээр гарна.
- Гадагш дуудлага timeout-той. Нэг шалгалт унасан нь бусдыг зогсоохгүй.
- Мэдэхгүйгээ «хэвийн» гэж харуулахгүй: `unknown`, шалгалт өөрөө зогсвол `stale`.
- Тоо, дотоод хаяг, алдааны текст хуудсанд гарахгүй.
- `data/history.json`-г зөвхөн сервис, `data/notes.json`-г зөвхөн `src/note.ts` бичнэ.
- Өнгө, фонт `web/src/styles/tokens.css`, `web/public/fonts`-тэй ижил (хуулбар).

## Команд
`make dev-status` (:3400) · `pnpm lint` · `pnpm typecheck` · `pnpm test` · `pnpm note open|add|close|list`
