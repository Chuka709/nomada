import { loadModule, parseSync } from 'libpg-query';
import type { Pool, PoolClient, QueryConfig, QueryResultRow } from 'pg';

// Санд хандах ганц хаалга (CLAUDE.md дүрэм 9, docs/14, docs/15 «PostgreSQL + RLS»).
//
// Transaction бүрт:
//   BEGIN
//   set_config('role', <app role>, true)          = SET LOCAL ROLE gps_app
//   set_config('app.tenant_id', <uuid>, true)     = SET LOCAL — app.current_tenant_id()-ийн эх сурвалж
//   set_config('app.actor', <json>, true)         = SET LOCAL — үйлдлийн бүртгэлд хэн бичихийг (common/actor.ts)
//   set_config(statement_timeout | lock_timeout | idle_in_transaction_session_timeout, …, true)
//   backend дээр өмнөх transaction-аас үлдсэн TEMP объект, holdable cursor байвал → цэвэрлээд алдаа (fn ажиллахгүй)
//   … fn(tx) …
//   role, app.tenant_id өөрчлөгдөөгүй, TEMP объект/holdable cursor үүсээгүйг шалгах (зөрвөл ROLLBACK + алдаа)
//   RESET ALL; RESET ROLE; COMMIT   — session түвшинд юу ч үлдээхгүй
// `true` (is_local) тул тохиргоо transaction дуусахад арилна: PgBouncer transaction mode-д дараагийн
// клиент рүү дамжихгүй. Энгийн `SET` хориотой.
//
// Хамгаалалтын давхарга (security-auditor, critical-reviewer — PR #5):
//   1. Апп-ын login нь superuser биш, NOINHERIT, зөвхөн gps_app-ийн гишүүн (assertSafeLoginRole, boot-д) —
//      RESET ROLE хийсэн ч ямар ч эрхгүй.
//   2. tx.query зөвхөн extended protocol — нэг дуудлагад нэг statement.
//   3. Statement-ийг PostgreSQL-ийн parser-аар задалж (assertAllowedStatement): яг нэг SELECT/INSERT/UPDATE/DELETE,
//      SELECT … INTO-гүй, set_config / динамик SQL (…_to_xml, ts_stat, ts_rewrite) / session advisory lock /
//      large object / dblink функцгүй байхыг шаардана.
//   4. Эхэнд ба COMMIT-ийн өмнө context, TEMP объект, holdable cursor-ийг шалгана; COMMIT-ийн өмнө RESET ALL.
//   5. Сангийн түвшин (ADR-0008): gps_app set_config, session advisory lock, large object функцийг дуудаж, TEMP
//      объект үүсгэж, plpgsql (DO) ашиглаж, topology/tiger schema-д хандаж чадахгүй. set_config-ийг login
//      (gps_session-ээр) SET_CONTEXT_SQL-д дуудна — нэг SELECT доторх функцийн эрхийг executor эхлэхэд, role
//      солихоос өмнө шалгадаг. SET/RESET командыг функцийн эрх хаадаггүй — тэдгээрийг 3 (parser) хаана.
// Үлдэгдэл эрсдэл: зөвшөөрсөн функц дотор динамик SQL (жишээ нь extension-ий plpgsql функц) — 5 хязгаарлана.
// tx.query-д SQL текстийг string залгаж үүсгэхийг ESLint хориглоно.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InvalidTenantIdError extends Error {
  constructor() {
    super('tenant_id буруу (UUID байх ёстой)');
    this.name = 'InvalidTenantIdError';
  }
}

/** withTenant-ийн context-ийг өөрчилж болох statement (fn дотор хориотой). */
export class ForbiddenStatementError extends Error {
  // reason-д SQL текст орохгүй (нууц утга, лог).
  constructor(reason?: string) {
    super(`withTenant: зөвхөн нэг SELECT/INSERT/UPDATE/DELETE зөвшөөрөгдөнө${reason ? ` (${reason})` : ''}`);
    this.name = 'ForbiddenStatementError';
  }
}

/** fn-ий явцад role эсвэл tenant context өөрчлөгдсөн — transaction буцаагдсан. */
export class TenantContextViolationError extends Error {
  constructor() {
    super('withTenant: tenant context өөрчлөгдсөн тул transaction буцаагдлаа');
    this.name = 'TenantContextViolationError';
  }
}

export function parseTenantId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new InvalidTenantIdError();
  return value.toLowerCase();
}

// Statement-ийг PostgreSQL 17-ийн жинхэнэ parser-аар (libpg_query, WASM) задална — regex-ээр шүүх нь гурван удаа
// тойрогдсон (эхэнд `;`, nested `/* */`, `--` comment-ийг `\r` дуусгах + E'\x3b' — PR #8 review-ууд).
// Шаардлага: яг нэг statement; SELECT (INTO-гүй) / INSERT / UPDATE / DELETE; модны аль ч хэсэгт хориотой функц
// (нэрийг U&"…", "…", schema-аар нуусан ч parser тайлна) эсвэл SELECT … INTO байхгүй. Ойлгомжгүй бүхнийг татгалзана.
const ALLOWED_STMTS = new Set(['SelectStmt', 'InsertStmt', 'UpdateStmt', 'DeleteStmt']);
// Тохиргоо өөрчлөх; SQL текстийг гүйцэтгэдэг (query/table/schema/database/cursor_to_xml…, ts_stat, ts_rewrite);
// session advisory lock (transaction-ий дараа үлддэг; *_xact_* хувилбар зөвшөөрөгдөнө); large object (RLS-гүй);
// өөр сан руу холбогдох (dblink).
const FORBIDDEN_FUNC =
  /^(?:set_config|(?:query|table|schema|database|cursor)_to_xml\w*|ts_stat|ts_rewrite|pg_(?:try_)?advisory_(?:un)?lock\w*|lo_\w+|loread|lowrite|dblink\w*)$/i;

let parserReady: Promise<void> | undefined;
/** Parser-ийг (WASM) ачаална. withTenant өөрөө дууддаг; boot-д урьдчилж дуудаж болно. */
export function initStatementParser(): Promise<void> {
  parserReady ??= loadModule();
  return parserReady;
}

// Зөвшөөрсөн текстийн кэш (асуулга давтагддаг) — хязгаартай.
const allowedCache = new Set<string>();
const CACHE_MAX = 1000;

function findForbidden(node: unknown): string | undefined {
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findForbidden(n);
      if (r) return r;
    }
    return undefined;
  }
  if (node === null || typeof node !== 'object') return undefined;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'intoClause') return 'SELECT … INTO';
    if (key === 'FuncCall') {
      const names = (value as { funcname?: { String?: { sval?: string } }[] }).funcname ?? [];
      const name = names.at(-1)?.String?.sval ?? '';
      if (FORBIDDEN_FUNC.test(name)) return `функц ${name}`;
    }
    const r = findForbidden(value);
    if (r) return r;
  }
  return undefined;
}

/** initStatementParser() дуусаагүй бол татгалзана (fail closed). */
export function assertAllowedStatement(text: string): void {
  if (allowedCache.has(text)) return;
  // NUL: протокол C string тул сан тэр хүртэлх хэсгийг л харна — parser-тай зөрнө.
  if (text.includes('\0')) throw new ForbiddenStatementError('NUL тэмдэгт');
  let tree: { stmts?: { stmt?: Record<string, unknown> }[] };
  try {
    tree = parseSync(text) as typeof tree;
  } catch {
    throw new ForbiddenStatementError('задлаж чадсангүй');
  }
  const stmts = tree.stmts ?? [];
  if (stmts.length !== 1) throw new ForbiddenStatementError('яг нэг statement байх ёстой');
  const kinds = Object.keys(stmts[0]?.stmt ?? {});
  const kind = kinds[0];
  if (kinds.length !== 1 || kind === undefined || !ALLOWED_STMTS.has(kind)) {
    throw new ForbiddenStatementError(kind ?? 'хоосон');
  }
  const bad = findForbidden(stmts[0]?.stmt);
  if (bad) throw new ForbiddenStatementError(bad);
  if (allowedCache.size >= CACHE_MAX) allowedCache.clear();
  allowedCache.add(text);
}

export interface WithTenantOptions {
  appRole: string;
  statementTimeoutMs: number;
  lockTimeoutMs: number;
  idleInTxTimeoutMs: number;
  /** Хүсэлтийг хэн явуулсан: {kind,id,name} JSON. Байхгүй бол «систем». */
  actor?: string | undefined;
}

/** fn-д өгөх хандалт: зөвхөн нэг statement-тэй параметртэй асуулга. Холболт, transaction-ийг удирдах боломжгүй. */
export interface TenantTx {
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<R[]>;
}

// @types/pg-д queryMode алга; pg ≥ 8.12 дэмждэг. 'extended' → олон statement-ийг сан өөрөө татгалзана.
type ExtendedQuery = QueryConfig & { queryMode: 'extended' };
const extended = (text: string, values: readonly unknown[] = []): ExtendedQuery => ({
  text,
  values: [...values],
  queryMode: 'extended',
});

// Session-д transaction-ий дараа үлдэж, дараагийн tenant-д харагдах объект (critical-reviewer №1).
const LEFTOVERS_SQL = `(SELECT count(*) FROM pg_catalog.pg_cursors WHERE is_holdable)::int AS cursors,
       (SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace = pg_catalog.pg_my_temp_schema())::int AS temps`;
const SET_CONTEXT_SQL = `SELECT set_config('role', $1, true),
       set_config('app.tenant_id', $2, true),
       set_config('statement_timeout', $3, true),
       set_config('lock_timeout', $4, true),
       set_config('idle_in_transaction_session_timeout', $5, true),
       set_config('app.actor', $6, true),
       ${LEFTOVERS_SQL}`;
const READ_CONTEXT_SQL = `SELECT current_user::text AS role, current_setting('app.tenant_id', true) AS tenant,
       ${LEFTOVERS_SQL}`;

interface Leftovers {
  cursors: number;
  temps: number;
}
const hasLeftovers = (row: Leftovers | undefined): boolean => !row || row.cursors > 0 || row.temps > 0;

export async function withTenant<T>(
  pool: Pool,
  tenantId: string,
  fn: (tx: TenantTx) => Promise<T>,
  options: WithTenantOptions,
): Promise<T> {
  const id = parseTenantId(tenantId);
  await initStatementParser();
  const client: PoolClient = await pool.connect();
  // pg-pool хэрэглэж буй холболтоос алдаа сонсогчоо салгадаг: асуулгын хооронд сервер тасарвал 'error' нь процессыг
  // бүхэлд нь унагана. Дараагийн асуулга өөрөө алдаа буцаах тул энд зөвхөн холболтыг устгахаар тэмдэглэнэ.
  let discard = false;
  const onError = () => {
    discard = true;
  };
  client.on('error', onError);
  let open = true;
  // Transaction дууссаны дараа tx-ийг (жишээ нь хадгалсан closure-оос) ашиглавал алдаа өгнө —
  // tenant context-гүй холболт дээр асуулга явахаас сэргийлнэ.
  const tx: TenantTx = {
    async query<R extends QueryResultRow>(text: string, values?: readonly unknown[]) {
      if (!open) throw new Error('withTenant: transaction аль хэдийн дууссан');
      assertAllowedStatement(text);
      const res = await client.query<R>(extended(text, values));
      return res.rows;
    },
  };

  try {
    await client.query('BEGIN');
    const before = (
      await client.query<Leftovers>(
        extended(SET_CONTEXT_SQL, [
          options.appRole,
          id,
          `${options.statementTimeoutMs}ms`,
          `${options.lockTimeoutMs}ms`,
          `${options.idleInTxTimeoutMs}ms`,
          options.actor ?? '',
        ]),
      )
    ).rows[0];
    if (hasLeftovers(before)) {
      // Өмнөх (withTenant-аас гадуурх) ажлын үлдэгдэл энэ backend дээр байна: TEMP хүснэгт нь жинхэнэ хүснэгтийг
      // сүүдэрлэж болно. Ижил transaction дотор цэвэрлэж COMMIT хийнэ (PgBouncer transaction mode-д transaction-аас
      // гадуурх statement өөр backend-д очдог), fn-ийг ажиллуулахгүй.
      open = false;
      await client.query('CLOSE ALL; DISCARD TEMP; RESET ALL; RESET ROLE; COMMIT');
      throw new TenantContextViolationError();
    }
    const result = await fn(tx);
    open = false;
    const ctx = (await client.query<Leftovers & { role: string; tenant: string | null }>(extended(READ_CONTEXT_SQL)))
      .rows[0];
    if (ctx?.role !== options.appRole || ctx.tenant !== id || hasLeftovers(ctx)) {
      throw new TenantContextViolationError();
    }
    // Session түвшинд тохиргоо үлдээхгүй (fn шүүлтүүрийг тойрч session SET хийсэн ч) — simple protocol, нэг round trip.
    await client.query('RESET ALL; RESET ROLE; COMMIT');
    return result;
  } catch (err) {
    open = false;
    try {
      await client.query('ROLLBACK');
    } catch {
      // ROLLBACK бүтэлгүйтвэл холболтын төлөв тодорхойгүй — pool-д буцаахгүй, устгана.
      discard = true;
    }
    // Context зөрчигдсөн холболтыг дахин ашиглахгүй.
    if (err instanceof TenantContextViolationError) discard = true;
    throw err;
  } finally {
    open = false;
    client.off('error', onError);
    client.release(discard);
  }
}
