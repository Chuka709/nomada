-- Жолооч, оноолт (20270110000100): тусгаарлалт, давхцал, аудит, бүлгийн хүрээ.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
\set T '''b4000000-0000-7000-8000-000000000001'''
\set T2 '''b4000000-0000-7000-8000-000000000002'''
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES (:T, 'Жолооч A', 10), (:T2, 'Жолооч B', 10);
INSERT INTO units (id, tenant_id, name) VALUES ('b4000000-0000-7000-8000-0000000000d1', :T, 'Нэг'), ('b4000000-0000-7000-8000-0000000000d2', :T, 'Хоёр'), ('b4000000-0000-7000-8000-0000000000d3', :T2, 'B');
INSERT INTO unit_groups (id, tenant_id, parent_id, name) VALUES ('b4000000-0000-7000-8000-000000000091', :T, NULL, 'Эцэг'), ('b4000000-0000-7000-8000-000000000092', :T, 'b4000000-0000-7000-8000-000000000091', 'Хүү');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES (:T, 'b4000000-0000-7000-8000-000000000092', 'b4000000-0000-7000-8000-0000000000d1');
INSERT INTO roles (id, tenant_id, name) VALUES ('b4000000-0000-7000-8000-0000000000a0', :T, 'Үүрэг');
INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id, unit_access) VALUES
  ('b4000000-0000-7000-8000-0000000000a1', :T, 'drv-a1', 'a1@drv.test', 'Бүгд', 'b4000000-0000-7000-8000-0000000000a0', 'all'),
  ('b4000000-0000-7000-8000-0000000000a2', :T, 'drv-a2', 'a2@drv.test', 'Бүлэг', 'b4000000-0000-7000-8000-0000000000a0', 'groups');
INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES (:T, 'b4000000-0000-7000-8000-0000000000a2', 'b4000000-0000-7000-8000-000000000091');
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
CREATE FUNCTION pg_temp.expect_true(ok boolean, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL %', label;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;


SELECT set_config('app.tenant_id', :T, true);
SET LOCAL ROLE gps_app;
INSERT INTO drivers (id, tenant_id, name, group_id, licence_classes) VALUES
  ('b4000000-0000-7000-8000-0000000000b1', :T, 'Бат', NULL, '{B,C1}'), ('b4000000-0000-7000-8000-0000000000b2', :T, 'Дорж', 'b4000000-0000-7000-8000-000000000092', '{}'), ('b4000000-0000-7000-8000-0000000000b3', :T, 'Цэцэг', NULL, '{}');
SELECT pg_temp.expect_error($$INSERT INTO drivers (tenant_id, name) VALUES ('b4000000-0000-7000-8000-000000000002', 'x')$$, '42501', 'өөр байгууллагад');
SELECT pg_temp.expect_error($$INSERT INTO drivers (tenant_id, name, licence_classes) VALUES ('b4000000-0000-7000-8000-000000000001', 'x', '{b}')$$, '23514', 'ангилал том үсгээр');

SELECT app.assign_driver('b4000000-0000-7000-8000-0000000000b1', 'b4000000-0000-7000-8000-0000000000d1', now() - interval '10 days', 'b4000000-0000-7000-8000-0000000000a1', 'manual') AS a1 \gset
SELECT pg_temp.expect_true(app.assign_driver('b4000000-0000-7000-8000-0000000000b1', 'b4000000-0000-7000-8000-0000000000d1', NULL, 'b4000000-0000-7000-8000-0000000000a1', 'manual') = :'a1', 'ижил оноолт давхардахгүй');
-- Жолооч өөр машинд: өмнөх нь дуусна.
SELECT app.assign_driver('b4000000-0000-7000-8000-0000000000b1', 'b4000000-0000-7000-8000-0000000000d2', now() - interval '5 days', 'b4000000-0000-7000-8000-0000000000a1', 'manual') AS a2 \gset
SELECT pg_temp.expect_true((SELECT ended_at = now() - interval '5 days' FROM driver_assignments WHERE id = :'a1'), 'өмнөх машины оноолт дуусна');
-- Машинд өөр жолооч: өмнөх жолооч чөлөөлөгдөнө.
SELECT app.assign_driver('b4000000-0000-7000-8000-0000000000b2', 'b4000000-0000-7000-8000-0000000000d2', now() - interval '3 days', 'b4000000-0000-7000-8000-0000000000a1', 'manual') AS a3 \gset
SELECT pg_temp.expect_true((SELECT ended_at = now() - interval '3 days' FROM driver_assignments WHERE id = :'a2'), 'машины өмнөх жолооч чөлөөлөгдөнө');
-- Нөхөж бүртгэхэд түүнээс хойшхыг орлоно, log-д үлдэнэ.
SELECT app.assign_driver('b4000000-0000-7000-8000-0000000000b3', 'b4000000-0000-7000-8000-0000000000d2', now() - interval '4 days', 'b4000000-0000-7000-8000-0000000000a1', 'manual') AS a4 \gset
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM driver_assignments WHERE id = :'a3'), 'хойш эхэлсэн оноолт орлогдоно');
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM driver_assignment_log WHERE assignment_id = :'a3' AND action = 'replaced' AND replaced_by = :'a4' AND new_ended_at = started_at), 'орлогдсон нь log-д');
SELECT pg_temp.expect_true((SELECT ended_at = now() - interval '4 days' FROM driver_assignments WHERE id = :'a2'), 'давхцсан хэсэг богиносно');

SELECT pg_temp.expect_error($$INSERT INTO driver_assignments (tenant_id, driver_id, unit_id, started_at) VALUES ('b4000000-0000-7000-8000-000000000001', 'b4000000-0000-7000-8000-0000000000b3', 'b4000000-0000-7000-8000-0000000000d1', now())$$, '23P01', 'нэг жолооч хоёр машинд болохгүй');
SELECT pg_temp.expect_error($$INSERT INTO driver_assignments (tenant_id, driver_id, unit_id, started_at) VALUES ('b4000000-0000-7000-8000-000000000001', 'b4000000-0000-7000-8000-0000000000b1', 'b4000000-0000-7000-8000-0000000000d2', now())$$, '23P01', 'нэг машинд хоёр жолооч болохгүй');
SELECT pg_temp.expect_error($$SELECT app.assign_driver('b4000000-0000-7000-8000-0000000000b1', 'b4000000-0000-7000-8000-0000000000d1', now() + interval '1 hour', NULL, 'manual')$$, '22023', 'ирээдүйн цаг');
SELECT pg_temp.expect_error($$SELECT app.assign_driver('b4000000-0000-7000-8000-0000000000b1', 'b4000000-0000-7000-8000-0000000000d3', NULL, NULL, 'manual')$$, '23503', 'өөр байгууллагын машин');
SELECT pg_temp.expect_error($$UPDATE driver_assignment_log SET at = now()$$, '42501', 'log засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM driver_assignment_log$$, '42501', 'log устгахгүй');
SELECT pg_temp.expect_error($$UPDATE driver_assignments SET started_at = now()$$, '42501', 'эхлэлийг шууд засахгүй');

-- Бүлгийн хүрээ: өөрийн (дэд) бүлгийн жолооч ба харагдах машинд одоо оноогдсон жолооч.
SELECT pg_temp.expect_true((SELECT count(*) = 3 FROM app.visible_driver_ids('b4000000-0000-7000-8000-0000000000a1')), 'бүгдийг хардаг');
SELECT pg_temp.expect_true((SELECT array_agg(driver_id) = ARRAY['b4000000-0000-7000-8000-0000000000b2'::uuid] FROM app.visible_driver_ids('b4000000-0000-7000-8000-0000000000a2')), 'өөрийн бүлгийнх л');
SELECT app.assign_driver('b4000000-0000-7000-8000-0000000000b1', 'b4000000-0000-7000-8000-0000000000d1', NULL, 'b4000000-0000-7000-8000-0000000000a1', 'app') AS a5 \gset
SELECT pg_temp.expect_true((SELECT count(*) = 2 FROM app.visible_driver_ids('b4000000-0000-7000-8000-0000000000a2')), 'харагдах машины жолооч нэмэгдэнэ');
SELECT pg_temp.expect_true(app.end_driver_assignment(:'a5', 'b4000000-0000-7000-8000-0000000000a1'), 'дуусгана');
SELECT pg_temp.expect_true(NOT app.end_driver_assignment(:'a5', 'b4000000-0000-7000-8000-0000000000a1'), 'дахин дуусгахгүй');
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM app.visible_driver_ids('b4000000-0000-7000-8000-0000000000a2')), 'дууссаны дараа харагдахгүй');

UPDATE drivers SET status = 'archived' WHERE id = 'b4000000-0000-7000-8000-0000000000b1';
SELECT pg_temp.expect_error($$SELECT app.assign_driver('b4000000-0000-7000-8000-0000000000b1', 'b4000000-0000-7000-8000-0000000000d1', NULL, NULL, 'manual')$$, 'P0002', 'архивласан жолоочийг оноохгүй');
DELETE FROM drivers WHERE id = 'b4000000-0000-7000-8000-0000000000b1';
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM driver_assignment_log WHERE driver_id = 'b4000000-0000-7000-8000-0000000000b1'), 'устгахад хувийн түүх хамт арилна');

RESET ROLE;
SELECT set_config('app.tenant_id', :T2, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM drivers) AND (SELECT count(*) = 0 FROM driver_assignments) AND (SELECT count(*) = 0 FROM driver_assignment_log), 'өөр байгууллага харахгүй');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM app.visible_driver_ids('b4000000-0000-7000-8000-0000000000a1')), 'өөр байгууллагын хэрэглэгчээр хоосон');
-- Аппаас сонгож болох машин: тусгаарлалт, бүртгэл, жолооч устгахад.
RESET ROLE;
SELECT set_config('app.tenant_id', :T, true);
SET LOCAL ROLE gps_app;
INSERT INTO driver_units (tenant_id, driver_id, unit_id) VALUES (:T, 'b4000000-0000-7000-8000-0000000000b3', 'b4000000-0000-7000-8000-0000000000d1');
SELECT pg_temp.expect_error($$INSERT INTO driver_units (tenant_id, driver_id, unit_id) VALUES ('b4000000-0000-7000-8000-000000000001', 'b4000000-0000-7000-8000-0000000000b3', 'b4000000-0000-7000-8000-0000000000d3')$$, '23503', 'өөр байгууллагын машин зөвшөөрөгдөхгүй');
SELECT pg_temp.expect_error($$INSERT INTO driver_units (tenant_id, driver_id, unit_id) VALUES ('b4000000-0000-7000-8000-000000000002', 'b4000000-0000-7000-8000-0000000000b3', 'b4000000-0000-7000-8000-0000000000d3')$$, '42501', 'өөр байгууллагад бичихгүй');
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM audit_log WHERE object_type = 'driver' AND object_id = 'b4000000-0000-7000-8000-0000000000b3' AND changes ? 'choice_units'), 'зөвшөөрөл бүртгэлд');
DELETE FROM drivers WHERE id = 'b4000000-0000-7000-8000-0000000000b3';
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM driver_units), 'жолооч устахад хамт');

ROLLBACK;
