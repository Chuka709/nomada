-- Дүрмийн ачаалал, хязгаар (20270222000100): тооцоо, tenant тусгаарлалт, ажилтны эрх. ROLLBACK. Ажиллуулах: make db-check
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
\set A 'ec000000-0000-7000-8000-000000000001'
\set B 'ec000000-0000-7000-8000-000000000002'
INSERT INTO tenants (id, name, unit_limit) VALUES (:'A', 'Ачаалал A', 100), (:'B', 'Ачаалал B', 100);
INSERT INTO units (id, tenant_id, name) SELECT ('ec000000-0000-7000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, :'A', 'М' || n FROM generate_series(1, 6) n;
UPDATE units SET status = 'deleted', deleted_at = now() WHERE id = 'ec000000-0000-7000-8000-000000000106';
INSERT INTO unit_groups (id, tenant_id, parent_id, name) VALUES
  ('ec000000-0000-7000-8000-0000000000a1', :'A', NULL, 'Эцэг'), ('ec000000-0000-7000-8000-0000000000a2', :'A', 'ec000000-0000-7000-8000-0000000000a1', 'Дэд');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) SELECT :'A', 'ec000000-0000-7000-8000-0000000000a2', ('ec000000-0000-7000-8000-00000000010' || n)::uuid
  FROM unnest(ARRAY[1, 2, 6]) n;
INSERT INTO geofences (id, tenant_id, name, kind, geometry, radius_m)
  SELECT ('ec000000-0000-7000-8000-000000001' || lpad(n::text, 3, '0'))::uuid, :'A', 'Г' || n, 'circle', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 100 FROM generate_series(1, 101) n;
INSERT INTO geofence_groups (id, tenant_id, name) VALUES ('ec000000-0000-7000-8000-0000000000b1', :'A', 'ГБ');
INSERT INTO geofence_group_members (tenant_id, group_id, geofence_id) SELECT :'A', 'ec000000-0000-7000-8000-0000000000b1', id FROM geofences WHERE tenant_id = :'A' AND name <> 'Г101';
INSERT INTO alert_rules (id, tenant_id, name, severity, enabled, match, conditions, min_duration_s, cooldown_s, all_units) VALUES
  ('ec000000-0000-7000-8000-000000000401', :'A', 'Бүгд', 'info', true, 'all', '[{"type":"speed","over_kmh":80}]', 0, 0, true),
  ('ec000000-0000-7000-8000-000000000402', :'A', 'Бүлэг, машин', 'info', true, 'all', '[{"type":"speed","over_kmh":80}]', 0, 0, false),
  ('ec000000-0000-7000-8000-000000000403', :'A', 'Геозон', 'info', true, 'all', '[{"type":"geofence","state":"inside"}]', 0, 0, false),
  ('ec000000-0000-7000-8000-000000000404', :'A', 'Унтраалттай', 'info', false, 'all', '[{"type":"speed","over_kmh":80}]', 0, 0, true);
INSERT INTO alert_rule_unit_groups (tenant_id, rule_id, group_id) VALUES (:'A', 'ec000000-0000-7000-8000-000000000402', 'ec000000-0000-7000-8000-0000000000a1');
INSERT INTO alert_rule_units (tenant_id, rule_id, unit_id) VALUES
  (:'A', 'ec000000-0000-7000-8000-000000000402', 'ec000000-0000-7000-8000-000000000102'), (:'A', 'ec000000-0000-7000-8000-000000000402', 'ec000000-0000-7000-8000-000000000103'),
  (:'A', 'ec000000-0000-7000-8000-000000000403', 'ec000000-0000-7000-8000-000000000101');
INSERT INTO alert_rule_geofence_groups (tenant_id, rule_id, group_id) VALUES (:'A', 'ec000000-0000-7000-8000-000000000403', 'ec000000-0000-7000-8000-0000000000b1');
CREATE FUNCTION pg_temp.costs(t uuid) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(right(rule_id::text, 1) || '=' || cost, ' ' ORDER BY rule_id) FROM app.alert_rule_costs(t) $$;

SELECT set_config('app.tenant_id', :'A', true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq(pg_temp.costs(:'A'), '1=5 2=3 3=2 4=5', 'бүгд, дэд бүлэг ба давхардал, 100 геозон, устгасан машин орохгүй');
SELECT pg_temp.expect_eq(app.alert_rule_limit(:'A')::text, '1000', 'цөөн машинд доод хязгаар');
SELECT pg_temp.expect_error($$SELECT * FROM app.alert_rule_load('ec000000-0000-7000-8000-000000000001')$$, '42501', 'апп админы функц дуудахгүй');
SELECT pg_temp.expect_error($$UPDATE tenants SET rule_cost_limit = 1$$, '42501', 'апп хязгаараа өөрчлөхгүй');
INSERT INTO alert_rule_geofences (tenant_id, rule_id, geofence_id) VALUES
  (:'A', 'ec000000-0000-7000-8000-000000000403', 'ec000000-0000-7000-8000-000000001101'), (:'A', 'ec000000-0000-7000-8000-000000000403', 'ec000000-0000-7000-8000-000000001001');
SELECT pg_temp.expect_eq(pg_temp.costs(:'A'), '1=5 2=3 3=3 4=5', '101 геозон, бүлэгтэй давхардсаныг нэг тоолно');
RESET ROLE;
SELECT set_config('app.tenant_id', :'B', true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq(coalesce(pg_temp.costs(:'A'), '-') || coalesce(app.alert_rule_limit(:'A')::text, '-'), '--', 'өөр байгууллагынх харагдахгүй');
RESET ROLE;
INSERT INTO units (tenant_id, name) SELECT :'B', 'Б' || n FROM generate_series(1, 60) n;
SELECT pg_temp.expect_eq(app.alert_rule_limit(:'B')::text, '1200', 'машин бүрд 20');

INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  ('ec000000-0000-7000-8000-000000000901', 'cost-fin', 'fin@cost.test', 'Ф', 'finance'),
  ('ec000000-0000-7000-8000-000000000902', 'cost-sup', 'sup@cost.test', 'Д', 'support');
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq((SELECT l::text FROM platform.tenant_rule_load('ec000000-0000-7000-8000-000000000902', :'A') l), '(11,1000,f,3)', 'дэмжлэг ачааллыг харна');
SELECT pg_temp.expect_error($$SELECT platform.set_tenant_rule_limit('ec000000-0000-7000-8000-000000000902', 'ec000000-0000-7000-8000-000000000001', 5, 'шалтгаан')$$, '42501', 'дэмжлэг өөрчлөхгүй');
SELECT pg_temp.expect_error($$SELECT platform.set_tenant_rule_limit('ec000000-0000-7000-8000-000000000901', 'ec000000-0000-7000-8000-000000000001', 5, ' ')$$, '22023', 'шалтгаан заавал');
SELECT pg_temp.expect_error($$SELECT platform.set_tenant_rule_limit('ec000000-0000-7000-8000-000000000901', 'ec000000-0000-7000-8000-000000000001', -1, 'шалтгаан')$$, '23514', 'сөрөг хязгаар');
SELECT pg_temp.expect_error($$SELECT * FROM platform.tenant_rule_load('ec000000-0000-7000-8000-000000000901', gen_random_uuid())$$, 'P0002', 'байхгүй харилцагч');
SELECT platform.set_tenant_rule_limit('ec000000-0000-7000-8000-000000000901', :'A', 5, 'шалтгаан') \g /dev/null
SELECT pg_temp.expect_eq((SELECT l::text FROM platform.tenant_rule_load('ec000000-0000-7000-8000-000000000901', :'A') l), '(11,5,t,3)', 'тусгай хязгаар');
SELECT platform.set_tenant_rule_limit('ec000000-0000-7000-8000-000000000901', :'A', NULL, 'буцаав') \g /dev/null
SELECT pg_temp.expect_eq((SELECT l::text FROM platform.tenant_rule_load('ec000000-0000-7000-8000-000000000901', :'A') l), '(11,1000,f,3)', 'үндсэн рүү буцаана');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(coalesce(after ->> 'rule_cost_limit', '-'), ',' ORDER BY id) FROM platform.audit_log WHERE tenant_id = :'A' AND action = 'tenant.rule_limit'), '5,-', 'бүртгэлд');
ROLLBACK;
