-- Хуваалцах холбоос (20270322000100): RLS, шалгалт, эрх, үйлдлийн бүртгэл, устгал.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;
CREATE FUNCTION pg_temp.expect_error(sql text, sqlstate_expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
  RAISE EXCEPTION 'FAIL %: алдаа гарах ёстой байсан (%)', label, sqlstate_expected;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE = 'P0001' OR SQLSTATE <> sqlstate_expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн % , гарсан % (%)', label, sqlstate_expected, SQLSTATE, SQLERRM;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;

\set A '''dd000000-0000-7000-8000-0000000000a1'''
\set B '''dd000000-0000-7000-8000-0000000000b1'''
\set UA '''dd000000-0000-7000-8000-000000000021'''
\set U1 '''dd000000-0000-7000-8000-000000000031'''
INSERT INTO tenants (id, name, unit_limit) VALUES (:A, 'Холбоос A', 10), (:B, 'Холбоос B', 10);
INSERT INTO roles (id, tenant_id, name) VALUES ('dd000000-0000-7000-8000-000000000011', :A, 'Диспетчер');
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access, status) VALUES (:UA, :A, 'a@shr.test', 'А', 'dd000000-0000-7000-8000-000000000011', 'all', 'active');
INSERT INTO units (id, tenant_id, name) VALUES (:U1, :A, 'Нэг'), ('dd000000-0000-7000-8000-000000000032', :B, 'Хоёр');

SELECT set_config('app.tenant_id', :A, true) \g /dev/null
SET LOCAL ROLE gps_app;
INSERT INTO share_links (id, tenant_id, unit_id, title, token_hash, created_by, expires_at)
  VALUES ('dd000000-0000-7000-8000-000000000051', :A, :U1, 'Ачаа', sha256('a'), :UA, now() + interval '1 day');
SELECT pg_temp.expect_error($$INSERT INTO share_links (tenant_id, title, token_hash, created_by, expires_at) VALUES ('dd000000-0000-7000-8000-0000000000a1', 'x', sha256('b'), 'dd000000-0000-7000-8000-000000000021', now() + interval '1 day')$$, '23514', 'машин, захиалгын аль нэг заавал');
SELECT pg_temp.expect_error($$INSERT INTO share_links (tenant_id, unit_id, title, token_hash, created_by, expires_at) VALUES ('dd000000-0000-7000-8000-0000000000a1', 'dd000000-0000-7000-8000-000000000031', 'x', sha256('c'), 'dd000000-0000-7000-8000-000000000021', now() + interval '32 days')$$, '23514', 'хугацаагүй шахам холбоос болохгүй');
SELECT pg_temp.expect_error($$INSERT INTO share_links (tenant_id, unit_id, title, token_hash, created_by, expires_at) VALUES ('dd000000-0000-7000-8000-0000000000a1', 'dd000000-0000-7000-8000-000000000032', 'x', sha256('d'), 'dd000000-0000-7000-8000-000000000021', now() + interval '1 day')$$, '23503', 'өөр байгууллагын машин');
SELECT pg_temp.expect_error($$INSERT INTO share_links (tenant_id, unit_id, title, token_hash, created_by, expires_at) VALUES ('dd000000-0000-7000-8000-0000000000b1', 'dd000000-0000-7000-8000-000000000032', 'x', sha256('e'), 'dd000000-0000-7000-8000-000000000021', now() + interval '1 day')$$, '42501', 'өөр байгууллагад бичихгүй');
SELECT pg_temp.expect_error($$UPDATE share_links SET expires_at = expires_at + interval '1 day'$$, '42501', 'хугацааг сунгахгүй');
SELECT pg_temp.expect_error($$DELETE FROM share_links$$, '42501', 'апп устгахгүй, цуцална');
UPDATE share_links SET opened_at = now();
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(concat_ws('|', action, object_name, changes -> 'unit_id' -> 'new' ->> 'name', changes ? 'token_hash'), ' ') FROM audit_log WHERE tenant_id = :A AND object_type = 'share_link'),
  'create|Ачаа|Нэг|f', 'үүсгэсэн бүртгэгдэнэ, нээсэн нь үгүй');
SET LOCAL ROLE gps_app;
UPDATE share_links SET revoked_at = now();
RESET ROLE;
-- Нэг transaction доторх өөрчлөлт нэг мөр болно.
SELECT pg_temp.expect_eq((SELECT string_agg(concat_ws('|', action, object_name, changes -> 'unit_id' -> 'new' ->> 'name', changes ? 'token_hash'), ' ') FROM audit_log WHERE tenant_id = :A AND object_type = 'share_link'),
  'delete|Ачаа|Нэг|f', 'цуцалсан бүртгэгдэнэ; hash бүртгэгдэхгүй');
SELECT set_config('app.tenant_id', :B, true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM share_links), '0', 'өөр байгууллагад харагдахгүй');
RESET ROLE;
SELECT pg_temp.expect_eq((array_position(app.tenant_purge_tables(), 'share_links') < array_position(app.tenant_purge_tables(), 'orders'))::text, 'true', 'байгууллагыг устгахад хамт устна');
ROLLBACK;
