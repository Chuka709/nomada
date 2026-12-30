// Шинэ migration ажиллаж буй хуучин хувилбарын кодыг эвдэх эсэхийг SQL-ээс нь шалгана (ADR-0040).
//   pnpm migration-compat [<base ref>]   — base-ээс хойш нэмэгдсэн migration (анхдагч origin/main)
//   pnpm migration-compat --all          — бүх migration (тайлан)
// Contract алхам бол migration-д шалтгааныг бичнэ:  -- compat: <дүрэм> <шалтгаан>
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadModule, parseSync } from 'libpg-query';

export const RULES = {
  'drop-object': 'хуучин код ашиглаж байж болох объектыг устгаж байна',
  'drop-column': 'хуучин код уншиж, бичиж байж болох баганыг устгаж байна',
  rename: 'хуучин код хуучин нэрээр нь хандана',
  'column-type': 'баганын төрөл өөрчлөгдвөл хуучин код уншиж, бичиж чадахгүй, хүснэгт бүхэлдээ түгжигдэнэ',
  'not-null': 'хуучин код энэ баганыг бөглөхгүй тул бичилт нь татгалзагдана',
  constraint: 'хуучин кодын бичдэг утгыг шинэ хязгаарлалт татгалзаж болно',
  revoke: 'хуучин код ашиглаж буй эрхээ алдана',
  'index-lock': 'индекс үүсэх хугацаанд бичилт зогсоно: CONCURRENTLY (migrate:up transaction:false)',
  'dynamic-sql': 'DO блок доторх өөрчлөлтийг шалгагч уншиж чадахгүй',
  edited: 'ажилласан migration дахин ажиллахгүй: шинэ файл нэмнэ',
} as const;
export type Rule = keyof typeof RULES;
export interface Finding {
  rule: Rule;
  target: string;
}

type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
const node = (v: unknown): Node => (isNode(v) ? v : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** `a.b` нэр: List, TypeName, ObjectWithArgs, RangeVar аль ч хэлбэрээс. Схемийг хасна. */
function lastName(v: unknown): string {
  const n = node(v);
  if ('RangeVar' in n) return lastName(n['RangeVar']);
  if ('relname' in n) return text(n['relname']);
  if ('String' in n) return text(node(n['String'])['sval']);
  if ('ObjectWithArgs' in n) return lastName(list(node(n['ObjectWithArgs'])['objname']).at(-1));
  if ('TypeName' in n) return lastName(list(node(n['TypeName'])['names']).at(-1));
  if ('List' in n) return list(node(n['List'])['items']).map(lastName).slice(-2).join('.');
  return '';
}

/** Trigger, policy (`хүснэгт.нэр`) дотоод дүрэм: хуучин код нэрээр нь дууддаггүй. */
const INTERNAL = new Set(['OBJECT_TRIGGER', 'OBJECT_POLICY', 'OBJECT_RULE', 'OBJECT_INDEX']);
const RISKY_TEXT = /\b(DROP\s+(TABLE|VIEW|FUNCTION|COLUMN|TYPE)|RENAME|SET\s+NOT\s+NULL|ADD\s+CONSTRAINT|REVOKE\b(?!.*\bFROM\s+PUBLIC))\b/i;

function columnRule(def: Node): Rule | undefined {
  const kinds = list(def['constraints']).map((c) => text(node(node(c)['Constraint'])['contype']));
  const filled = kinds.some((k) => ['CONSTR_DEFAULT', 'CONSTR_GENERATED', 'CONSTR_IDENTITY'].includes(k));
  if (kinds.some((k) => k === 'CONSTR_NOTNULL' || k === 'CONSTR_PRIMARY') && !filled) return 'not-null';
  return undefined;
}

/** Илэрхийлэлд орсон баганууд. */
function columns(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(columns);
  if (!isNode(v)) return [];
  if ('ColumnRef' in v) return [lastName(list(node(v['ColumnRef'])['fields']).at(-1))];
  return Object.values(v).flatMap(columns);
}

/** Хуучин код шинэ баганыг NULL үлдээдэг: түүнийг оролцуулсан FK, UNIQUE, зөвхөн түүнийг шалгах CHECK саад болохгүй. */
function onlyNewColumns(con: Node, added: ReadonlySet<string>): boolean {
  if (con['contype'] === 'CONSTR_CHECK') {
    const used = columns(con['raw_expr']);
    return used.length > 0 && used.every((c) => added.has(c));
  }
  return [...list(con['fk_attrs']), ...list(con['keys'])].some((c) => added.has(lastName(c)));
}

function alterTable(stmt: Node, table: string, dropped: ReadonlySet<string>, added: ReadonlySet<string>): Finding[] {
  const out: Finding[] = [];
  for (const raw of list(stmt['cmds'])) {
    const cmd = node(node(raw)['AlterTableCmd']);
    const name = text(cmd['name']);
    const target = name ? `${table}.${name}` : table;
    switch (cmd['subtype']) {
      case 'AT_DropColumn':
        out.push({ rule: 'drop-column', target });
        break;
      case 'AT_AlterColumnType':
        out.push({ rule: 'column-type', target });
        break;
      case 'AT_SetNotNull':
        out.push({ rule: 'not-null', target });
        break;
      case 'AT_AddColumn': {
        const def = node(node(cmd['def'])['ColumnDef']);
        const rule = columnRule(def);
        if (rule) out.push({ rule, target: `${table}.${text(def['colname'])}` });
        break;
      }
      case 'AT_AddConstraint': {
        const def = node(node(cmd['def'])['Constraint']);
        const con = text(def['conname']);
        if (onlyNewColumns(def, new Set([...added].flatMap((c) => (c.startsWith(`${table}.`) ? [c.slice(table.length + 1)] : []))))) break;
        // Ижил нэртэйг нь сольж байгаа (жагсаалт өргөтгөх): хуучин кодын тест шалгана.
        if (!dropped.has(`${table}.${con}`)) out.push({ rule: 'constraint', target: `${table}.${con}` });
        break;
      }
      default:
    }
  }
  return out;
}

/** `sql` — migration файл бүтнээр. Зөвшөөрсөн (`-- compat:`) дүрмийг хасаж буцаана. */
export function check(sql: string): Finding[] {
  const up = (sql.split(/^-- migrate:up.*$/m)[1] ?? '').split(/^-- migrate:down.*$/m)[0] ?? '';
  const stmts = list(node(parseSync(up))['stmts']).map((s) => Object.entries(node(node(s)['stmt']))[0]);

  const created = new Set<string>();
  const functions = new Set<string>();
  const droppedConstraints = new Set<string>();
  const addedColumns = new Set<string>();
  for (const [kind, body] of stmts.filter((s) => s !== undefined)) {
    const n = node(body);
    if (kind === 'CreateStmt') created.add(lastName(n['relation']));
    if (kind === 'CreateTableAsStmt') created.add(lastName(node(n['into'])['rel']));
    if (kind === 'ViewStmt') created.add(lastName(n['view']));
    if (kind === 'CreateFunctionStmt') functions.add(lastName(list(n['funcname']).at(-1)));
    if (kind === 'AlterTableStmt') {
      for (const c of list(n['cmds'])) {
        const cmd = node(node(c)['AlterTableCmd']);
        const table = lastName(n['relation']);
        if (cmd['subtype'] === 'AT_DropConstraint') droppedConstraints.add(`${table}.${text(cmd['name'])}`);
        if (cmd['subtype'] === 'AT_AddColumn') {
          addedColumns.add(`${table}.${text(node(node(cmd['def'])['ColumnDef'])['colname'])}`);
        }
      }
    }
  }

  const found: Finding[] = [];
  for (const [kind, body] of stmts.filter((s) => s !== undefined)) {
    const n = node(body);
    switch (kind) {
      case 'DropStmt':
        if (INTERNAL.has(text(n['removeType']))) break;
        for (const o of list(n['objects'])) {
          const name = lastName(o);
          const short = name.split('.').at(-1) ?? name;
          if (!functions.has(short) && !created.has(short)) found.push({ rule: 'drop-object', target: name });
        }
        break;
      case 'RenameStmt':
        if (!INTERNAL.has(text(n['renameType'])) && n['renameType'] !== 'OBJECT_TABCONSTRAINT') {
          found.push({ rule: 'rename', target: lastName(n['relation']) || lastName(n['object']) });
        }
        break;
      case 'AlterTableStmt': {
        const table = lastName(n['relation']);
        if (!created.has(table)) found.push(...alterTable(n, table, droppedConstraints, addedColumns));
        break;
      }
      case 'IndexStmt': {
        const table = lastName(n['relation']);
        if (created.has(table)) break;
        const keys = list(n['indexParams']).map((p) => text(node(node(p)['IndexElem'])['name']));
        if (n['unique'] === true && !keys.some((k) => addedColumns.has(`${table}.${k}`))) found.push({ rule: 'constraint', target: `${table}.${text(n['idxname'])}` });
        if (n['concurrent'] !== true) found.push({ rule: 'index-lock', target: `${table}.${text(n['idxname'])}` });
        break;
      }
      case 'GrantStmt': {
        if (n['is_grant'] === true) break;
        const roles = list(n['grantees']).map((g) => node(node(g)['RoleSpec']));
        if (roles.every((r) => r['roletype'] === 'ROLESPEC_PUBLIC') || n['objtype'] === 'OBJECT_SCHEMA') break;
        for (const o of list(n['objects'])) {
          const name = lastName(o);
          if (!created.has(name) && !functions.has(name)) found.push({ rule: 'revoke', target: name });
        }
        break;
      }
      case 'DoStmt':
        if (RISKY_TEXT.test(JSON.stringify(n['args']))) found.push({ rule: 'dynamic-sql', target: 'DO' });
        break;
      default:
    }
  }
  return allowed(up, found);
}

/** ClickHouse: libpg-query уншихгүй тул үйлдлийг текстээр нь хайна. */
export function checkClickHouse(sql: string): Finding[] {
  const up = (sql.split(/^-- migrate:up.*$/m)[1] ?? '').split(/^-- migrate:down.*$/m)[0] ?? '';
  const code = up.replace(/--.*$/gm, '');
  const rules: [Rule, RegExp][] = [
    ['drop-object', /\bDROP\s+(?:TABLE|VIEW|DICTIONARY)\s+(?:IF\s+EXISTS\s+)?(\S+)/gi],
    ['drop-column', /\bDROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?(\S+)/gi],
    ['rename', /\bRENAME\s+(?:TABLE|COLUMN|TO)\s+(\S+)/gi],
    ['column-type', /\b(?:MODIFY|ALTER)\s+COLUMN\s+(\S+)/gi],
  ];
  return allowed(
    up,
    rules.flatMap(([rule, re]) => [...code.matchAll(re)].map((m) => ({ rule, target: m[1] ?? '' }))),
  );
}

function allowed(up: string, found: Finding[]): Finding[] {
  const ok = new Set([...up.matchAll(/^-- compat: ([a-z-]+)[ \t]+(\S.{9,})$/gm)].map((m) => m[1]));
  return found.filter((f) => !ok.has(f.rule));
}

const DIRS = ['db/postgres/migrations', 'db/clickhouse/migrations'];

/** Base-ээс хойшхи өөрчлөлт: шинэ файл ба засагдсан, устсан хуучин файл. */
function changed(root: string, base: string): { added: string[]; edited: string[] } {
  const diff = execFileSync('git', ['diff', '--name-status', '--no-renames', `${base}...HEAD`, '--', ...DIRS], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
  });
  const rows = diff.split('\n').flatMap((l) => {
    const [status, file] = l.split('\t');
    return status && file?.endsWith('.sql') ? [{ status, file }] : [];
  });
  return {
    added: rows.filter((r) => r.status === 'A').map((r) => r.file),
    edited: rows.filter((r) => r.status !== 'A').map((r) => r.file),
  };
}

async function main(arg = 'origin/main'): Promise<number> {
  await loadModule();
  const root = resolve(__dirname, '../..');
  const { added, edited } =
    arg === '--all'
      ? { added: DIRS.flatMap((d) => readdirSync(resolve(root, d)).sort().map((f) => `${d}/${f}`)), edited: [] }
      : changed(root, arg);
  let bad = 0;
  const report = (file: string, f: Finding): void => {
    bad++;
    console.log(`${file}\n  [${f.rule}] ${f.target}: ${RULES[f.rule]}`);
  };
  for (const file of edited) report(file, { rule: 'edited', target: 'файл' });
  for (const file of added) {
    const sql = readFileSync(resolve(root, file), 'utf8');
    for (const f of file.includes('clickhouse') ? checkClickHouse(sql) : check(sql)) report(file, f);
  }
  console.log(`${added.length} шинэ migration, ${bad} асуудал`);
  if (bad) console.log('Заавар: db/README.md «Хуучин хувилбартай нийцэх»');
  return bad ? 1 : 0;
}

if (require.main === module) {
  main(process.argv[2]).then(
    (code) => (process.exitCode = code),
    (err: unknown) => {
      console.error(err);
      process.exitCode = 2;
    },
  );
}
