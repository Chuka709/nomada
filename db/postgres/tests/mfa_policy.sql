-- Хоёр шатлалт нэвтрэлтийн бодлого (20270306000100): баганын эрх, бүртгэл, утсаа гээсэн эзнийг сэргээх.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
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

INSERT INTO platform.staff (id, idp_subject, email, display_name, role, status) VALUES
  ('cc000000-0000-7000-8000-000000000001', 'mf-super', 'super@mf.test', 'Супер', 'super_admin', 'active'),
  ('cc000000-0000-7000-8000-000000000002', 'mf-support', 'sup@mf.test', 'Дэмжлэг', 'support', 'active');
INSERT INTO tenants (id, name, unit_limit) VALUES ('cc000000-0000-7000-8000-0000000000a1', 'MF', 10), ('cc000000-0000-7000-8000-0000000000b1', 'MF өөр', 10);
INSERT INTO roles (id, tenant_id, builtin, name) VALUES
  ('cc000000-0000-7000-8000-000000000011', 'cc000000-0000-7000-8000-0000000000a1', 'owner', 'Эзэн'),
  ('cc000000-0000-7000-8000-000000000012', 'cc000000-0000-7000-8000-0000000000a1', 'viewer', 'Харагч');
INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id, unit_access) VALUES
  ('cc000000-0000-7000-8000-000000000021', 'cc000000-0000-7000-8000-0000000000a1', 'mf-owner', 'o@mf.test', 'Болд', 'cc000000-0000-7000-8000-000000000011', 'all'),
  ('cc000000-0000-7000-8000-000000000022', 'cc000000-0000-7000-8000-0000000000a1', 'mf-viewer', 'v@mf.test', 'Сараа', 'cc000000-0000-7000-8000-000000000012', 'all');

INSERT INTO user_sessions (tenant_id, user_id, session_id)
  SELECT tenant_id, id, 'mf-' || idp_subject FROM users WHERE tenant_id = 'cc000000-0000-7000-8000-0000000000a1';
INSERT INTO user_devices (tenant_id, user_id, device_hash) SELECT tenant_id, id, sha256(idp_subject::bytea) FROM users WHERE tenant_id = 'cc000000-0000-7000-8000-0000000000a1';
INSERT INTO user_push_devices (tenant_id, user_id, endpoint, p256dh, auth)
  SELECT tenant_id, id, 'https://push.test/' || idp_subject, decode('04' || repeat('00', 64), 'hex'), decode(repeat('00', 16), 'hex') FROM users WHERE tenant_id = 'cc000000-0000-7000-8000-0000000000a1';
SELECT set_config('app.tenant_id', 'cc000000-0000-7000-8000-0000000000a1', true) \g /dev/null
SET LOCAL ROLE gps_app;
UPDATE tenants SET mfa_everyone = true;
SELECT pg_temp.expect_error('UPDATE tenants SET unit_limit = 999', '42501', 'аппад зөвхөн бодлогын багана');
SELECT pg_temp.expect_error($$SELECT platform.reset_owner_mfa(NULL, NULL, '', '')$$, '42501', 'апп эзнийг сэргээхгүй');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(name || ':' || mfa_everyone, ',' ORDER BY name) FROM tenants WHERE name LIKE 'MF%'),
  'MF:true,MF өөр:false', 'өөр байгууллагад хүрэхгүй');
SELECT pg_temp.expect_eq((SELECT (changes -> 'mfa_everyone' ->> 'new') FROM audit_log WHERE tenant_id = 'cc000000-0000-7000-8000-0000000000a1'
  AND object_type = 'tenant' ORDER BY id DESC LIMIT 1), 'true', 'бодлогын өөрчлөлт бүртгэлд');

CREATE FUNCTION pg_temp.reset(p_staff text, p_email text, p_reason text DEFAULT 'утсаа гээсэн', p_tenant text DEFAULT 'a1') RETURNS text
  LANGUAGE sql AS $$ SELECT platform.reset_owner_mfa(('cc000000-0000-7000-8000-00000000000' || p_staff)::uuid,
    ('cc000000-0000-7000-8000-0000000000' || p_tenant)::uuid, p_email, p_reason) $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO gps_platform;
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT pg_temp.reset('2', 'o@mf.test')$$, '42501', 'дэмжлэг сэргээхгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.reset('1', 'o@mf.test', ' ')$$, '22023', 'шалтгаангүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.reset('1', 'v@mf.test')$$, 'P0002', 'эзэн биш хүнийг байгууллага өөрөө');
SELECT pg_temp.expect_error($$SELECT pg_temp.reset('1', 'o@mf.test', p_tenant => 'b1')$$, 'P0002', 'өөр байгууллагаар');
SELECT pg_temp.expect_eq(pg_temp.reset('1', 'o@mf.test'), 'mf-owner', 'Keycloak-ийн id');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(session_id || ':' || (revoked_at IS NOT NULL), ',' ORDER BY session_id) FROM user_sessions
  WHERE tenant_id = 'cc000000-0000-7000-8000-0000000000a1'), 'mf-mf-owner:true,mf-mf-viewer:false', 'зөвхөн эзний session цуцлагдана');
SELECT pg_temp.expect_eq((SELECT string_agg(endpoint, ',') FROM user_push_devices WHERE tenant_id = 'cc000000-0000-7000-8000-0000000000a1'), 'https://push.test/mf-viewer',
  'гээсэн утсанд мэдэгдэл очихгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM user_devices WHERE tenant_id = 'cc000000-0000-7000-8000-0000000000a1'), '1', 'гээсэн төхөөрөмж танил биш');
SELECT pg_temp.expect_eq((SELECT concat_ws('|', actor_kind, actor_name, object_name, changes -> 'mfa_reset' ->> 'new') FROM audit_log
  WHERE tenant_id = 'cc000000-0000-7000-8000-0000000000a1' AND changes ? 'mfa_reset'), 'support|Супер|Болд|утсаа гээсэн', 'байгууллагын бүртгэлд');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.audit_log WHERE action = 'tenant.reset_owner_mfa'
  AND tenant_id = 'cc000000-0000-7000-8000-0000000000a1' AND reason = 'утсаа гээсэн'), '1', 'платформын бүртгэлд');
ROLLBACK;
