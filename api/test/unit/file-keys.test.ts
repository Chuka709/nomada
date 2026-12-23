import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const API = join(__dirname, '../../src');
const SQL = readFileSync(join(__dirname, '../../../infra/backup/file-keys.sql'), 'utf8');

/** Кодод байгаа `t/${tenant}/…` түлхүүр бүр: хувьсагчийг `*` болгоно. */
function patterns(): string[] {
  const found = readdirSync(API, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .flatMap((f) => [...readFileSync(join(API, f), 'utf8').matchAll(/`t\/([^`]+)`/g)].map((m) => String(m[1]).replace(/\$\{[^}]*\}/g, '*')));
  return [...new Set(found)].sort();
}

describe('infra/backup/file-keys.sql', () => {
  it('файлын санд хадгалдаг зургийн төрөл бүрийг хамарна: эс бөгөөс сэргээсний дараах тулгалт дутуу', () => {
    const inSql = SQL.split('\n')
      .filter((l) => l.includes('SELECT '))
      .map((l) => l.replace(/^.*?SELECT /, '').replace(/ FROM .*$/, ''))
      .map((e) => e.split(' || ').map((x) => (x.startsWith("'") ? x.slice(1, -1) : '*')).join(''));
    expect(patterns().length).toBeGreaterThan(0);
    expect(inSql.sort()).toEqual(patterns());
  });
});
