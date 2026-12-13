import type { Pool, PoolClient, QueryConfig, QueryResultRow } from 'pg';

// Санд хандах ганц хаалга (CLAUDE.md дүрэм 9, docs/14, docs/15 «PostgreSQL + RLS»).
//
// Transaction бүрт:
//   BEGIN
//   set_config('role', <app role>, true)          = SET LOCAL ROLE gps_app
//   set_config('app.tenant_id', <uuid>, true)     = SET LOCAL — app.current_tenant_id()-ийн эх сурвалж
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
//   3. Текстэн шүүлтүүр: зөвхөн SELECT/INSERT/UPDATE/DELETE/WITH/VALUES-ээр эхэлнэ (allowlist); `;`, `/*`,
//      set_config, динамик SQL гүйцэтгэдэг функц (query_to_xml…, ts_stat, ts_rewrite), U&"…" identifier,
//      session advisory lock, large object функц хориотой.
//   4. Эхэнд ба COMMIT-ийн өмнө context, TEMP объект, holdable cursor-ийг шалгана; COMMIT-ийн өмнө RESET ALL.
//   5. Сангийн түвшин (ADR-0008): gps_app set_config, session advisory lock, large object функцийг дуудаж, TEMP
//      объект үүсгэж чадахгүй. set_config-ийг login (gps_session-ээр) SET_CONTEXT_SQL-д дуудна — нэг SELECT доторх
//      функцийн эрхийг executor эхлэхэд, role солихоос өмнө шалгадаг.
//      ХЯЗГААР: функцийн эрх SET/RESET/DO командыг хаадаггүй — тэдгээрийг зөвхөн 3 (allowlist) хаана.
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
  constructor() {
    super('withTenant: session/transaction-ийг удирдах statement хориотой');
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

// ALLOWLIST (security-auditor, PR #8 №1): зөвхөн DML-ээр эхэлнэ. Хориглосон жагсаалт (denylist) тойрогддог байсан:
// эхэнд `;` (хоосон statement-ийг PostgreSQL алгасдаг), давхар `/* /* */ */` comment (PostgreSQL-д nested).
const ALLOWED_START = /^(?:select|insert|update|delete|with|values)\b/i;
// Эхний түлхүүр үгийн өмнө зөвхөн хоосон зай, `--` мөрийн comment, `(`. Ойлгомжгүй бүхнийг татгалзана (fail closed).
const LEADING_NOISE = /^(?:\s+|--[^\n]*(?:\n|$)|\()*/;
// Хаана ч: `;` (хоёр дахь statement), `/*` (nested comment-оор нуух), тохиргоо өөрчлөх функц; SQL текстийг гүйцэтгэдэг
// функц (шүүлтүүрийг string залгаж тойрох зам); U&"…" identifier (нэрийг нууж бичих); session түвшний advisory lock
// (transaction-ий дараа үлддэг); large object (RLS-гүй, бүх tenant нэг gps_app тул хооронд нь харагдана).
const FORBIDDEN_ANYWHERE =
  /;|\/\*|\bset_config\b|\bquery_to_xml\w*|\bts_stat\b|\bts_rewrite\b|\bu&"|\bpg_(?:try_)?advisory_(?:un)?lock(?:_shared|_all)?\b|\blo_\w+|\blo(?:read|write)\b/i;

export function assertAllowedStatement(text: string): void {
  const head = text.replace(LEADING_NOISE, '');
  if (!ALLOWED_START.test(head) || FORBIDDEN_ANYWHERE.test(text)) throw new ForbiddenStatementError();
}

export interface WithTenantOptions {
  appRole: string;
  statementTimeoutMs: number;
  lockTimeoutMs: number;
  idleInTxTimeoutMs: number;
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
  const client: PoolClient = await pool.connect();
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

  let discard = false;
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
    client.release(discard);
  }
}
