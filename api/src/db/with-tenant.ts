import type { Pool, PoolClient, QueryConfig, QueryResultRow } from 'pg';

// Санд хандах ганц хаалга (CLAUDE.md дүрэм 9, docs/14, docs/15 «PostgreSQL + RLS»).
//
// Transaction бүрт:
//   BEGIN
//   set_config('role', <app role>, true)          = SET LOCAL ROLE gps_app
//   set_config('app.tenant_id', <uuid>, true)     = SET LOCAL — app.current_tenant_id()-ийн эх сурвалж
//   set_config(statement_timeout | lock_timeout | idle_in_transaction_session_timeout, …, true)
//   … fn(tx) …
//   role, app.tenant_id өөрчлөгдөөгүйг шалгах → COMMIT  (өөрчлөгдсөн бол ROLLBACK + алдаа)
// `true` (is_local) тул бүгд transaction дуусахад арилна: PgBouncer transaction mode-д дараагийн
// клиент рүү дамжихгүй. Энгийн `SET` хориотой.
//
// Хамгаалалтын давхарга (security-auditor, PR #5):
//   1. Апп-ын login нь superuser биш, NOINHERIT gps_app-ийн гишүүн (assertSafeLoginRole, boot-д) —
//      RESET ROLE хийсэн ч ямар ч эрхгүй. Энэ бол гол баталгаа.
//   2. tx.query зөвхөн extended protocol — нэг дуудлагад нэг statement.
//   3. Session/transaction удирдах statement, set_config, session advisory lock-ийг явуулахаас өмнө татгалзана.
//   4. COMMIT-ийн өмнө role/tenant-ийг дахин уншина — 3-ыг тойрсон өөрчлөлтийг илрүүлж, fn-ий үр дүнг буцаахгүй.
// 3 нь текстэн шүүлтүүр тул төгс биш; 1, 2, 4 нь сангийн түвшний баталгаа.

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

// Эхний түлхүүр үгээр: transaction, session-ий тохиргоо, prepared statement, LISTEN, процедур.
const FORBIDDEN_START =
  /^(set|reset|begin|start|commit|rollback|end|abort|discard|prepare|execute|deallocate|listen|unlisten|do|call|load)\b/i;
// Хаана ч: тохиргоо өөрчлөх функц, session түвшний advisory lock (transaction дууссаны дараа үлддэг).
const FORBIDDEN_ANYWHERE = /\bset_config\b|\bpg_advisory_(?:un)?lock(?:_shared)?\b/i;
const LEADING_NOISE = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|\()*/;

export function assertAllowedStatement(text: string): void {
  const head = text.replace(LEADING_NOISE, '');
  if (FORBIDDEN_START.test(head) || FORBIDDEN_ANYWHERE.test(text)) throw new ForbiddenStatementError();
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

const SET_CONTEXT_SQL = `SELECT set_config('role', $1, true),
       set_config('app.tenant_id', $2, true),
       set_config('statement_timeout', $3, true),
       set_config('lock_timeout', $4, true),
       set_config('idle_in_transaction_session_timeout', $5, true)`;
const READ_CONTEXT_SQL = `SELECT current_user::text AS role, current_setting('app.tenant_id', true) AS tenant`;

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
    await client.query(
      extended(SET_CONTEXT_SQL, [
        options.appRole,
        id,
        `${options.statementTimeoutMs}ms`,
        `${options.lockTimeoutMs}ms`,
        `${options.idleInTxTimeoutMs}ms`,
      ]),
    );
    const result = await fn(tx);
    open = false;
    const ctx = (await client.query<{ role: string; tenant: string | null }>(extended(READ_CONTEXT_SQL))).rows[0];
    if (ctx?.role !== options.appRole || ctx.tenant !== id) throw new TenantContextViolationError();
    await client.query('COMMIT');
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
