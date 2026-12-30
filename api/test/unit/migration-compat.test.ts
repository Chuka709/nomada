import { loadModule } from 'libpg-query';
import { beforeAll, describe, expect, it } from 'vitest';
import { check, checkClickHouse } from '../../scripts/migration-compat';

const up = (sql: string): string => `-- migrate:up\n${sql}\n-- migrate:down\nDROP TABLE app.whatever;\n`;
const found = (sql: string): string[] => check(up(sql)).map((f) => `${f.rule} ${f.target}`);

describe('migration-compat', () => {
  beforeAll(async () => {
    await loadModule();
  });

  it.each([
    ['ALTER TABLE units DROP COLUMN name;', 'drop-column units.name'],
    ['DROP TABLE units;', 'drop-object units'],
    ['DROP FUNCTION app.price_on(uuid, text);', 'drop-object price_on'],
    ['ALTER TABLE units RENAME COLUMN name TO title;', 'rename units'],
    ['ALTER TABLE units RENAME TO vehicles;', 'rename units'],
    ['ALTER TABLE units ALTER COLUMN name TYPE integer USING 1;', 'column-type units.name'],
    ['ALTER TABLE units ALTER COLUMN name SET NOT NULL;', 'not-null units.name'],
    ['ALTER TABLE units ADD COLUMN vin text NOT NULL;', 'not-null units.vin'],
    ['ALTER TABLE units ADD CONSTRAINT short CHECK (length(name) < 9);', 'constraint units.short'],
    ['CREATE UNIQUE INDEX CONCURRENTLY u ON units (name);', 'constraint units.u'],
    ['CREATE INDEX i ON units (name);', 'index-lock units.i'],
    ['REVOKE SELECT ON units FROM gps_app;', 'revoke units'],
    ["DO $$ BEGIN EXECUTE 'ALTER TABLE units RENAME TO v'; END $$;", 'dynamic-sql DO'],
  ])('%s', (sql, expected) => {
    expect(found(sql)).toEqual([expected]);
  });

  it.each([
    'ALTER TABLE units ADD COLUMN vin text;',
    "ALTER TABLE units ADD COLUMN vin text NOT NULL DEFAULT '';",
    'ALTER TABLE units ALTER COLUMN name DROP NOT NULL;',
    'CREATE INDEX CONCURRENTLY i ON units (name);',
    // Шинэ объект: хуучин код мэдэхгүй.
    'CREATE TABLE tags (id uuid); ALTER TABLE tags ALTER COLUMN id SET NOT NULL; CREATE INDEX i ON tags (id);',
    // Шинэ багана NULL үлдэнэ.
    'ALTER TABLE units ADD COLUMN vin text, ADD CONSTRAINT vin CHECK (length(vin) = 17);',
    'ALTER TABLE units ADD COLUMN tag_id uuid; ALTER TABLE units ADD CONSTRAINT t FOREIGN KEY (tenant_id, tag_id) REFERENCES tags (tenant_id, id);',
    // Сольж байгаа.
    'ALTER TABLE units DROP CONSTRAINT kind; ALTER TABLE units ADD CONSTRAINT kind CHECK (length(name) < 99);',
    'DROP FUNCTION app.f(uuid); CREATE FUNCTION app.f(uuid) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    'DROP TRIGGER t ON units; DROP POLICY p ON units; DROP INDEX i;',
    'REVOKE EXECUTE ON FUNCTION app.f(uuid) FROM PUBLIC;',
    "DO $$ BEGIN EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', 'f'); END $$;",
  ])('зөвшөөрнө: %s', (sql) => {
    expect(found(sql)).toEqual([]);
  });

  it('шалтгаантай бичсэн дүрмийг л зөвшөөрнө', () => {
    const sql = 'ALTER TABLE units DROP COLUMN name, ALTER COLUMN vin SET NOT NULL;';
    expect(found(`-- compat: drop-column 1.4-өөс хойш ашиглаагүй\n${sql}`)).toEqual(['not-null units.vin']);
    expect(found(`-- compat: drop-column\n${sql}`)).toHaveLength(2);
  });

  it('ClickHouse', () => {
    const sql = `-- DROP TABLE тайлбар
ALTER TABLE gps.positions DROP COLUMN IF EXISTS speed;
ALTER TABLE gps.positions MODIFY COLUMN speed Float64;
ALTER TABLE gps.positions ADD COLUMN heading UInt16 DEFAULT 0;`;
    expect(checkClickHouse(up(sql)).map((f) => f.rule)).toEqual(['drop-column', 'column-type']);
  });
});
