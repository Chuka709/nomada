// Харилцагчийн API-ийн бүх controller-ийн замыг эх кодоос уншина: шинэ endpoint тестгүй үлдэхгүй (bola, modules).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export interface DeclaredRoute {
  /** src-ээс эхэлсэн файл. */
  file: string;
  method: string;
  /** `/v1/units/:unit_id` */
  path: string;
  /** `@NeedsModule('…')` */
  module: string | null;
  /** Жолоочийн realm-ийн token шаарддаг. */
  driver: boolean;
  /** `@AllowApiKey('…')` — түлхүүрт нээлттэй scope; үгүй бол хаалттай. */
  keyScope: string | null;
  /** `@SupportView()` — дэмжлэгийн харах горимд нээлттэй. */
  supportView: boolean;
  /** `@Public()` — нэвтрэлтгүй. */
  open: boolean;
}

/** src/**\/*.controller.ts (admin-аас бусад). */
export function declaredRoutes(): DeclaredRoute[] {
  const root = join(__dirname, '../../../src');
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'admin') walk(p);
      } else if (e.name.endsWith('.controller.ts')) files.push(p);
    }
  };
  walk(root);
  const fieldDefs = readFileSync(join(root, 'common/field-defs.controller.ts'), 'utf8');
  const out: DeclaredRoute[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const base = /@Controller\('([^']*)'\)/.exec(src)?.[1];
    if (base === undefined) continue;
    const module = /@NeedsModule\('([^']*)'\)/.exec(src)?.[1] ?? null;
    // Нэмэлт талбарын controller-ууд замаа эцэг классаас авна.
    const body = src.includes('extends FieldDefsController') ? fieldDefs : src;
    for (const m of body.matchAll(/@(Get|Post|Patch|Delete|Put)\((?:'([^']*)')?\)/g)) {
      const path = `/${[base, m[2] ?? ''].filter((s) => s !== '').join('/')}`;
      // Ижил method-ийн decorator-ууд: өмнөх, дараах дараалсан `@` мөрүүд.
      const before = /(?:(?<=^|\n)[ ]*@.*\n)*[ ]*$/.exec(body.slice(0, m.index).split('\n\n').at(-1) ?? '')?.[0] ?? '';
      const after = /^(?:.*\n)(?:[ ]*@.*\n)*/.exec(body.slice(m.index))?.[0] ?? '';
      out.push({
        file: relative(root, f),
        method: (m[1] ?? '').toUpperCase(),
        path,
        module,
        driver: src.includes('@ForDriver()'),
        keyScope: /@AllowApiKey\('([^']*)'[,)]/.exec(before + after)?.[1] ?? null,
        supportView: (before + after).includes('@SupportView()'),
        open: /@Public\(\)/.test(before + after) || /@Public\(\)\n(?:@.*\n)*(?:export )?class/.test(src),
      });
    }
  }
  return out;
}
