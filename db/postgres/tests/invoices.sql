-- Нэхэмжлэл (20270123000100): ноорог, нөхөлт, буцаалт, гаргах, дугаар, хөлдөөлт, төлбөр, залруулга, сануулга, эрх.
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
  ('ce000000-0000-7000-8000-000000000002', 'iv-finance', 'fin@iv.test', 'Санхүү', 'finance'),
  ('ce000000-0000-7000-8000-000000000003', 'iv-support', 'sup@iv.test', 'Дэмжлэг', 'support'),
  ('ce000000-0000-7000-8000-000000000004', 'iv-inst', 'inst@iv.test', 'Суурилуулагч', 'installer');
\set A '''ce000000-0000-7000-8000-0000000000a1'''
\set B '''ce000000-0000-7000-8000-0000000000b1'''
\set FIN '''ce000000-0000-7000-8000-000000000002'''
CREATE FUNCTION pg_temp.mon(n integer) RETURNS date LANGUAGE sql AS $$
  SELECT (date_trunc('month', now() AT TIME ZONE 'Asia/Ulaanbaatar') + make_interval(months => n))::date $$;
-- Бусад байгууллагын өгөгдөл тоололд саад болохгүй.
DELETE FROM app.price_list;
DELETE FROM app.billing_seller;
-- Дугаар 90001-ээс: санд аль хэдийн гарсан нэхэмжлэлтэй давхцахгүй.
DELETE FROM app.invoice_counters;
INSERT INTO app.invoice_counters (year, last) VALUES (extract(year FROM pg_temp.mon(0))::integer, 90000);
INSERT INTO app.price_list (item, effective_from, basis, amount) VALUES
  ('unit', pg_temp.mon(-24), 'unit', 20000), ('reports', pg_temp.mon(-24), 'unit', 2000), ('integration', pg_temp.mon(-24), 'tenant', 100000);
INSERT INTO tenants (id, name, unit_limit) VALUES (:A, 'IV A', 50), (:B, 'IV B', 50);
DELETE FROM tenant_modules WHERE tenant_id = :A AND module::text <> 'reports';
DELETE FROM tenant_modules WHERE tenant_id = :B;
INSERT INTO units (id, tenant_id, name, plate_number)
  SELECT ('ce000000-0000-7000-8000-00000001' || lpad(n::text, 4, '0'))::uuid, :A, 'U' || lpad(n::text, 2, '0'), n || ' УБА' FROM generate_series(1, 10) n;
INSERT INTO roles (id, tenant_id, name) VALUES ('ce000000-0000-7000-8000-0000000000f1', :A, 'Эзэн'), ('ce000000-0000-7000-8000-0000000000f2', :A, 'Диспетчер');
INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES (:A, 'ce000000-0000-7000-8000-0000000000f1', 'billing.manage');
INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id, unit_access) VALUES
  ('ce000000-0000-7000-8000-0000000000e1', :A, 'iv-owner', 'owner@iv.test', 'Эзэн', 'ce000000-0000-7000-8000-0000000000f1', 'all'),
  ('ce000000-0000-7000-8000-0000000000e2', :A, 'iv-disp', 'disp@iv.test', 'Диспетчер', 'ce000000-0000-7000-8000-0000000000f2', 'all');
-- Өнгөрсөн сард 10 машин, «Тайлан».
UPDATE billing_unit_months SET month = pg_temp.mon(-1) WHERE tenant_id = :A;
UPDATE billing_module_months SET month = pg_temp.mon(-1) WHERE tenant_id = :A;

CREATE FUNCTION pg_temp.tick() RETURNS text LANGUAGE sql AS $$
  SELECT seen || ' ' || changed FROM app.open_invoice_drafts('ce000000-0000-7000-8000-0000000000a0', 1) $$;
CREATE FUNCTION pg_temp.inv(p_month integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM public.invoices WHERE tenant_id = 'ce000000-0000-7000-8000-0000000000a1' AND kind = 'monthly' AND month = pg_temp.mon(p_month) $$;
CREATE FUNCTION pg_temp.lines(p_id uuid) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(regexp_replace(description, '^(Нөхөлт|Буцаалт), .*: ', '\1: ') || ' ' || quantity || '×' || price, ' | ' ORDER BY kind DESC, position)
    FROM public.invoice_lines WHERE invoice_id = p_id $$;
CREATE FUNCTION pg_temp.st(p_id uuid) RETURNS text LANGUAGE sql AS $$ SELECT status || ' ' || total FROM public.invoices WHERE id = p_id $$;

-- ---------- Ноорог: ADR-0024 §4-ийн жишээ ----------
INSERT INTO invoices (tenant_id, kind, month) VALUES (:A, 'monthly', pg_temp.mon(-1));
SELECT platform.rebuild_drafts(:A);
SELECT pg_temp.expect_eq(pg_temp.lines(pg_temp.inv(-1)) || ' = ' || pg_temp.st(pg_temp.inv(-1)), 'Машин 10×20000 | Тайлан 10×2000 = draft 220000', 'эхний сар');
SELECT pg_temp.expect_error(format($$SELECT platform.issue_invoice('ce000000-0000-7000-8000-000000000002', %L, 220000, 'шалгасан')$$, pg_temp.inv(-1)), '55000', 'нэхэмжлэгчгүй бол гаргахгүй');
SELECT platform.set_seller(:FIN, 'Номада ХХК', '1234567', NULL, NULL, NULL, 'Банк', '5000', false, 'анхны тохиргоо');
SELECT pg_temp.expect_error(format($$SELECT platform.issue_invoice('ce000000-0000-7000-8000-000000000002', %L, 219999, 'шалгасан')$$, pg_temp.inv(-1)), '55000', 'харсан дүн зөрвөл гаргахгүй');
SELECT pg_temp.expect_eq(platform.issue_invoice(:FIN, pg_temp.inv(-1), 220000, 'шалгасан'), 'N' || extract(year FROM app.invoice_today()) || '-90001', 'дугаар');
-- Гарсны дараа 2 машин нэмэгдэв; дараа сард бүгд хэвээр.
INSERT INTO units (id, tenant_id, name) VALUES ('ce000000-0000-7000-8000-000000020001', :A, 'N1'), ('ce000000-0000-7000-8000-000000020002', :A, 'N2');
INSERT INTO billing_unit_months (tenant_id, month, unit_id) SELECT :A, m, u.id FROM units u, (VALUES (pg_temp.mon(-1)), (pg_temp.mon(0))) v (m) WHERE u.tenant_id = :A ON CONFLICT DO NOTHING;
INSERT INTO billing_module_months (tenant_id, month, module) VALUES (:A, pg_temp.mon(0), 'reports');
SELECT pg_temp.expect_eq(pg_temp.tick(), '1 1', 'процесс ноорог үүсгэв');
SELECT pg_temp.expect_eq(pg_temp.lines(pg_temp.inv(0)) || ' = ' || pg_temp.st(pg_temp.inv(0)),
  'Машин 12×20000 | Тайлан 12×2000 | Нөхөлт: Машин 2×20000 | Нөхөлт: Тайлан 2×2000 = draft 308000', 'нөхөлт: 308,000 ₮');
SELECT pg_temp.expect_eq(pg_temp.tick(), '1 0', 'дахин ажиллуулахад өөрчлөхгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM invoices WHERE tenant_id = :A), '2', 'сард нэг нэхэмжлэл');
SELECT pg_temp.expect_eq((SELECT count(DISTINCT unit_id) || ' ' || sum(amount) FROM app.invoice_units(:A, pg_temp.inv(0))), '12 308000', 'машин бүрийн хавсралт дүнтэй таарна');
-- Ноорог нээлттэй байхад нэмсэн машин өөрөө орно; гар мөр хэвээр үлдэнэ.
SELECT platform.set_invoice_lines(:FIN, pg_temp.inv(0), '[{"description":"GPS төхөөрөмж","quantity":2,"price":150000},{"description":"Хөнгөлөлт","quantity":1,"price":-8000}]', 'гэрээгээр');
INSERT INTO units (id, tenant_id, name) VALUES ('ce000000-0000-7000-8000-000000020003', :A, 'N3');
SELECT pg_temp.expect_eq(pg_temp.tick(), '1 1', 'шинэ машин: ноорог шинэчлэгдэв');
SELECT pg_temp.expect_eq(pg_temp.lines(pg_temp.inv(0)) || ' = ' || pg_temp.st(pg_temp.inv(0)),
  'Машин 13×20000 | Тайлан 13×2000 | Нөхөлт: Машин 2×20000 | Нөхөлт: Тайлан 2×2000 | GPS төхөөрөмж 2×150000 | Хөнгөлөлт 1×-8000 = draft 622000', 'гар мөр хэвээр');
-- НӨАТ төлөгч болоход ноорог шинэчлэгдэнэ, гарсан нь хэвээр.
SELECT platform.set_seller(:FIN, 'Номада ХХК', '1234567', NULL, NULL, NULL, 'Банк', '5000', true, 'НӨАТ төлөгч болов');
SELECT pg_temp.expect_eq((SELECT subtotal || ' ' || vat || ' ' || total FROM invoices WHERE id = pg_temp.inv(0)), '622000 62200 684200', 'НӨАТ 10%');
SELECT pg_temp.expect_eq(pg_temp.st(pg_temp.inv(-1)), 'issued 220000', 'гарсан нь хэвээр');
SELECT platform.issue_invoice(:FIN, pg_temp.inv(0), 684200, 'шалгасан');
SELECT pg_temp.expect_eq((SELECT right(number, 5) || ' ' || (due_on - issued_on) || ' ' || (buyer->>'name') FROM invoices WHERE id = pg_temp.inv(0)), '90002 14 IV A', 'дараагийн дугаар, хугацаа, худалдан авагч');
SELECT pg_temp.expect_eq(pg_temp.tick(), '1 0', 'бүгд нэхэмжлэгдсэн');

-- Үнэ тогтоогоогүй үйлчилгээ: ноорог гарахгүй, өртөг 0-ээр чимээгүй алгасахгүй.
INSERT INTO units (tenant_id, name) VALUES (:B, 'B1');
INSERT INTO tenant_modules (tenant_id, module) VALUES (:B, 'alerts');
INSERT INTO billing_module_months (tenant_id, month, module) VALUES (:B, pg_temp.mon(0), 'alerts') ON CONFLICT DO NOTHING;
SELECT app.open_invoice_drafts('ce000000-0000-7000-8000-0000000000b0', 1);
SELECT pg_temp.expect_eq((SELECT (platform.get_invoice(:FIN, id)->'unpriced')::text FROM invoices WHERE tenant_id = :B), '["alerts"]', 'үнэгүйг мэдээлнэ');
SELECT pg_temp.expect_error(format($$SELECT platform.issue_invoice('ce000000-0000-7000-8000-000000000002', %L, 22000, 'шалгасан')$$, (SELECT id FROM invoices WHERE tenant_id = :B)), '55000', 'үнэгүйтэй бол гаргахгүй');
-- Алгасах: дараа дахин нэхэмжлэхгүй. Буцаавал ноорог.
SELECT platform.skip_invoice(:FIN, (SELECT id FROM invoices WHERE tenant_id = :B), true, 'туршилтын сар');
SELECT app.open_invoice_drafts('ce000000-0000-7000-8000-0000000000b0', 1);
SELECT pg_temp.expect_eq((SELECT string_agg(status, ',') FROM invoices WHERE tenant_id = :B), 'skipped', 'алгассан сарыг дахин нэхэмжлэхгүй');
SELECT platform.skip_invoice(:FIN, (SELECT id FROM invoices WHERE tenant_id = :B), false, 'буцаав');
SELECT pg_temp.expect_eq((SELECT status || ' ' || total FROM invoices WHERE tenant_id = :B), 'draft 22000', 'алгассаныг буцаав');
-- Нэг байгууллагын алдаа бусдыг зогсоохгүй, ноорог нь хэвээр үлдэнэ.
CREATE FUNCTION pg_temp.tg_broken() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'эвдэрсэн'; END $$;
CREATE TRIGGER zz_broken BEFORE INSERT ON invoice_lines FOR EACH ROW WHEN (NEW.tenant_id = 'ce000000-0000-7000-8000-0000000000b1') EXECUTE FUNCTION pg_temp.tg_broken();
INSERT INTO units (tenant_id, name) VALUES (:B, 'B2');
SELECT pg_temp.expect_eq((SELECT seen || ' ' || failed FROM app.open_invoice_drafts('ce000000-0000-7000-8000-0000000000a0', 2)), '2 1', 'алдаатай байгууллагыг алгасна');
SELECT pg_temp.expect_eq((SELECT status || ' ' || total FROM invoices WHERE tenant_id = :B), 'draft 22000', 'алдаатайгийн ноорог хэвээр');
DROP TRIGGER zz_broken ON invoice_lines;
SELECT pg_temp.expect_eq((SELECT changed || ' ' || failed FROM app.open_invoice_drafts('ce000000-0000-7000-8000-0000000000b0', 1)), '1 0', 'засагдсаны дараа нөхнө');
SELECT pg_temp.expect_eq((SELECT status || ' ' || total FROM invoices WHERE tenant_id = :B), 'draft 44000', 'нөхсөн дүн');

-- Буцаалт: гарсны дараа 24 цагийн дотор устгасан машин.
DELETE FROM billing_unit_months WHERE tenant_id = :A AND unit_id = 'ce000000-0000-7000-8000-000000020003';
SELECT pg_temp.expect_eq((SELECT string_agg(item || quantity || '×' || price, ',' ORDER BY item) FROM app.invoice_delta(:A, pg_temp.mon(1))), 'reports-1×2000,unit-1×20000', 'буцаалтын зөрүү');
INSERT INTO invoices (tenant_id, kind, month) VALUES (:A, 'monthly', pg_temp.mon(1));
SELECT platform.rebuild_drafts(:A);
SELECT pg_temp.expect_eq(pg_temp.lines(pg_temp.inv(1)), 'Буцаалт: Машин -1×20000 | Буцаалт: Тайлан -1×2000', 'буцаалтын мөр');
SELECT pg_temp.expect_error(format($$SELECT platform.issue_invoice('ce000000-0000-7000-8000-000000000002', %L, -24200, 'шалгасан')$$, pg_temp.inv(1)), '55000', 'сөрөг нэхэмжлэл гаргахгүй');

-- ---------- Гарсан нэхэмжлэл хөлдөнө ----------
SELECT pg_temp.expect_error(format('UPDATE invoices SET total = 1, subtotal = 1, vat = 0 WHERE id = %L', pg_temp.inv(0)), '55000', 'дүн өөрчлөхгүй');
SELECT pg_temp.expect_error(format('DELETE FROM invoices WHERE id = %L', pg_temp.inv(0)), '55000', 'устгахгүй');
SELECT pg_temp.expect_error(format('DELETE FROM invoice_lines WHERE invoice_id = %L', pg_temp.inv(0)), '55000', 'мөр устгахгүй');
SELECT pg_temp.expect_error(format('DELETE FROM invoice_charges WHERE invoice_id = %L', pg_temp.inv(0)), '55000', 'бодолт устгахгүй');
SELECT pg_temp.expect_error(format($$SELECT platform.set_invoice_lines('ce000000-0000-7000-8000-000000000002', %L, '[]', 'засах')$$, pg_temp.inv(0)), '55000', 'гар мөр засахгүй');
SELECT platform.set_ebarimt(:FIN, pg_temp.inv(0), '000001234', 'И-баримт');
SELECT pg_temp.expect_eq((SELECT ebarimt_id FROM invoices WHERE id = pg_temp.inv(0)), '000001234', 'ДДТД тэмдэглэв');

-- ---------- Төлбөр ----------
SELECT pg_temp.expect_error(format($$SELECT platform.add_payment('ce000000-0000-7000-8000-000000000002', %L, app.invoice_today(), 2200000, 'bank', NULL, 'хуулга')$$, pg_temp.inv(-1)), '55000', 'үлдэгдлээс их төлбөр үгүй');
SELECT pg_temp.expect_error(format($$SELECT platform.add_payment('ce000000-0000-7000-8000-000000000002', %L, app.invoice_today() + 1, 100, 'bank', NULL, 'хуулга')$$, pg_temp.inv(-1)), '22023', 'ирээдүйн төлбөр үгүй');
SELECT platform.add_payment(:FIN, pg_temp.inv(-1), app.invoice_today(), 100000, 'bank', 'TX1', 'хуулга');
SELECT pg_temp.expect_error(format($$SELECT platform.add_payment('ce000000-0000-7000-8000-000000000002', %L, app.invoice_today(), 100000, 'bank', 'TX1', 'хуулга')$$, pg_temp.inv(-1)), '55000', 'ижил төлбөр хоёр бүртгэгдэхгүй');
SELECT platform.add_payment(:FIN, pg_temp.inv(-1), app.invoice_today(), 120000, 'bank', 'TX2', 'хуулга');
SELECT pg_temp.expect_eq((SELECT outstanding::text FROM app.invoice_balance(:A, pg_temp.inv(-1))), '0', 'хэсэгчлэн төлж дуусгав');
SELECT platform.void_payment(:FIN, (SELECT id FROM invoice_payments WHERE reference = 'TX2'), 'буруу харилцагч');
SELECT pg_temp.expect_eq((SELECT outstanding::text FROM app.invoice_balance(:A, pg_temp.inv(-1))), '120000', 'хүчингүй төлбөр тооцогдохгүй');
SELECT pg_temp.expect_error($$SELECT platform.void_payment('ce000000-0000-7000-8000-000000000002', (SELECT id FROM invoice_payments WHERE reference = 'TX2'), 'дахин')$$, 'P0002', 'хоёр удаа үгүй');

-- ---------- Залруулга ----------
SELECT platform.create_invoice(:FIN, :A, pg_temp.inv(-1), 'нэг машин буруу') AS fix \gset
SELECT pg_temp.expect_error(format($$SELECT platform.create_invoice('ce000000-0000-7000-8000-000000000002', 'ce000000-0000-7000-8000-0000000000a1', %L, 'давхар')$$, pg_temp.inv(-1)), '55000', 'нэг удаад нэг залруулга');
SELECT pg_temp.expect_error(format($$SELECT platform.create_invoice('ce000000-0000-7000-8000-000000000002', 'ce000000-0000-7000-8000-0000000000b1', %L, 'өөр')$$, pg_temp.inv(-1)), 'P0002', 'өөр харилцагчид залруулга үгүй');
SELECT platform.set_invoice_lines(:FIN, :'fix', '[{"description":"Их буцаалт","quantity":-1,"price":300000}]', 'засвар');
SELECT pg_temp.expect_error(format($$SELECT platform.issue_invoice('ce000000-0000-7000-8000-000000000002', %L, -300000, 'шалгасан')$$, :'fix'), '55000', 'эх дүнгээс их буцаахгүй');
SELECT platform.set_invoice_lines(:FIN, :'fix', '[{"description":"Машин, буцаалт","quantity":-1,"price":20000}]', 'засвар');
SELECT pg_temp.expect_eq(pg_temp.st(:'fix'), 'draft -20000', 'эх нэхэмжлэлийн НӨАТ-ийн хувиар (0%)');
SELECT platform.issue_invoice(:FIN, :'fix', -20000, 'шалгасан');
SELECT pg_temp.expect_eq((SELECT outstanding::text FROM app.invoice_balance(:A, pg_temp.inv(-1))), '100000', 'залруулга үлдэгдлийг бууруулав');
SELECT pg_temp.expect_error(format($$SELECT platform.add_payment('ce000000-0000-7000-8000-000000000002', %L, app.invoice_today(), 1, 'bank', NULL, 'хуулга')$$, :'fix'), '55000', 'залруулгад төлбөр үгүй');

-- ---------- И-мэйл, сануулга ----------
SELECT pg_temp.expect_eq((SELECT string_agg(DISTINCT u.email, ',') FROM invoice_mails m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = :A), 'owner@iv.test', 'зөвхөн billing.manage эрхтэй хүнд');
UPDATE invoice_mails SET due_at = now() - interval '1 year' WHERE tenant_id = :A;  -- бусад байгууллагынхаас түрүүлж авна
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_eq((SELECT count(*) || ' ' || bool_and(doc->>'number' IS NOT NULL AND jsonb_array_length(doc->'lines') > 0) FROM app.claim_invoice_mails(3) WHERE tenant_id = 'ce000000-0000-7000-8000-0000000000a1'), '3 true', 'и-мэйлийн дараалал');
SELECT pg_temp.expect_error('SELECT * FROM invoices', '42501', 'notify хүснэгт рүү шууд үгүй');
RESET ROLE;
SELECT pg_temp.expect_eq(app.finish_invoice_mail(:A, pg_temp.inv(0), 'issued', 'ce000000-0000-7000-8000-0000000000e1', 1, false, false, 'email_service'), 'retry', 'дахин оролдоно');
SELECT pg_temp.expect_eq(app.finish_invoice_mail(:A, pg_temp.inv(-1), 'issued', 'ce000000-0000-7000-8000-0000000000e1', 1, true, false, NULL), 'sent', 'илгээв');
SELECT pg_temp.expect_eq(app.finish_invoice_mail(:A, pg_temp.inv(-1), 'issued', 'ce000000-0000-7000-8000-0000000000e1', 1, true, false, NULL), 'stale', 'хоёр удаа үгүй');
CREATE FUNCTION pg_temp.reminded() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(kind || ':' || state, ',' ORDER BY kind), '') FROM public.invoice_mails
   WHERE kind <> 'issued' AND invoice_id = pg_temp.inv(-1) $$;
SELECT app.queue_invoice_reminders();
SELECT pg_temp.expect_eq(pg_temp.reminded(), '', 'хугацаа холхон бол сануулахгүй');
ALTER TABLE invoices DISABLE TRIGGER invoices_frozen;
UPDATE invoices SET due_on = app.invoice_today() + 3 WHERE id = pg_temp.inv(-1);
SELECT app.queue_invoice_reminders();
SELECT app.queue_invoice_reminders();
SELECT pg_temp.expect_eq(pg_temp.reminded(), 'due_soon:pending', '3 хоногийн өмнө, нэг удаа');
UPDATE invoices SET due_on = app.invoice_today() - 1 WHERE id = pg_temp.inv(-1);
ALTER TABLE invoices ENABLE TRIGGER invoices_frozen;
SELECT app.queue_invoice_reminders();
SELECT pg_temp.expect_eq(pg_temp.reminded(), 'due_soon:pending,overdue:pending', 'хэтэрмэгц');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.list_invoices(:FIN, 'overdue', :A, NULL, NULL, 10)), '1', 'хэтэрсэн жагсаалт');
SELECT platform.add_payment(:FIN, pg_temp.inv(-1), app.invoice_today(), 100000, 'bank', 'TX3', 'хуулга');
SELECT count(*) FROM app.claim_invoice_mails(100);
SELECT pg_temp.expect_eq(pg_temp.reminded(), 'due_soon:skipped,overdue:skipped', 'төлсөн бол сануулахгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.list_invoices(:FIN, 'paid', :A, NULL, NULL, 10)), '1', 'төлөгдсөн жагсаалт');

-- ---------- Эрх ----------
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT platform.set_seller('ce000000-0000-7000-8000-000000000003', 'x', '1', NULL, NULL, NULL, 'b', '1', false, 'туршилт')$$, '42501', 'support нэхэмжлэгч солихгүй');
SELECT pg_temp.expect_error($$SELECT platform.create_invoice('ce000000-0000-7000-8000-000000000003', 'ce000000-0000-7000-8000-0000000000a1', NULL, 'туршилт')$$, '42501', 'support нэхэмжлэл үүсгэхгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.list_invoices('ce000000-0000-7000-8000-000000000004', NULL, NULL, NULL, NULL, 10)$$, '42501', 'installer харахгүй');
SELECT pg_temp.expect_error($$SELECT platform.create_invoice('ce000000-0000-7000-8000-000000000002', 'ce000000-0000-7000-8000-0000000000a1', NULL, '')$$, '22023', 'шалтгаан заавал');
SELECT pg_temp.expect_error($$SELECT platform.rebuild_drafts('ce000000-0000-7000-8000-0000000000a1')$$, '42501', 'дотоод функц хаалттай');
SELECT pg_temp.expect_error('SELECT * FROM public.invoices', '42501', 'админ хүснэгт рүү шууд үгүй');
RESET ROLE;
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_error($$SELECT platform.issue_invoice('ce000000-0000-7000-8000-000000000002', 'ce000000-0000-7000-8000-0000000000a1', 1, 'туршилт')$$, '42501', 'процесс өөрөө гаргахгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', :A, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*) || ' ' || count(*) FILTER (WHERE status <> 'issued') FROM invoices), '3 0', 'харилцагч зөвхөн гарсныг харна');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM invoice_lines WHERE invoice_id NOT IN (SELECT id FROM invoices)), '0', 'ноорогийн мөр харагдахгүй');
SELECT pg_temp.expect_eq((SELECT count(DISTINCT tenant_id)::text FROM invoice_charges), '1', 'зөвхөн өөрийн бодолт');
SELECT pg_temp.expect_error('SELECT created_by FROM invoice_payments', '42501', 'манай ажилтан харагдахгүй');
SELECT pg_temp.expect_error($$UPDATE invoices SET ebarimt_id = 'x'$$, '42501', 'апп бичихгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', :B, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM invoices), '0', 'өөр байгууллагынх харагдахгүй');
RESET ROLE;
SELECT 'Нэхэмжлэл: давлаа' AS result;
ROLLBACK;
