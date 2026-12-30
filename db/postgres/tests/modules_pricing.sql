-- Модуль ба үнэ (20270122000100): төлөв, үнэ, гэрээний үнэ, хүсэлт, сарын бүртгэл, арын ажлын хаалт, эрх.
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


INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  ('cd000000-0000-7000-8000-000000000001', 'mp-super', 'super@mp.test', 'Супер', 'super_admin'),
  ('cd000000-0000-7000-8000-000000000002', 'mp-finance', 'fin@mp.test', 'Санхүү', 'finance'),
  ('cd000000-0000-7000-8000-000000000003', 'mp-support', 'sup@mp.test', 'Дэмжлэг', 'support'),
  ('cd000000-0000-7000-8000-000000000004', 'mp-inst', 'inst@mp.test', 'Суурилуулагч', 'installer');
\set A '''cd000000-0000-7000-8000-0000000000a1'''
\set B '''cd000000-0000-7000-8000-0000000000b1'''
\set FIN '''cd000000-0000-7000-8000-000000000002'''
DELETE FROM app.price_list;
INSERT INTO tenants (id, name, unit_limit, timezone) VALUES (:A, 'MP A', 10, 'Asia/Hovd'), (:B, 'MP B', 10, 'Asia/Hovd');
INSERT INTO units (id, tenant_id, name) VALUES ('cd000000-0000-7000-8000-0000000001a1', :A, 'U1'), ('cd000000-0000-7000-8000-0000000002a1', :A, 'U2');
INSERT INTO roles (id, tenant_id, name) VALUES ('cd000000-0000-7000-8000-0000000000f1', :A, 'Эзэн');
INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id, unit_access) VALUES
  ('cd000000-0000-7000-8000-0000000000e1', :A, 'mp-owner', 'owner@mp.test', 'Эзэн', 'cd000000-0000-7000-8000-0000000000f1', 'all');
CREATE FUNCTION pg_temp.mon(n integer) RETURNS date LANGUAGE sql AS $$
  SELECT (date_trunc('month', now() AT TIME ZONE 'Asia/Hovd') + make_interval(months => n))::date $$;
CREATE FUNCTION pg_temp.billed(p_month integer) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(module::text, ',' ORDER BY module::text), '') FROM public.billing_module_months
   WHERE tenant_id = 'cd000000-0000-7000-8000-0000000000a1' AND month = pg_temp.mon(p_month) $$;
CREATE FUNCTION pg_temp.price(p_item text, p_month integer) RETURNS text LANGUAGE sql AS $$
  SELECT basis || ' ' || amount || CASE WHEN contract THEN ' гэрээ' ELSE '' END
    FROM app.price_on('cd000000-0000-7000-8000-0000000000a1', p_item, pg_temp.mon(p_month)) $$;

SELECT pg_temp.expect_eq(pg_temp.billed(0), 'alerts,commands,delivery,integration,reports', 'шинэ байгууллага бүх модультай, сар бичигдсэн');

-- ---------- Үнэ ----------
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT platform.set_price('cd000000-0000-7000-8000-000000000003', 'unit', 'unit', 1, '2030-01-01', 'туршилт')$$, '42501', 'support үнэ тогтоохгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.list_prices('cd000000-0000-7000-8000-000000000004')$$, '42501', 'installer үнэ харахгүй');
SELECT pg_temp.expect_error($$SELECT platform.set_price('cd000000-0000-7000-8000-000000000002', 'unit', 'unit', 1, '2030-01-01', '')$$, '22023', 'шалтгаан заавал');
RESET ROLE;
SELECT platform.set_price(:FIN, 'unit', 'unit', 20000, pg_temp.mon(0), 'анхны үнэ');
SELECT platform.set_price(:FIN, 'reports', 'unit', 2000, pg_temp.mon(0), 'анхны үнэ');
SELECT platform.set_price(:FIN, 'integration', 'tenant', 100000, pg_temp.mon(0), 'анхны үнэ');
SELECT pg_temp.expect_error(format($$SELECT platform.set_price('cd000000-0000-7000-8000-000000000002', 'unit', 'unit', 1, %L, 'өөрчлөх')$$, pg_temp.mon(0)), '55000', 'энэ сарын үнэ өөрчлөгдөхгүй');
SELECT pg_temp.expect_error(format($$SELECT platform.set_price('cd000000-0000-7000-8000-000000000002', 'alerts', 'unit', 1, %L, 'өнгөрсөн')$$, pg_temp.mon(-1)), '22023', 'өнгөрсөн сараас үгүй');
SELECT pg_temp.expect_error(format($$SELECT platform.set_price('cd000000-0000-7000-8000-000000000002', 'alerts', 'unit', 1, %L, 'сарын дунд')$$, pg_temp.mon(1) + 4), '22023', 'зөвхөн сарын 1');
SELECT pg_temp.expect_error(format($$SELECT platform.set_price('cd000000-0000-7000-8000-000000000002', 'unit', 'tenant', 1, %L, 'төрөл')$$, pg_temp.mon(1)), '22023', 'машины үнэ тогтмол байхгүй');
SELECT platform.set_price(:FIN, 'unit', 'unit', 22000, pg_temp.mon(2), 'үнэ нэмэх');
SELECT platform.set_price(:FIN, 'unit', 'unit', 23000, pg_temp.mon(2), 'засвар: эхлээгүй үнийг солино');
SELECT pg_temp.expect_eq(pg_temp.price('unit', 0) || ' | ' || pg_temp.price('unit', 1) || ' | ' || pg_temp.price('unit', 2), 'unit 20000 | unit 20000 | unit 23000', 'сараар');
SELECT pg_temp.expect_eq((SELECT effective_from || ' ' || amount FROM app.next_price(:A, 'unit', pg_temp.mon(0))), pg_temp.mon(2) || ' 23000', 'дараагийн үнэ');
SELECT platform.set_tenant_price(:FIN, :A, 'unit', 'unit', 15000, pg_temp.mon(0), 'гэрээ №1');
SELECT platform.set_tenant_price(:FIN, :A, 'unit', NULL, NULL, pg_temp.mon(1), 'гэрээ дууссан');
SELECT pg_temp.expect_eq(pg_temp.price('unit', 0) || ' | ' || pg_temp.price('unit', 1), 'unit 15000 гэрээ | unit 20000', 'гэрээний үнэ, буцаах');
SELECT pg_temp.expect_eq((SELECT amount::text FROM app.price_on(:B, 'unit', pg_temp.mon(0))), '20000', 'нөгөө харилцагчид нөлөөгүй');
SELECT pg_temp.expect_eq(pg_temp.price('alerts', 0), NULL, 'тогтоогоогүй үнэ');

-- ---------- Хүсэлт: апп ----------
SELECT set_config('app.tenant_id', :A, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$UPDATE tenant_modules SET ends_on = NULL$$, '42501', 'апп модуль асаахгүй');
SELECT pg_temp.expect_error($$INSERT INTO tenant_prices (tenant_id, item, effective_from) VALUES ('cd000000-0000-7000-8000-0000000000a1', 'unit', '2030-01-01')$$, '42501', 'апп үнэ бичихгүй');
SELECT pg_temp.expect_error($$SELECT app.module_active('cd000000-0000-7000-8000-0000000000b1', 'alerts')$$, '42501', 'апп өөр байгууллагын төлөв асуухгүй');
SELECT pg_temp.expect_eq((SELECT count(DISTINCT tenant_id)::text FROM tenant_modules), '1', 'зөвхөн өөрийн модуль');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.price_on('cd000000-0000-7000-8000-0000000000b1', 'unit', pg_temp.mon(0)) WHERE contract), '0', 'өөр байгууллагын гэрээний үнэ харагдахгүй');
INSERT INTO module_requests (tenant_id, module, action, requested_by) VALUES (:A, 'reports', 'cancel', 'cd000000-0000-7000-8000-0000000000e1');
SELECT pg_temp.expect_error($$INSERT INTO module_requests (tenant_id, module, action) VALUES ('cd000000-0000-7000-8000-0000000000a1', 'reports', 'cancel')$$, '23505', 'нэг модульд нэг хүсэлт');
SELECT pg_temp.expect_error($$INSERT INTO module_requests (tenant_id, module, action) VALUES ('cd000000-0000-7000-8000-0000000000b1', 'reports', 'cancel')$$, '42501', 'өөр байгууллагын нэрээр үгүй');
SELECT pg_temp.expect_error($$UPDATE module_requests SET status = 'approved', decided_at = now()$$, '42501', 'апп өөрөө батлахгүй');
SELECT pg_temp.expect_error($$INSERT INTO module_requests (tenant_id, module, action) VALUES ('cd000000-0000-7000-8000-0000000000a1', 'alerts', 'enable')$$, '23514', 'үнэгүй бол асаах хүсэлт үгүй');
RESET ROLE;

-- ---------- Шийдвэр ----------
CREATE FUNCTION pg_temp.req(p_module text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM public.module_requests WHERE tenant_id = 'cd000000-0000-7000-8000-0000000000a1' AND module::text = p_module
   ORDER BY requested_at DESC, status = 'pending' DESC LIMIT 1 $$;
SELECT pg_temp.expect_error($$SELECT platform.decide_module_request('cd000000-0000-7000-8000-000000000003', pg_temp.req('reports'), true, 'туршилт')$$, '42501', 'support батлахгүй');
SELECT pg_temp.expect_error($$SELECT platform.set_module('cd000000-0000-7000-8000-000000000002', 'cd000000-0000-7000-8000-0000000000a1', 'reports', false, 'туршилт')$$, '55000', 'хүсэлттэй үед шууд солихгүй');
SELECT platform.decide_module_request(:FIN, pg_temp.req('reports'), true, 'баталлаа');
SELECT pg_temp.expect_error($$SELECT platform.decide_module_request('cd000000-0000-7000-8000-000000000002', pg_temp.req('reports'), false, 'дахин')$$, '55000', 'хоёр удаа шийдэхгүй');
SELECT pg_temp.expect_eq((SELECT ends_on::text FROM tenant_modules WHERE tenant_id = :A AND module = 'reports'), pg_temp.mon(1)::text, 'цуцлалт сарын эцэст');
SELECT pg_temp.expect_eq(app.module_active(:A, 'reports')::text, 'true', 'сарын эцэс хүртэл ажиллана');
-- Буцаах: тасралтгүй, дахин тооцохгүй.
SELECT platform.set_module(:FIN, :A, 'reports', true, 'цуцлалтаа буцаав');
SELECT pg_temp.expect_eq((SELECT (ends_on IS NULL AND enabled_at = now())::text FROM tenant_modules WHERE tenant_id = :A AND module = 'reports'), 'true', 'цуцлалтыг буцаасан');
-- Өнгөрсөн сард илгээсэн цуцлах хүсэлт: хоцорч баталсан ч энэ сар бодогдохгүй, шууд унтарна.
INSERT INTO module_requests (tenant_id, module, action, requested_at) VALUES (:A, 'delivery', 'cancel', (pg_temp.mon(0) - 1)::timestamptz);
SELECT platform.decide_module_request(:FIN, pg_temp.req('delivery'), true, 'хоцорсон');
SELECT pg_temp.expect_eq(app.module_active(:A, 'delivery')::text || ' ' || pg_temp.billed(0), 'false alerts,commands,integration,reports', 'хоцорсон батлалт илүү сар нэхэмжлэхгүй');
SELECT app.open_billing_month();
SELECT pg_temp.expect_eq(pg_temp.billed(0), 'alerts,commands,integration,reports', 'сар нээх нь унтарсныг оруулахгүй');
-- Асаах: зөвшөөрснөөс өндөр үнээр үгүй.
SELECT platform.set_price(:FIN, 'delivery', 'unit', 5000, pg_temp.mon(0), 'анхны үнэ');
INSERT INTO module_requests (tenant_id, module, action, basis, amount) VALUES (:A, 'delivery', 'enable', 'unit', 4000);
SELECT pg_temp.expect_error($$SELECT platform.decide_module_request('cd000000-0000-7000-8000-000000000002', pg_temp.req('delivery'), true, 'асаах')$$, '55000', 'өндөр үнээр асаахгүй');
SELECT platform.decide_module_request(:FIN, pg_temp.req('delivery'), false, 'Үнэ шинэчлэгдсэн');
SELECT pg_temp.expect_eq((SELECT decision_note FROM module_requests WHERE id = pg_temp.req('delivery')), 'Үнэ шинэчлэгдсэн', 'татгалзсан шалтгаан');
SELECT platform.set_module(:FIN, :A, 'delivery', true, 'гэрээгээр');
SELECT pg_temp.expect_eq(app.module_active(:A, 'delivery')::text || ' ' || pg_temp.billed(0), 'true alerts,commands,delivery,integration,reports', 'асаасан сар бүтэн');
SELECT pg_temp.expect_eq((SELECT string_agg(quantity::text, ',' ORDER BY item) FROM platform.tenant_modules(:FIN, :A) WHERE item IN ('unit', 'reports', 'integration')), '1,2,2', 'тоо: байгууллагад 1, машин тутамд 2');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.audit_log WHERE tenant_id = :A AND action IN ('module.enable', 'module_request.approve', 'module_request.reject', 'tenant_price.set')), '7', 'ажилтны үйлдэл бүр аудиттай');

-- ---------- Унтарсан модулийн арын ажил ----------
UPDATE tenant_modules SET ends_on = pg_temp.mon(0) WHERE tenant_id = :A AND module IN ('alerts', 'integration');
SELECT pg_temp.expect_eq(app.apply_alert_event(:A, gen_random_uuid(), gen_random_uuid(), 1, 'Дүрэм', 'info', 'cd000000-0000-7000-8000-0000000001a1',
  now(), now(), NULL, 47, 106, 90, false), 'stale', 'анхааруулга үүсэхгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alerts WHERE tenant_id = :A), '0', 'анхааруулгын мөр алга');
INSERT INTO webhooks (tenant_id, id, name, url, secret_encrypted) VALUES (:A, 'cd000000-0000-7000-8000-0000000000c1', 'W', 'https://x.test', decode(repeat('00', 40), 'hex'));
INSERT INTO alert_deliveries (tenant_id, alert_started_at, channel, event, webhook_id, expires_at) VALUES (:A, now(), 'webhook', 'test', 'cd000000-0000-7000-8000-0000000000c1', now() + interval '1 day');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alert_deliveries WHERE tenant_id = :A), '0', 'webhook дараалалд орохгүй');
UPDATE tenant_modules SET ends_on = NULL WHERE tenant_id = :A AND module = 'integration';
INSERT INTO alert_deliveries (tenant_id, alert_started_at, channel, event, webhook_id, expires_at) VALUES (:A, now(), 'webhook', 'test', 'cd000000-0000-7000-8000-0000000000c1', now() + interval '1 day');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alert_deliveries WHERE tenant_id = :A), '1', 'асаахад орно');

-- ---------- Шинэ харилцагч ----------
SELECT platform.create_tenant('cd000000-0000-7000-8000-000000000001', 'MP шинэ', 5, NULL, ARRAY['alerts', 'reports'], 'гэрээ') AS n \gset
SELECT pg_temp.expect_eq((SELECT string_agg(module::text, ',' ORDER BY module::text) FROM tenant_modules WHERE tenant_id = :'n') || '|' ||
  (SELECT count(*) FROM billing_module_months WHERE tenant_id = :'n'), 'alerts,reports|2', 'зөвхөн сонгосон модуль');

ROLLBACK;
