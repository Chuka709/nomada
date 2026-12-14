-- Хэрэглэгч, үүрэг, unit ACL-ийн тест (docs/07 «Эрхийн загвар»). gps_app role-оор, бодит RLS-ийн эсрэг.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

-- Tenant A: бүлгийн мод «Үндэс» → «Дэд», тусдаа «Бусад». Tenant B: нэг бүлэг.
INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a1000000-0000-7000-8000-000000000001', 'ACL A', 10),
  ('b1000000-0000-7000-8000-000000000001', 'ACL B', 10);
INSERT INTO unit_groups (id, tenant_id, parent_id, name) VALUES
  ('a1000000-0000-7000-8000-0000000000a1', 'a1000000-0000-7000-8000-000000000001', NULL, 'Үндэс'),
  ('a1000000-0000-7000-8000-0000000000a2', 'a1000000-0000-7000-8000-000000000001',
   'a1000000-0000-7000-8000-0000000000a1', 'Дэд'),
  ('a1000000-0000-7000-8000-0000000000a3', 'a1000000-0000-7000-8000-000000000001', NULL, 'Бусад'),
  ('b1000000-0000-7000-8000-0000000000b1', 'b1000000-0000-7000-8000-000000000001', NULL, 'B бүлэг');
INSERT INTO units (id, tenant_id, name, status, deleted_at) VALUES
  ('a1000000-0000-7000-8000-000000000101', 'a1000000-0000-7000-8000-000000000001', 'үндэсийн', 'active', NULL),
  ('a1000000-0000-7000-8000-000000000102', 'a1000000-0000-7000-8000-000000000001', 'дэдийн', 'active', NULL),
  ('a1000000-0000-7000-8000-000000000103', 'a1000000-0000-7000-8000-000000000001', 'бусдын', 'active', NULL),
  ('a1000000-0000-7000-8000-000000000104', 'a1000000-0000-7000-8000-000000000001', 'устгасан', 'deleted', now()),
  ('a1000000-0000-7000-8000-000000000105', 'a1000000-0000-7000-8000-000000000001', 'бүлэггүй', 'active', NULL),
  ('b1000000-0000-7000-8000-000000000101', 'b1000000-0000-7000-8000-000000000001', 'B машин', 'active', NULL);
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000a1', 'a1000000-0000-7000-8000-000000000101'),
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000a2', 'a1000000-0000-7000-8000-000000000102'),
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000a2', 'a1000000-0000-7000-8000-000000000104'),
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000a3', 'a1000000-0000-7000-8000-000000000103'),
  ('b1000000-0000-7000-8000-000000000001', 'b1000000-0000-7000-8000-0000000000b1', 'b1000000-0000-7000-8000-000000000101');
INSERT INTO roles (id, tenant_id, builtin, name) VALUES
  ('a1000000-0000-7000-8000-000000000201', 'a1000000-0000-7000-8000-000000000001', 'owner', 'Эзэн'),
  ('a1000000-0000-7000-8000-000000000202', 'a1000000-0000-7000-8000-000000000001', 'viewer', 'Харагч'),
  ('b1000000-0000-7000-8000-000000000201', 'b1000000-0000-7000-8000-000000000001', 'owner', 'Эзэн');
INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-000000000201', 'positions.view'),
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-000000000201', 'users.manage'),
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-000000000202', 'positions.view'),
  ('b1000000-0000-7000-8000-000000000001', 'b1000000-0000-7000-8000-000000000201', 'positions.view');
INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id, unit_access, status) VALUES
  ('a1000000-0000-7000-8000-000000000301', 'a1000000-0000-7000-8000-000000000001', 'kc-owner',
   'owner@a.test', 'Эзэн', 'a1000000-0000-7000-8000-000000000201', 'all', 'active'),
  ('a1000000-0000-7000-8000-000000000302', 'a1000000-0000-7000-8000-000000000001', 'kc-viewer',
   'viewer@a.test', 'Харагч', 'a1000000-0000-7000-8000-000000000202', 'groups', 'active'),
  ('a1000000-0000-7000-8000-000000000303', 'a1000000-0000-7000-8000-000000000001', 'kc-off',
   'off@a.test', 'Идэвхгүй', 'a1000000-0000-7000-8000-000000000201', 'all', 'disabled'),
  ('a1000000-0000-7000-8000-000000000304', 'a1000000-0000-7000-8000-000000000001', NULL,
   'nogroup@a.test', 'Бүлэггүй', 'a1000000-0000-7000-8000-000000000202', 'groups', 'active'),
  -- Нэг Keycloak хэрэглэгч хоёр tenant-д (дилер) — tenant бүрт тусдаа мөр.
  ('b1000000-0000-7000-8000-000000000301', 'b1000000-0000-7000-8000-000000000001', 'kc-owner',
   'owner@a.test', 'B эзэн', 'b1000000-0000-7000-8000-000000000201', 'all', 'active');
INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-000000000302', 'a1000000-0000-7000-8000-0000000000a1');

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
GRANT EXECUTE ON FUNCTION pg_temp.expect_error(text, text, text), pg_temp.expect_eq(text, text, text) TO gps_app;

-- ===== tenant тавиагүй: юу ч харагдахгүй =====
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*) FROM users)::text, '0', 'tenant тавиагүй → users хоосон');
SELECT pg_temp.expect_eq(
  (SELECT count(*) FROM app.visible_unit_ids('a1000000-0000-7000-8000-000000000301'))::text, '0',
  'tenant тавиагүй → visible_unit_ids хоосон');

-- ===== tenant A =====
RESET ROLE;
SELECT set_config('app.tenant_id', 'a1000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*) FROM users)::text, '4', 'A зөвхөн өөрийн хэрэглэгчдийг харна');
SELECT pg_temp.expect_eq((SELECT count(*) FROM roles)::text, '2', 'A зөвхөн өөрийн үүргийг харна');
SELECT pg_temp.expect_eq((SELECT count(*) FROM role_permissions)::text, '3', 'A зөвхөн өөрийн үүргийн эрхийг харна');
SELECT pg_temp.expect_eq((SELECT count(*) FROM user_unit_groups)::text, '1', 'A зөвхөн өөрийн бүлгийн эрхийг харна');
SELECT pg_temp.expect_eq(
  (SELECT count(*) FROM role_permissions WHERE role_id = 'b1000000-0000-7000-8000-000000000201')::text, '0',
  'A, B-ийн үүргийн эрхийг id-аар олохгүй');
SELECT pg_temp.expect_eq(
  (SELECT string_agg(u.name, ',' ORDER BY u.name) FROM app.visible_unit_ids('a1000000-0000-7000-8000-000000000301') v
     JOIN units u ON u.id = v.unit_id),
  'бусдын,бүлэггүй,дэдийн,үндэсийн', 'all: бүх unit, устгасныг эс тооцно');
SELECT pg_temp.expect_eq(
  (SELECT string_agg(u.name, ',' ORDER BY u.name) FROM app.visible_unit_ids('a1000000-0000-7000-8000-000000000302') v
     JOIN units u ON u.id = v.unit_id),
  'дэдийн,үндэсийн', 'groups: олгосон бүлэг + дэд бүлэг, бусад бүлэг/устгасан биш');
SELECT pg_temp.expect_eq(
  (SELECT count(*) FROM app.visible_unit_ids('a1000000-0000-7000-8000-000000000303'))::text, '0',
  'идэвхгүй хэрэглэгч → юу ч харахгүй');
SELECT pg_temp.expect_eq(
  (SELECT count(*) FROM app.visible_unit_ids('a1000000-0000-7000-8000-000000000304'))::text, '0',
  'groups, бүлэг олгоогүй → юу ч харахгүй');
SELECT pg_temp.expect_eq(
  (SELECT count(*) FROM app.visible_unit_ids('b1000000-0000-7000-8000-000000000301'))::text, '0',
  'A-ийн context-оор B-ийн хэрэглэгчийн ID өгвөл хоосон');
SELECT pg_temp.expect_eq(
  (SELECT app.has_permission('a1000000-0000-7000-8000-000000000301', 'users.manage'))::text, 'true',
  'эзэн users.manage-тэй');
SELECT pg_temp.expect_eq(
  (SELECT app.has_permission('a1000000-0000-7000-8000-000000000302', 'users.manage'))::text, 'false',
  'харагч users.manage-гүй');
SELECT pg_temp.expect_eq(
  (SELECT app.has_permission('a1000000-0000-7000-8000-000000000303', 'positions.view'))::text, 'false',
  'идэвхгүй хэрэглэгч эрхгүй');
SELECT pg_temp.expect_eq(
  (SELECT app.has_permission('b1000000-0000-7000-8000-000000000301', 'positions.view'))::text, 'false',
  'A-ийн context-оор B-ийн хэрэглэгч эрхгүй');
SELECT pg_temp.expect_eq(
  (SELECT id::text FROM users WHERE idp_subject = 'kc-owner'), 'a1000000-0000-7000-8000-000000000301',
  'sub-аар хайхад зөвхөн тухайн tenant-ийн мөр');

SELECT pg_temp.expect_error(
  $$INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES
    ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-000000000202', 'root.everything')$$,
  '23514', 'каталогт байхгүй эрх татгалзагдана');
SELECT pg_temp.expect_error(
  $$INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES
    ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-000000000302',
     'b1000000-0000-7000-8000-0000000000b1')$$,
  '23503', 'A-ийн хэрэглэгчид B-ийн бүлэг олгохгүй (нийлмэл FK)');
SELECT pg_temp.expect_error(
  $$INSERT INTO users (tenant_id, email, display_name, role_id) VALUES
    ('a1000000-0000-7000-8000-000000000001', 'x@a.test', 'x', 'b1000000-0000-7000-8000-000000000201')$$,
  '23503', 'A-ийн хэрэглэгчид B-ийн үүрэг өгөхгүй (нийлмэл FK)');
SELECT pg_temp.expect_error(
  $$INSERT INTO users (tenant_id, email, display_name, role_id) VALUES
    ('b1000000-0000-7000-8000-000000000001', 'x@b.test', 'x', 'b1000000-0000-7000-8000-000000000201')$$,
  '42501', 'A, B-ийн нэрээр хэрэглэгч үүсгэхгүй (WITH CHECK)');
SELECT pg_temp.expect_error(
  $$INSERT INTO users (tenant_id, email, display_name, role_id) VALUES
    ('a1000000-0000-7000-8000-000000000001', 'Upper@A.test', 'x', 'a1000000-0000-7000-8000-000000000202')$$,
  '23514', 'и-мэйл жижиг үсгээр л');
SELECT pg_temp.expect_error(
  $$DELETE FROM roles WHERE id = 'a1000000-0000-7000-8000-000000000202'$$,
  '23503', 'ашиглагдаж буй үүргийг устгахгүй');
WITH x AS (UPDATE users SET unit_access = 'all' WHERE id = 'b1000000-0000-7000-8000-000000000301' RETURNING 1)
SELECT pg_temp.expect_eq((SELECT count(*) FROM x)::text, '0', 'A, B-ийн хэрэглэгчийн эрхийг өөрчлөхгүй');

ROLLBACK;
\echo 'users_acl: бүх шалгалт давлаа'
