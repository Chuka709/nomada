-- Сарын нэхэмжлэл (M09, ADR-0024 §4–5).
--
-- 1. invoices — ноорог, гарсан, алгассан. Сарын ноорог өөрөө үүснэ (app.open_invoice_drafts), санхүү шалгаж гаргана.
--    Гарсан нэхэмжлэл өөрчлөгдөхгүй, устахгүй (trigger): алдааг залруулгын нэхэмжлэлээр (kind = 'correction') засна.
-- 2. invoice_charges — сар, машин, модуль тус бүрийн бодолт. Нэхэмжлэх дүн = тухайн сард бодогдсон − өмнө нэхэмжилсэн
--    (app.invoice_delta): дахин ажиллуулахад давхардахгүй, хожим нэмсэн нь нөхөлт, хасагдсан нь буцаалт болно.
-- 3. Дугаар N2027-00042: гаргах transaction дотор, жил бүр 1-ээс, алгасалгүй.
-- 4. Төлбөр (invoice_payments) устахгүй, буруу бол хүчингүй болгоно. И-мэйл, сануулга: invoice_mails (gps_notify илгээнэ).
-- 5. PDF, XLSX файл хадгалахгүй: гарсан нэхэмжлэлийн хуулсан өгөгдлөөс (app.invoice_doc) хэдийд ч ижил гарна.

-- migrate:up
-- Нэхэмжлэгч: манай байгууллага, нэг мөр. Байгууллагын өгөгдөл биш тул app схемд.
CREATE TABLE app.billing_seller (
  one          boolean     PRIMARY KEY DEFAULT true CHECK (one),
  name         text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  register_no  text        NOT NULL CHECK (length(register_no) BETWEEN 1 AND 50),
  address      text        CHECK (length(address) BETWEEN 1 AND 500),
  phone        text        CHECK (length(phone) BETWEEN 1 AND 100),
  email        text        CHECK (length(email) BETWEEN 1 AND 254),
  bank_name    text        NOT NULL CHECK (length(bank_name) BETWEEN 1 AND 100),
  bank_account text        NOT NULL CHECK (length(bank_account) BETWEEN 1 AND 50),
  vat_payer    boolean     NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app.invoice_counters (
  year integer PRIMARY KEY,
  last integer NOT NULL CHECK (last > 0)
);
-- Худалдан авагчийн албан ёсны мэдээлэл. Хоосон бол байгууллагын нэр.
CREATE TABLE tenant_billing_details (
  tenant_id   uuid        PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  legal_name  text        NOT NULL CHECK (length(legal_name) BETWEEN 1 AND 200),
  register_no text        CHECK (length(register_no) BETWEEN 1 AND 50),
  address     text        CHECK (length(address) BETWEEN 1 AND 500),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invoices (
  id          uuid          NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid          NOT NULL REFERENCES tenants (id),
  kind        text          NOT NULL CHECK (kind IN ('monthly', 'manual', 'correction')),
  -- skipped: энэ удаа нэхэмжлэхгүй. Сарынх бол бодолтууд нь хаагдана (дараа дахин нэхэмжлэхгүй).
  status      text          NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'skipped')),
  month       date          CHECK (extract(day FROM month) = 1),
  corrects_id uuid,
  number      text          UNIQUE,
  issued_at   timestamptz,
  issued_on   date,
  due_on      date,
  seller      jsonb,
  buyer       jsonb,
  vat_rate    numeric(4,2)  NOT NULL DEFAULT 0 CHECK (vat_rate BETWEEN 0 AND 99),
  subtotal    numeric(14,0) NOT NULL DEFAULT 0,
  vat         numeric(14,0) NOT NULL DEFAULT 0,
  total       numeric(14,0) NOT NULL DEFAULT 0,
  -- И-баримтын ДДТД: гаргасны дараа гараар тэмдэглэнэ.
  ebarimt_id  text          CHECK (length(ebarimt_id) BETWEEN 1 AND 100),
  created_at  timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (id),
  FOREIGN KEY (tenant_id, corrects_id) REFERENCES invoices (tenant_id, id),
  CHECK ((kind = 'monthly') = (month IS NOT NULL)),
  CHECK ((kind = 'correction') = (corrects_id IS NOT NULL)),
  CHECK (total = subtotal + vat),
  CHECK ((status = 'issued') = (number IS NOT NULL)
     AND (number IS NULL) = (issued_at IS NULL) AND (number IS NULL) = (issued_on IS NULL) AND (number IS NULL) = (due_on IS NULL)
     AND (number IS NULL) = (seller IS NULL) AND (number IS NULL) = (buyer IS NULL)),
  CHECK (ebarimt_id IS NULL OR status = 'issued')
);
CREATE UNIQUE INDEX invoices_month_key ON invoices (tenant_id, month) WHERE kind = 'monthly';
CREATE INDEX invoices_list_idx ON invoices (created_at DESC, id DESC);
CREATE INDEX invoices_corrects_idx ON invoices (tenant_id, corrects_id) WHERE corrects_id IS NOT NULL;
CREATE INDEX invoices_due_idx ON invoices (due_on) WHERE status = 'issued';

CREATE TABLE invoice_lines (
  tenant_id   uuid          NOT NULL,
  invoice_id  uuid          NOT NULL,
  id          uuid          NOT NULL DEFAULT gen_random_uuid(),
  position    integer       NOT NULL,
  -- service: бодолтоос автоматаар; manual: санхүү гараар.
  kind        text          NOT NULL CHECK (kind IN ('service', 'manual')),
  description text          NOT NULL CHECK (length(description) BETWEEN 1 AND 300),
  month       date          CHECK (extract(day FROM month) = 1),
  item        text,
  basis       text          CHECK (basis IN ('unit', 'tenant')),
  -- Сөрөг тоо = буцаалт.
  quantity    integer       NOT NULL CHECK (quantity <> 0 AND abs(quantity) <= 1000000),
  price       numeric(12,0) NOT NULL,
  amount      numeric(14,0) NOT NULL GENERATED ALWAYS AS (quantity * price) STORED,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, kind, position),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id) ON DELETE CASCADE,
  CHECK ((kind = 'service') = (month IS NOT NULL AND item IS NOT NULL AND basis IS NOT NULL))
);
-- Машины нэр, дугаарыг хуулна: машин нэрээ солисон, устсан ч хавсралт хэвээр. Тиймээс units руу FK байхгүй.
CREATE TABLE invoice_charges (
  tenant_id    uuid     NOT NULL,
  invoice_id   uuid     NOT NULL,
  line_id      uuid     NOT NULL,
  month        date     NOT NULL,
  item         text     NOT NULL,
  unit_id      uuid,
  unit_name    text,
  plate_number text,
  quantity     smallint NOT NULL CHECK (quantity IN (1, -1)),
  -- Нэг нэхэмжлэлд нэг бодолт хоёр удаа орохгүй.
  UNIQUE NULLS NOT DISTINCT (tenant_id, invoice_id, month, item, unit_id),
  FOREIGN KEY (tenant_id, line_id) REFERENCES invoice_lines (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX invoice_charges_month_idx ON invoice_charges (tenant_id, month, item);
CREATE INDEX invoice_charges_line_idx ON invoice_charges (tenant_id, line_id);

CREATE TABLE invoice_payments (
  tenant_id   uuid          NOT NULL,
  id          uuid          NOT NULL DEFAULT gen_random_uuid(),
  invoice_id  uuid          NOT NULL,
  paid_on     date          NOT NULL,
  amount      numeric(14,0) NOT NULL CHECK (amount > 0),
  method      text          NOT NULL CHECK (method IN ('bank', 'cash', 'other')),
  reference   text          CHECK (length(reference) BETWEEN 1 AND 200),
  created_by  uuid          NOT NULL REFERENCES platform.staff (id),
  created_at  timestamptz   NOT NULL DEFAULT now(),
  voided_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id)
);
CREATE INDEX invoice_payments_invoice_idx ON invoice_payments (tenant_id, invoice_id);

CREATE TABLE invoice_mails (
  tenant_id  uuid        NOT NULL,
  invoice_id uuid        NOT NULL,
  kind       text        NOT NULL CHECK (kind IN ('issued', 'due_soon', 'overdue')),
  user_id    uuid        NOT NULL,
  -- skipped: илгээхээс өмнө төлөгдсөн, эрх нь хасагдсан.
  state      text        NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed', 'skipped')),
  attempts   integer     NOT NULL DEFAULT 0,
  due_at     timestamptz DEFAULT now(),
  error      text        CHECK (length(error) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  PRIMARY KEY (tenant_id, invoice_id, kind, user_id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX invoice_mails_due_idx ON invoice_mails (due_at) WHERE state = 'pending';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_billing_details', 'invoices', 'invoice_lines', 'invoice_charges', 'invoice_payments', 'invoice_mails'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY platform_owner_all ON public.%I TO gps_platform_owner USING (true) WITH CHECK (true)', t);
  END LOOP;
  -- Харилцагч зөвхөн гарсныг харна. Дэд асуулга нь invoices-ийн policy-г дагана.
  FOREACH t IN ARRAY ARRAY['invoice_lines', 'invoice_charges', 'invoice_payments', 'invoice_mails'] LOOP
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I FOR SELECT TO gps_app USING (tenant_id = (SELECT app.current_tenant_id())
      AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.tenant_id = %I.tenant_id AND i.id = %I.invoice_id))', t, t, t);
  END LOOP;
END $$;
CREATE POLICY tenant_isolation ON tenant_billing_details FOR SELECT TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON invoices FOR SELECT TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND status = 'issued');
-- Апп зөвхөн уншина. invoice_mails, tenant_billing_details-д эрх өгөхгүй: аппад хэрэггүй.
GRANT SELECT ON invoices, invoice_lines, invoice_charges TO gps_app;
GRANT SELECT (tenant_id, id, invoice_id, paid_on, amount, method, created_at, voided_at) ON invoice_payments TO gps_app;

GRANT SELECT, INSERT, UPDATE ON app.billing_seller, app.invoice_counters, tenant_billing_details TO gps_platform_owner;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoices TO gps_platform_owner;
GRANT SELECT, INSERT, DELETE ON invoice_lines, invoice_charges TO gps_platform_owner;
GRANT SELECT, INSERT, UPDATE (voided_at) ON invoice_payments TO gps_platform_owner;
GRANT SELECT, INSERT, UPDATE ON invoice_mails TO gps_platform_owner;

-- ---------- Гарсан нэхэмжлэл өөрчлөгдөхгүй ----------
CREATE FUNCTION app.tg_invoice_frozen() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF OLD.status = 'issued' AND (TG_OP = 'DELETE' OR to_jsonb(NEW) - 'ebarimt_id' IS DISTINCT FROM to_jsonb(OLD) - 'ebarimt_id') THEN
    RAISE EXCEPTION 'billing: гарсан нэхэмжлэл өөрчлөгдөхгүй, залруулга гаргана' USING ERRCODE = '55000';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER invoices_frozen BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_frozen();
CREATE FUNCTION app.tg_invoice_part_frozen() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- Мөр бүрд ажиллана: OR-гүй, түлхүүрээр нэг нэг хайна.
  IF (TG_OP <> 'INSERT' AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = OLD.invoice_id AND i.status = 'issued'))
     OR (TG_OP <> 'DELETE' AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = NEW.invoice_id AND i.status = 'issued')) THEN
    RAISE EXCEPTION 'billing: гарсан нэхэмжлэлийн мөр өөрчлөгдөхгүй' USING ERRCODE = '55000';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER invoice_lines_frozen BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_part_frozen();
CREATE TRIGGER invoice_charges_frozen BEFORE INSERT OR UPDATE OR DELETE ON invoice_charges FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_part_frozen();

-- ---------- Бодолт ----------
CREATE FUNCTION app.invoice_item_label(p_item text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE p_item WHEN 'unit' THEN 'Машин' WHEN 'alerts' THEN 'Анхааруулга' WHEN 'reports' THEN 'Тайлан' WHEN 'delivery' THEN 'Хүргэлт'
                     WHEN 'commands' THEN 'Алсын удирдлага' WHEN 'integration' THEN 'Гадны холболт' ELSE p_item END
$$;
-- p_month хүртэлх сарын «бодогдсон − аль нэг нэхэмжлэлд орсон». quantity 1 = нэхэмжлэх, −1 = буцаах.
-- price NULL: үнэ тогтоогоогүй (ноорогт орохгүй). Сүүлийн 13 сар: түүнээс хуучин нь аль хэдийн шийдэгдсэн.
CREATE FUNCTION app.invoice_delta(p_tenant uuid, p_month date)
  RETURNS TABLE (month date, item text, unit_id uuid, quantity integer, basis text, price numeric)
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH items AS MATERIALIZED (
    SELECT i.month, i.item, p.basis, p.amount
      FROM (SELECT DISTINCT b.month, 'unit' AS item FROM public.billing_unit_months b
             WHERE b.tenant_id = p_tenant AND b.month BETWEEN p_month - interval '12 months' AND p_month
            UNION ALL
            SELECT b.month, b.module::text FROM public.billing_module_months b
             WHERE b.tenant_id = p_tenant AND b.month BETWEEN p_month - interval '12 months' AND p_month) i
      LEFT JOIN LATERAL app.price_on(p_tenant, i.item, i.month) p ON true
  ), want AS (
    SELECT i.month, i.item, b.unit_id, i.basis, i.amount
      FROM items i JOIN public.billing_unit_months b ON b.tenant_id = p_tenant AND b.month = i.month
     WHERE i.basis = 'unit'
    UNION ALL
    SELECT i.month, i.item, NULL, i.basis, i.amount FROM items i WHERE i.basis = 'tenant'
  ), net AS (
    SELECT c.month, c.item, c.unit_id, sum(c.quantity)::integer AS n, max(l.basis) AS basis, max(l.price) AS price
      FROM public.invoice_charges c JOIN public.invoice_lines l ON l.tenant_id = c.tenant_id AND l.id = c.line_id
     WHERE c.tenant_id = p_tenant AND c.month BETWEEN p_month - interval '12 months' AND p_month
     GROUP BY 1, 2, 3
  )
  SELECT coalesce(w.month, n.month), coalesce(w.item, n.item), coalesce(w.unit_id, n.unit_id),
         (w.month IS NOT NULL)::integer - coalesce(n.n, 0),
         CASE WHEN w.month IS NULL THEN n.basis ELSE w.basis END, CASE WHEN w.month IS NULL THEN n.price ELSE w.amount END
    FROM want w FULL JOIN net n ON n.month = w.month AND n.item = w.item
         AND coalesce(n.unit_id, '00000000-0000-0000-0000-000000000000') = coalesce(w.unit_id, '00000000-0000-0000-0000-000000000000')
   WHERE (w.month IS NOT NULL)::integer <> coalesce(n.n, 0)
  UNION ALL
  SELECT i.month, i.item, NULL, 1, NULL, NULL FROM items i
   WHERE i.amount IS NULL
     AND EXISTS (SELECT 1 FROM public.billing_unit_months b WHERE b.tenant_id = p_tenant AND b.month = i.month)
$$;

-- Төлөх үлдэгдэл: дүн + гарсан залруулга − төлсөн. Дуудсан хүний эрхээр (RLS).
CREATE FUNCTION app.invoice_balance(p_tenant uuid, p_id uuid)
  RETURNS TABLE (corrections numeric, paid numeric, outstanding numeric)
  LANGUAGE sql STABLE ROWS 1 SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.s, p.s, i.total + c.s - p.s
    FROM public.invoices i
    CROSS JOIN LATERAL (SELECT coalesce(sum(x.total), 0) AS s FROM public.invoices x
                         WHERE x.tenant_id = i.tenant_id AND x.corrects_id = i.id AND x.status = 'issued') c
    CROSS JOIN LATERAL (SELECT coalesce(sum(x.amount), 0) AS s FROM public.invoice_payments x
                         WHERE x.tenant_id = i.tenant_id AND x.invoice_id = i.id AND x.voided_at IS NULL) p
   WHERE i.tenant_id = p_tenant AND i.id = p_id
$$;
CREATE FUNCTION app.invoice_today() RETURNS date
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date $$;
-- Нэхэмжлэлийн бүтэн агуулга: вэб, PDF, и-мэйл бүгд үүнээс. Дуудсан хүний эрхээр (RLS).
CREATE FUNCTION app.invoice_doc(p_tenant uuid, p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', i.id, 'tenant_id', i.tenant_id, 'kind', i.kind, 'status', i.status, 'number', i.number, 'month', to_char(i.month, 'YYYY-MM'),
    'corrects', (SELECT jsonb_build_object('id', o.id, 'number', o.number) FROM public.invoices o
                  WHERE o.tenant_id = i.tenant_id AND o.id = i.corrects_id),
    'issued_on', i.issued_on, 'due_on', i.due_on, 'seller', i.seller, 'buyer', i.buyer,
    'vat_rate', i.vat_rate, 'subtotal', i.subtotal, 'vat', i.vat, 'total', i.total, 'ebarimt_id', i.ebarimt_id,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', l.kind, 'description', l.description, 'month', to_char(l.month, 'YYYY-MM'),
                       'item', l.item, 'basis', l.basis, 'quantity', l.quantity, 'price', l.price, 'amount', l.amount)
                       ORDER BY l.kind DESC, l.position), '[]')
                FROM public.invoice_lines l WHERE l.tenant_id = i.tenant_id AND l.invoice_id = i.id))
    FROM public.invoices i WHERE i.tenant_id = p_tenant AND i.id = p_id
$$;
-- Машин бүрийн хавсралт (XLSX).
CREATE FUNCTION app.invoice_units(p_tenant uuid, p_id uuid)
  RETURNS TABLE (month text, unit_id uuid, unit_name text, plate_number text, item text, amount numeric)
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT to_char(c.month, 'YYYY-MM'), c.unit_id, c.unit_name, c.plate_number, c.item, c.quantity * l.price
    FROM public.invoice_charges c JOIN public.invoice_lines l ON l.tenant_id = c.tenant_id AND l.id = c.line_id
   WHERE c.tenant_id = p_tenant AND c.invoice_id = p_id AND c.unit_id IS NOT NULL
   ORDER BY c.month DESC, c.unit_name, c.unit_id, c.item
$$;

-- ---------- Ноорог (дотоод) ----------
CREATE FUNCTION platform.lock_invoices(p_tenant uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('invoices:' || p_tenant::text, 0))
$$;
CREATE FUNCTION platform.sum_invoice(p_tenant uuid, p_id uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.invoices i SET vat_rate = r.rate, subtotal = s.sum, vat = round(s.sum * r.rate / 100), total = s.sum + round(s.sum * r.rate / 100)
    FROM (SELECT coalesce(sum(l.amount), 0) AS sum FROM public.invoice_lines l WHERE l.tenant_id = p_tenant AND l.invoice_id = p_id) s,
         -- Залруулга эх нэхэмжлэлийнхээ хувиар: НӨАТ төлөгч болсны өмнөхийг засахад татвар нэмэгдэхгүй.
         (SELECT coalesce((SELECT o.vat_rate FROM public.invoices x JOIN public.invoices o ON o.tenant_id = x.tenant_id AND o.id = x.corrects_id
                            WHERE x.tenant_id = p_tenant AND x.id = p_id),
                          (SELECT CASE WHEN b.vat_payer THEN 10 ELSE 0 END FROM app.billing_seller b), 0) AS rate) r
   WHERE i.tenant_id = p_tenant AND i.id = p_id
$$;
-- Сарын бүх ноорогийг шинээр бодно, хуучин сараас нь: эхэлж мөрүүдийг чөлөөлж, дараа нь зөрүүг хуваарилна. Гар мөр хэвээр.
CREATE FUNCTION platform.rebuild_drafts(p_tenant uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  d record;
BEGIN
  DELETE FROM public.invoice_lines l USING public.invoices i
   WHERE i.tenant_id = p_tenant AND i.kind = 'monthly' AND i.status = 'draft'
     AND l.tenant_id = i.tenant_id AND l.invoice_id = i.id AND l.kind = 'service';
  FOR d IN SELECT i.id, i.month FROM public.invoices i
            WHERE i.tenant_id = p_tenant AND i.kind = 'monthly' AND i.status = 'draft' ORDER BY i.month LOOP
    WITH delta AS MATERIALIZED (
      SELECT x.* FROM app.invoice_delta(p_tenant, d.month) x WHERE x.price IS NOT NULL
    ), grouped AS (
      SELECT gen_random_uuid() AS id, x.month, x.item, x.basis, x.price, sign(x.quantity) AS side, sum(x.quantity)::integer AS quantity,
             row_number() OVER (ORDER BY x.month DESC, array_position(ARRAY['unit', 'alerts', 'reports', 'delivery', 'commands', 'integration'], x.item),
                                         sign(x.quantity) DESC, x.price DESC, x.basis) AS position
        FROM delta x GROUP BY x.month, x.item, x.basis, x.price, sign(x.quantity)
    ), lines AS (
      INSERT INTO public.invoice_lines (tenant_id, invoice_id, id, position, kind, description, month, item, basis, quantity, price)
      SELECT p_tenant, d.id, g.id, g.position, 'service',
             CASE WHEN g.quantity < 0 THEN 'Буцаалт, ' WHEN g.month < d.month THEN 'Нөхөлт, ' ELSE '' END
             || CASE WHEN g.month < d.month OR g.quantity < 0
                     THEN CASE WHEN extract(year FROM g.month) <> extract(year FROM d.month) THEN extract(year FROM g.month) || ' оны ' ELSE '' END
                          || extract(month FROM g.month) || '-р сар: ' ELSE '' END
             || app.invoice_item_label(g.item), g.month, g.item, g.basis, g.quantity, g.price
        FROM grouped g
    )
    INSERT INTO public.invoice_charges (tenant_id, invoice_id, line_id, month, item, unit_id, unit_name, plate_number, quantity)
    SELECT p_tenant, d.id, g.id, x.month, x.item, x.unit_id, u.name, u.plate_number, x.quantity
      FROM delta x
      JOIN grouped g ON g.month = x.month AND g.item = x.item AND g.basis = x.basis AND g.price = x.price AND g.side = sign(x.quantity)
      LEFT JOIN public.units u ON u.tenant_id = p_tenant AND u.id = x.unit_id;
    IF EXISTS (SELECT 1 FROM public.invoice_lines l WHERE l.tenant_id = p_tenant AND l.invoice_id = d.id) THEN
      PERFORM platform.sum_invoice(p_tenant, d.id);
    ELSE
      DELETE FROM public.invoices i WHERE i.tenant_id = p_tenant AND i.id = d.id;
    END IF;
  END LOOP;
END $$;

-- Арын процесс (gps_reports): энэ сарын ноорог үүсгэж, өөрчлөгдсөнийг шинэчилнэ. p_after-аас хойшхи p_limit байгууллага.
-- Нэг байгууллагын алдаа бусдынхыг зогсоохгүй: failed-д тоологдоно, шалтгаан нь сангийн логт.
CREATE FUNCTION app.open_invoice_drafts(p_after uuid, p_limit integer) RETURNS TABLE (last_id uuid, seen integer, changed integer, failed integer)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t record;
BEGIN
  seen := 0;
  changed := 0;
  failed := 0;
  FOR t IN SELECT x.id, date_trunc('month', now() AT TIME ZONE x.timezone)::date AS month FROM public.tenants x
            WHERE x.id > coalesce(p_after, '00000000-0000-0000-0000-000000000000') ORDER BY x.id LIMIT least(greatest(p_limit, 1), 100) LOOP
    last_id := t.id;
    seen := seen + 1;
    BEGIN
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM app.invoice_delta(t.id, t.month) d WHERE d.price IS NOT NULL);
      PERFORM platform.lock_invoices(t.id);
      INSERT INTO public.invoices (tenant_id, kind, month) VALUES (t.id, 'monthly', t.month) ON CONFLICT DO NOTHING;
      -- Энэ сарынх аль хэдийн гарсан бол үлдсэн нь дараа сарын нөхөлт.
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.tenant_id = t.id AND i.kind = 'monthly' AND i.status = 'draft');
      PERFORM platform.rebuild_drafts(t.id);
      changed := changed + 1;
    EXCEPTION WHEN OTHERS THEN
      failed := failed + 1;
      RAISE WARNING 'billing: % ноорог бүтсэнгүй: %', t.id, SQLERRM;
    END;
  END LOOP;
  RETURN NEXT;
END $$;

-- ---------- И-мэйл ----------
CREATE FUNCTION platform.queue_invoice_mail(p_tenant uuid, p_id uuid, p_kind text) RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH ins AS (
    INSERT INTO public.invoice_mails (tenant_id, invoice_id, kind, user_id)
    SELECT u.tenant_id, p_id, p_kind, u.id
      FROM public.users u JOIN public.role_permissions r ON r.tenant_id = u.tenant_id AND r.role_id = u.role_id AND r.permission::text = 'billing.manage'
     WHERE u.tenant_id = p_tenant AND u.status = 'active' AND u.kind = 'staff' AND u.email IS NOT NULL
    ON CONFLICT DO NOTHING RETURNING 1
  ) SELECT count(*)::integer FROM ins
$$;
-- Төлөх хугацаанаас 3 хоногийн өмнө, мөн хэтэрмэгц нэг удаа. 30 хоногоос хуучныг бөөнөөр сануулахгүй.
CREATE FUNCTION app.queue_invoice_reminders() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(sum(platform.queue_invoice_mail(i.tenant_id, i.id, k.kind)), 0)::integer
    FROM public.invoices i
    CROSS JOIN LATERAL (SELECT CASE WHEN i.due_on < app.invoice_today() THEN 'overdue' ELSE 'due_soon' END AS kind) k
    CROSS JOIN LATERAL app.invoice_balance(i.tenant_id, i.id) b
   WHERE i.status = 'issued' AND i.kind <> 'correction' AND b.outstanding > 0
     AND i.due_on BETWEEN app.invoice_today() - 30 AND app.invoice_today() + 3
     AND NOT EXISTS (SELECT 1 FROM public.invoice_mails m WHERE m.tenant_id = i.tenant_id AND m.invoice_id = i.id AND m.kind = k.kind)
$$;
CREATE FUNCTION app.claim_invoice_mails(p_limit integer)
  RETURNS TABLE (tenant_id uuid, invoice_id uuid, kind text, user_id uuid, attempt integer, queued_at timestamptz, email text,
                 name text, outstanding numeric, doc jsonb)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  -- Төлөгдсөн, хугацаа нь өнгөрсөн сануулга, эрх нь хасагдсан хүн рүү илгээхгүй. 3 хоногоос хоцорсныг бүтэлгүйтсэнд тооцно.
  UPDATE public.invoice_mails m SET state = 'skipped', due_at = NULL
   WHERE m.state = 'pending' AND m.due_at <= now()
     AND ((m.kind <> 'issued' AND (SELECT b.outstanding FROM app.invoice_balance(m.tenant_id, m.invoice_id) b) <= 0)
       OR (m.kind = 'due_soon' AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.tenant_id = m.tenant_id AND i.id = m.invoice_id
                                            AND i.due_on < app.invoice_today()))
       OR NOT EXISTS (SELECT 1 FROM public.users u JOIN public.role_permissions r ON r.tenant_id = u.tenant_id AND r.role_id = u.role_id
                                       AND r.permission::text = 'billing.manage'
                       WHERE u.tenant_id = m.tenant_id AND u.id = m.user_id AND u.status = 'active' AND u.email IS NOT NULL));
  UPDATE public.invoice_mails m SET state = 'failed', error = 'email_service', due_at = NULL
   WHERE m.state = 'pending' AND m.due_at <= now() AND m.created_at < now() - interval '3 days';
  RETURN QUERY
  WITH due AS (
    SELECT m.tenant_id, m.invoice_id, m.kind, m.user_id FROM public.invoice_mails m
     WHERE m.state = 'pending' AND m.due_at <= now() ORDER BY m.due_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.invoice_mails m SET attempts = m.attempts + 1, due_at = now() + interval '2 minutes'
      FROM due d WHERE m.tenant_id = d.tenant_id AND m.invoice_id = d.invoice_id AND m.kind = d.kind AND m.user_id = d.user_id
    RETURNING m.*
  )
  SELECT m.tenant_id, m.invoice_id, m.kind, m.user_id, m.attempts, m.created_at, u.email, u.display_name, b.outstanding,
         app.invoice_doc(m.tenant_id, m.invoice_id)
    FROM upd m JOIN public.users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
    CROSS JOIN LATERAL app.invoice_balance(m.tenant_id, m.invoice_id) b;
END $$;
-- Хавсралтын машинууд: зөвхөн илгээж буй нэхэмжлэлийнх.
CREATE FUNCTION app.invoice_mail_units(p_tenant uuid, p_id uuid)
  RETURNS TABLE (month text, unit_id uuid, unit_name text, plate_number text, item text, amount numeric)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT x.* FROM app.invoice_units(p_tenant, p_id) x
   WHERE EXISTS (SELECT 1 FROM public.invoice_mails m WHERE m.tenant_id = p_tenant AND m.invoice_id = p_id AND m.state = 'pending')
$$;
-- Бүтэлгүйтвэл 1, 4, 16, 60, 60 минутын дараа; 6 дахь оролдлого сүүлийнх.
CREATE FUNCTION app.finish_invoice_mail(p_tenant uuid, p_id uuid, p_kind text, p_user uuid, p_attempt integer, p_ok boolean,
                                        p_permanent boolean, p_error text) RETURNS text
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.invoice_mails m
       SET state = CASE WHEN p_ok THEN 'sent' WHEN p_permanent OR m.attempts >= 6 THEN 'failed' ELSE 'pending' END,
           error = left(p_error, 100), sent_at = CASE WHEN p_ok THEN now() END,
           due_at = CASE WHEN NOT p_ok AND NOT p_permanent AND m.attempts < 6
                         THEN now() + least(interval '1 hour', interval '1 minute' * power(4, m.attempts - 1)) END
     WHERE m.tenant_id = p_tenant AND m.invoice_id = p_id AND m.kind = p_kind AND m.user_id = p_user
       AND m.state = 'pending' AND m.attempts = p_attempt
    RETURNING m.state
  ) SELECT coalesce((SELECT CASE state WHEN 'pending' THEN 'retry' ELSE state END FROM upd), 'stale')
$$;
CREATE FUNCTION app.invoice_mail_backlog() RETURNS TABLE (pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*), coalesce(greatest(extract(epoch FROM now() - min(m.due_at)), 0), 0)::double precision
    FROM public.invoice_mails m WHERE m.state = 'pending'
$$;

-- ---------- Ажилтан ----------
CREATE FUNCTION platform.get_seller(p_staff uuid) RETURNS SETOF app.billing_seller
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_billing_view(p_staff);
  RETURN QUERY SELECT * FROM app.billing_seller;
END $$;
CREATE FUNCTION platform.set_seller(p_staff uuid, p_name text, p_register_no text, p_address text, p_phone text, p_email text,
                                    p_bank_name text, p_bank_account text, p_vat_payer boolean, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_old jsonb;
  i     record;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  SELECT to_jsonb(s) - 'one' - 'updated_at' INTO v_old FROM app.billing_seller s FOR UPDATE;
  INSERT INTO app.billing_seller (name, register_no, address, phone, email, bank_name, bank_account, vat_payer)
  VALUES (p_name, p_register_no, p_address, p_phone, p_email, p_bank_name, p_bank_account, p_vat_payer)
  ON CONFLICT (one) DO UPDATE SET name = excluded.name, register_no = excluded.register_no, address = excluded.address, phone = excluded.phone,
    email = excluded.email, bank_name = excluded.bank_name, bank_account = excluded.bank_account, vat_payer = excluded.vat_payer, updated_at = now();
  PERFORM platform.audit(p_staff, 'seller.update', NULL, 'seller', NULL, btrim(p_reason), v_old,
                         (SELECT to_jsonb(s) - 'one' - 'updated_at' FROM app.billing_seller s));
  IF (v_old->>'vat_payer')::boolean IS DISTINCT FROM p_vat_payer THEN
    FOR i IN SELECT x.tenant_id, x.id FROM public.invoices x WHERE x.status = 'draft' ORDER BY x.tenant_id, x.id LOOP
      PERFORM platform.lock_invoices(i.tenant_id);
      PERFORM platform.sum_invoice(i.tenant_id, i.id);
    END LOOP;
  END IF;
END $$;
CREATE FUNCTION platform.get_billing_details(p_staff uuid, p_tenant uuid) RETURNS TABLE (legal_name text, register_no text, address text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_billing_view(p_staff);
  RETURN QUERY SELECT d.legal_name, d.register_no, d.address FROM public.tenant_billing_details d WHERE d.tenant_id = p_tenant;
END $$;
CREATE FUNCTION platform.set_billing_details(p_staff uuid, p_tenant uuid, p_legal_name text, p_register_no text, p_address text, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_old jsonb;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  PERFORM platform.tenant_month(p_tenant);
  SELECT to_jsonb(d) - 'tenant_id' - 'updated_at' INTO v_old FROM public.tenant_billing_details d WHERE d.tenant_id = p_tenant;
  INSERT INTO public.tenant_billing_details (tenant_id, legal_name, register_no, address) VALUES (p_tenant, p_legal_name, p_register_no, p_address)
  ON CONFLICT (tenant_id) DO UPDATE SET legal_name = excluded.legal_name, register_no = excluded.register_no, address = excluded.address, updated_at = now();
  PERFORM platform.audit(p_staff, 'billing_details.update', p_tenant, 'tenant', p_tenant::text, btrim(p_reason), v_old,
                         jsonb_build_object('legal_name', p_legal_name, 'register_no', p_register_no, 'address', p_address));
END $$;

-- Дотоод: нэхэмжлэлийг түгжиж авна. p_status NULL бол дурын төлөв.
CREATE FUNCTION platform.take_invoice(p_id uuid, p_status text) RETURNS public.invoices
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  r public.invoices;
BEGIN
  SELECT * INTO r FROM public.invoices i WHERE i.id = p_id;
  IF FOUND THEN
    PERFORM platform.lock_invoices(r.tenant_id);
    SELECT * INTO r FROM public.invoices i WHERE i.id = p_id;
  END IF;
  IF r.id IS NULL THEN RAISE EXCEPTION 'billing: нэхэмжлэл олдсонгүй' USING ERRCODE = 'P0002'; END IF;
  IF r.status <> p_status THEN
    RAISE EXCEPTION 'billing: %', CASE p_status WHEN 'draft' THEN 'нэхэмжлэл ноорог биш болсон' WHEN 'skipped' THEN 'алгассан нэхэмжлэл биш'
      ELSE 'нэхэмжлэл гараагүй байна' END USING ERRCODE = '55000';
  END IF;
  RETURN r;
END $$;

-- p_state: draft | open (төлөгдөөгүй, хэтэрснийг оруулаад) | overdue | paid | skipped | NULL (бүгд).
CREATE FUNCTION platform.list_invoices(p_staff uuid, p_state text, p_tenant uuid, p_before timestamptz, p_before_id uuid, p_limit integer)
  RETURNS TABLE (id uuid, tenant_id uuid, tenant_name text, kind text, status text, month text, number text, corrects_number text, issued_on date,
                 due_on date, total numeric, outstanding numeric, overdue boolean, created_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_billing_view(p_staff);
  RETURN QUERY
  SELECT i.id, i.tenant_id, t.name, i.kind, i.status, to_char(i.month, 'YYYY-MM'), i.number, o.number, i.issued_on, i.due_on, i.total,
         CASE WHEN i.status = 'issued' AND i.kind <> 'correction' THEN b.outstanding END,
         i.status = 'issued' AND i.kind <> 'correction' AND b.outstanding > 0 AND i.due_on < app.invoice_today(), i.created_at
    FROM public.invoices i
    JOIN public.tenants t ON t.id = i.tenant_id
    LEFT JOIN public.invoices o ON o.tenant_id = i.tenant_id AND o.id = i.corrects_id
    CROSS JOIN LATERAL app.invoice_balance(i.tenant_id, i.id) b
   WHERE (p_tenant IS NULL OR i.tenant_id = p_tenant)
     AND (p_before IS NULL OR (i.created_at, i.id) < (p_before, p_before_id))
     AND CASE p_state WHEN 'draft' THEN i.status = 'draft' WHEN 'skipped' THEN i.status = 'skipped'
                      WHEN 'open' THEN i.status = 'issued' AND i.kind <> 'correction' AND b.outstanding > 0
                      WHEN 'overdue' THEN i.status = 'issued' AND i.kind <> 'correction' AND b.outstanding > 0 AND i.due_on < app.invoice_today()
                      WHEN 'paid' THEN i.status = 'issued' AND i.kind <> 'correction' AND b.outstanding <= 0
                      ELSE true END
   ORDER BY i.created_at DESC, i.id DESC LIMIT least(greatest(p_limit, 1), 101);
END $$;
CREATE FUNCTION platform.invoice_summary(p_staff uuid)
  RETURNS TABLE (drafts integer, draft_total numeric, open integer, open_total numeric, overdue integer, overdue_total numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_billing_view(p_staff);
  RETURN QUERY
  SELECT count(*) FILTER (WHERE i.status = 'draft')::integer, coalesce(sum(i.total) FILTER (WHERE i.status = 'draft'), 0),
         count(*) FILTER (WHERE x.due)::integer, coalesce(sum(b.outstanding) FILTER (WHERE x.due), 0),
         count(*) FILTER (WHERE x.due AND i.due_on < app.invoice_today())::integer,
         coalesce(sum(b.outstanding) FILTER (WHERE x.due AND i.due_on < app.invoice_today()), 0)
    FROM public.invoices i
    CROSS JOIN LATERAL app.invoice_balance(i.tenant_id, i.id) b
    CROSS JOIN LATERAL (SELECT i.status = 'issued' AND i.kind <> 'correction' AND b.outstanding > 0 AS due) x
   WHERE i.status <> 'skipped';
END $$;
CREATE FUNCTION platform.get_invoice(p_staff uuid, p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  i public.invoices;
BEGIN
  PERFORM platform.need_billing_view(p_staff);
  SELECT * INTO i FROM public.invoices x WHERE x.id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'billing: нэхэмжлэл олдсонгүй' USING ERRCODE = 'P0002'; END IF;
  RETURN app.invoice_doc(i.tenant_id, i.id) || jsonb_build_object(
    -- Ноорогт одоогийн мэдээлэл: гаргахад яг юу хуулагдахыг харуулна.
    'seller', coalesce(i.seller, (SELECT to_jsonb(s) - 'one' - 'updated_at' - 'vat_payer' FROM app.billing_seller s)),
    'buyer', coalesce(i.buyer, platform.invoice_buyer(i.tenant_id)),
    'tenant_name', (SELECT t.name FROM public.tenants t WHERE t.id = i.tenant_id),
    'tenant_status', (SELECT t.status FROM public.tenants t WHERE t.id = i.tenant_id),
    'balance', (SELECT to_jsonb(b) FROM app.invoice_balance(i.tenant_id, i.id) b),
    'overdue', i.status = 'issued' AND i.kind <> 'correction' AND i.due_on < app.invoice_today()
               AND (SELECT b.outstanding > 0 FROM app.invoice_balance(i.tenant_id, i.id) b),
    -- Үнэгүй тул ноорогт ороогүй: энэ сарынх бол гаргахаас өмнө үнэ тогтооно.
    'unpriced', CASE WHEN i.kind = 'monthly' AND i.status = 'draft' THEN
      (SELECT coalesce(jsonb_agg(DISTINCT d.item), '[]') FROM app.invoice_delta(i.tenant_id, i.month) d WHERE d.price IS NULL AND d.month = i.month)
      ELSE '[]' END,
    'corrections', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'number', c.number, 'status', c.status, 'total', c.total) ORDER BY c.created_at), '[]')
                      FROM public.invoices c WHERE c.tenant_id = i.tenant_id AND c.corrects_id = i.id AND c.status <> 'skipped'),
    'payments', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'paid_on', p.paid_on, 'amount', p.amount, 'method', p.method,
                          'reference', p.reference, 'staff_name', s.display_name, 'voided', p.voided_at IS NOT NULL) ORDER BY p.paid_on, p.created_at), '[]')
                   FROM public.invoice_payments p JOIN platform.staff s ON s.id = p.created_by WHERE p.tenant_id = i.tenant_id AND p.invoice_id = i.id),
    'mails', (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', m.kind, 'state', m.state, 'email', u.email, 'sent_at', m.sent_at, 'error', m.error)
                       ORDER BY m.created_at, u.email), '[]')
                FROM public.invoice_mails m JOIN public.users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
               WHERE m.tenant_id = i.tenant_id AND m.invoice_id = i.id));
END $$;
CREATE FUNCTION platform.invoice_buyer(p_tenant uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('name', coalesce(d.legal_name, t.name), 'register_no', d.register_no, 'address', d.address)
    FROM public.tenants t LEFT JOIN public.tenant_billing_details d ON d.tenant_id = t.id WHERE t.id = p_tenant
$$;
CREATE FUNCTION platform.invoice_units(p_staff uuid, p_id uuid)
  RETURNS TABLE (month text, unit_id uuid, unit_name text, plate_number text, item text, amount numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_billing_view(p_staff);
  RETURN QUERY SELECT x.* FROM public.invoices i CROSS JOIN LATERAL app.invoice_units(i.tenant_id, i.id) x WHERE i.id = p_id;
END $$;

-- Гар нэхэмжлэл (төхөөрөмж, суурилуулалт) эсвэл гарсан нэхэмжлэлийн залруулга: хоосон ноорог үүсгэнэ.
CREATE FUNCTION platform.create_invoice(p_staff uuid, p_tenant uuid, p_corrects uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  o    public.invoices;
  v_id uuid;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  PERFORM platform.tenant_month(p_tenant);
  IF p_corrects IS NOT NULL THEN
    o := platform.take_invoice(p_corrects, 'issued');
    IF o.tenant_id <> p_tenant THEN RAISE EXCEPTION 'billing: нэхэмжлэл олдсонгүй' USING ERRCODE = 'P0002'; END IF;
    IF o.kind = 'correction' THEN RAISE EXCEPTION 'billing: залруулгыг эх нэхэмжлэл дээр нь хийнэ' USING ERRCODE = '55000'; END IF;
    IF EXISTS (SELECT 1 FROM public.invoices c WHERE c.tenant_id = p_tenant AND c.corrects_id = p_corrects AND c.status = 'draft') THEN
      RAISE EXCEPTION 'billing: энэ нэхэмжлэлд гаргаагүй залруулга бий' USING ERRCODE = '55000';
    END IF;
  END IF;
  INSERT INTO public.invoices (tenant_id, kind, corrects_id) VALUES (p_tenant, CASE WHEN p_corrects IS NULL THEN 'manual' ELSE 'correction' END, p_corrects)
  RETURNING id INTO v_id;
  PERFORM platform.sum_invoice(p_tenant, v_id);
  PERFORM platform.audit(p_staff, 'invoice.create', p_tenant, 'invoice', v_id::text, btrim(p_reason), NULL,
                         jsonb_build_object('kind', CASE WHEN p_corrects IS NULL THEN 'manual' ELSE 'correction' END, 'corrects', o.number));
  RETURN v_id;
END $$;
-- Гар мөрүүдийг бүхлээр нь солино: [{description, quantity, price}].
CREATE FUNCTION platform.set_invoice_lines(p_staff uuid, p_id uuid, p_lines jsonb, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  i     public.invoices;
  v_old jsonb;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  i := platform.take_invoice(p_id, 'draft');
  SELECT coalesce(jsonb_agg(jsonb_build_object('description', l.description, 'quantity', l.quantity, 'price', l.price) ORDER BY l.position), '[]')
    INTO v_old FROM public.invoice_lines l WHERE l.tenant_id = i.tenant_id AND l.invoice_id = i.id AND l.kind = 'manual';
  DELETE FROM public.invoice_lines l WHERE l.tenant_id = i.tenant_id AND l.invoice_id = i.id AND l.kind = 'manual';
  INSERT INTO public.invoice_lines (tenant_id, invoice_id, position, kind, description, quantity, price)
  SELECT i.tenant_id, i.id, x.n, 'manual', btrim(x.line->>'description'), (x.line->>'quantity')::integer, (x.line->>'price')::numeric
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY x (line, n);
  PERFORM platform.sum_invoice(i.tenant_id, i.id);
  PERFORM platform.audit(p_staff, 'invoice.lines', i.tenant_id, 'invoice', i.id::text, btrim(p_reason),
                         jsonb_build_object('lines', v_old), jsonb_build_object('lines', p_lines));
END $$;
-- p_total: ажилтны шалгасан дүн. Хооронд нь машин нэмэгдэж ноорог өөрчлөгдсөн бол гаргахгүй.
CREATE FUNCTION platform.issue_invoice(p_staff uuid, p_id uuid, p_total numeric, p_reason text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  i        public.invoices;
  v_today  date := app.invoice_today();
  v_seller jsonb;
  v_n      integer;
  v_number text;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  -- Эхлээд нэхэмжлэгчийг түгжинэ: шалгасан дүнгээс хойш НӨАТ-ын хувь өөрчлөгдөхгүй. set_seller ижил дараалалтай.
  SELECT to_jsonb(s) - 'one' - 'updated_at' - 'vat_payer' INTO v_seller FROM app.billing_seller s FOR SHARE;
  i := platform.take_invoice(p_id, 'draft');
  IF NOT EXISTS (SELECT 1 FROM public.invoice_lines l WHERE l.tenant_id = i.tenant_id AND l.invoice_id = i.id) THEN
    RAISE EXCEPTION 'billing: мөргүй нэхэмжлэл гаргахгүй' USING ERRCODE = '55000';
  END IF;
  IF i.total IS DISTINCT FROM p_total THEN
    RAISE EXCEPTION 'billing: ноорогийн дүн өөрчлөгдсөн, дахин шалгана уу' USING ERRCODE = '55000';
  END IF;
  IF i.kind = 'correction' THEN
    IF i.total = 0 THEN RAISE EXCEPTION 'billing: залруулгын дүн 0 байна' USING ERRCODE = '55000'; END IF;
    IF (SELECT o.total + b.corrections FROM public.invoices o CROSS JOIN LATERAL app.invoice_balance(o.tenant_id, o.id) b
         WHERE o.tenant_id = i.tenant_id AND o.id = i.corrects_id) + i.total < 0 THEN
      RAISE EXCEPTION 'billing: залруулга эх нэхэмжлэлийн дүнгээс их байна' USING ERRCODE = '55000';
    END IF;
  ELSIF i.total < 0 THEN
    RAISE EXCEPTION 'billing: дүн сөрөг байна, өмнөх нэхэмжлэлд залруулга гаргана' USING ERRCODE = '55000';
  END IF;
  IF i.kind = 'monthly' AND EXISTS (SELECT 1 FROM app.invoice_delta(i.tenant_id, i.month) d
       WHERE d.price IS NULL AND d.month = i.month AND d.month >= platform.tenant_month(i.tenant_id)) THEN
    RAISE EXCEPTION 'billing: үнэ тогтоогоогүй үйлчилгээ байна' USING ERRCODE = '55000';
  END IF;
  IF v_seller IS NULL THEN RAISE EXCEPTION 'billing: нэхэмжлэгчийн мэдээлэл оруулаагүй байна' USING ERRCODE = '55000'; END IF;
  INSERT INTO app.invoice_counters AS c (year, last) VALUES (extract(year FROM v_today)::integer, 1)
  ON CONFLICT (year) DO UPDATE SET last = c.last + 1 RETURNING c.last INTO v_n;
  v_number := format('N%s-%s', extract(year FROM v_today), lpad(v_n::text, greatest(5, length(v_n::text)), '0'));
  UPDATE public.invoices x SET status = 'issued', number = v_number, issued_at = now(), issued_on = v_today, due_on = v_today + 14,
         seller = v_seller, buyer = platform.invoice_buyer(i.tenant_id)
   WHERE x.tenant_id = i.tenant_id AND x.id = i.id;
  PERFORM platform.queue_invoice_mail(i.tenant_id, i.id, 'issued');
  PERFORM platform.audit(p_staff, 'invoice.issue', i.tenant_id, 'invoice', i.id::text, btrim(p_reason), NULL,
                         jsonb_build_object('number', v_number, 'total', i.total));
  RETURN v_number;
END $$;
CREATE FUNCTION platform.skip_invoice(p_staff uuid, p_id uuid, p_skip boolean, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  i public.invoices;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  i := platform.take_invoice(p_id, CASE WHEN p_skip THEN 'draft' ELSE 'skipped' END);
  UPDATE public.invoices x SET status = CASE WHEN p_skip THEN 'skipped' ELSE 'draft' END WHERE x.tenant_id = i.tenant_id AND x.id = i.id;
  IF NOT p_skip THEN
    PERFORM platform.rebuild_drafts(i.tenant_id);
    PERFORM platform.sum_invoice(i.tenant_id, i.id);
  END IF;
  PERFORM platform.audit(p_staff, CASE WHEN p_skip THEN 'invoice.skip' ELSE 'invoice.reopen' END, i.tenant_id, 'invoice', i.id::text,
                         btrim(p_reason), NULL, jsonb_build_object('total', i.total));
END $$;
-- Үнэ, машин өөрчилсний дараа хүлээлгүй шинэчлэх. Мөнгөн дүн тогтоохгүй тул шалтгаан, аудит хэрэггүй.
CREATE FUNCTION platform.refresh_invoice(p_staff uuid, p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  i public.invoices;
BEGIN
  PERFORM platform.need_billing(p_staff, 'шинэчлэх');
  i := platform.take_invoice(p_id, 'draft');
  IF i.kind = 'monthly' THEN PERFORM platform.rebuild_drafts(i.tenant_id); ELSE PERFORM platform.sum_invoice(i.tenant_id, i.id); END IF;
END $$;
CREATE FUNCTION platform.add_payment(p_staff uuid, p_id uuid, p_paid_on date, p_amount numeric, p_method text, p_reference text, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  i     public.invoices;
  v_due numeric;
  v_id  uuid;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  i := platform.take_invoice(p_id, 'issued');
  IF i.kind = 'correction' THEN RAISE EXCEPTION 'billing: төлбөрийг эх нэхэмжлэлд бүртгэнэ' USING ERRCODE = '55000'; END IF;
  IF p_paid_on > app.invoice_today() OR p_paid_on < i.issued_on - 365 THEN
    RAISE EXCEPTION 'billing: төлсөн өдөр буруу' USING ERRCODE = '22023';
  END IF;
  SELECT b.outstanding INTO v_due FROM app.invoice_balance(i.tenant_id, i.id) b;
  -- Илүү тэг нэмэх алдаанаас сэргийлнэ. Нэг шилжүүлгээр хэд хэдийг төлсөн бол нэхэмжлэл бүрд нь хуваана.
  IF p_amount > v_due THEN RAISE EXCEPTION 'billing: төлбөр үлдэгдлээс их байна' USING ERRCODE = '55000'; END IF;
  -- Сүлжээ тасраад дахин дарсан хэсэгчилсэн төлбөр хоёр бүртгэгдэхгүй. Үнэхээр хоёр ижил гүйлгээ бол утгаар нь ялгана.
  IF EXISTS (SELECT 1 FROM public.invoice_payments x WHERE x.tenant_id = i.tenant_id AND x.invoice_id = i.id AND x.voided_at IS NULL
              AND x.paid_on = p_paid_on AND x.amount = p_amount AND x.method = p_method AND x.reference IS NOT DISTINCT FROM p_reference) THEN
    RAISE EXCEPTION 'billing: ижил төлбөр бүртгэгдсэн байна, өөр гүйлгээ бол утгыг нь ялгаж бичнэ' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.invoice_payments (tenant_id, invoice_id, paid_on, amount, method, reference, created_by)
  VALUES (i.tenant_id, i.id, p_paid_on, p_amount, p_method, p_reference, p_staff) RETURNING id INTO v_id;
  PERFORM platform.audit(p_staff, 'payment.add', i.tenant_id, 'invoice', i.id::text, btrim(p_reason), NULL,
                         jsonb_build_object('number', i.number, 'amount', p_amount, 'paid_on', p_paid_on, 'method', p_method, 'reference', p_reference));
  RETURN v_id;
END $$;
CREATE FUNCTION platform.void_payment(p_staff uuid, p_payment uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  p public.invoice_payments;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  UPDATE public.invoice_payments x SET voided_at = now() WHERE x.id = p_payment AND x.voided_at IS NULL RETURNING * INTO p;
  IF p.id IS NULL THEN RAISE EXCEPTION 'billing: төлбөр олдсонгүй' USING ERRCODE = 'P0002'; END IF;
  PERFORM platform.audit(p_staff, 'payment.void', p.tenant_id, 'invoice', p.invoice_id::text, btrim(p_reason),
                         jsonb_build_object('amount', p.amount, 'paid_on', p.paid_on, 'reference', p.reference), NULL);
END $$;
CREATE FUNCTION platform.set_ebarimt(p_staff uuid, p_id uuid, p_ebarimt text, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  i public.invoices;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  i := platform.take_invoice(p_id, 'issued');
  UPDATE public.invoices x SET ebarimt_id = p_ebarimt WHERE x.tenant_id = i.tenant_id AND x.id = i.id;
  PERFORM platform.audit(p_staff, 'invoice.ebarimt', i.tenant_id, 'invoice', i.id::text, btrim(p_reason),
                         jsonb_build_object('ebarimt_id', i.ebarimt_id), jsonb_build_object('ebarimt_id', p_ebarimt));
END $$;
-- Дахин илгээх: бүтэлгүйтсэн, эсвэл харилцагч аваагүй гэвэл. Шинээр эрх авсан хүнд ч очно.
CREATE FUNCTION platform.resend_invoice(p_staff uuid, p_id uuid, p_reason text) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  i public.invoices;
  n integer;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  i := platform.take_invoice(p_id, 'issued');
  UPDATE public.invoice_mails m SET state = 'pending', attempts = 0, due_at = now(), created_at = now(), error = NULL, sent_at = NULL
   WHERE m.tenant_id = i.tenant_id AND m.invoice_id = i.id AND m.kind = 'issued' AND m.state <> 'pending';
  PERFORM platform.queue_invoice_mail(i.tenant_id, i.id, 'issued');
  SELECT count(*)::integer INTO n FROM public.invoice_mails m
   WHERE m.tenant_id = i.tenant_id AND m.invoice_id = i.id AND m.kind = 'issued' AND m.state = 'pending';
  IF n = 0 THEN RAISE EXCEPTION 'billing: төлбөр хариуцсан, и-мэйлтэй хэрэглэгч алга' USING ERRCODE = '55000'; END IF;
  PERFORM platform.audit(p_staff, 'invoice.resend', i.tenant_id, 'invoice', i.id::text, btrim(p_reason), NULL, NULL);
  RETURN n;
END $$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  GRANT CREATE ON SCHEMA app, platform TO gps_platform_owner;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE (n.nspname = 'platform' AND p.proname IN ('lock_invoices', 'sum_invoice', 'rebuild_drafts', 'queue_invoice_mail', 'get_seller', 'set_seller',
                     'get_billing_details', 'set_billing_details', 'take_invoice', 'list_invoices', 'invoice_summary', 'get_invoice', 'invoice_buyer',
                     'invoice_units', 'create_invoice', 'set_invoice_lines', 'issue_invoice', 'skip_invoice', 'refresh_invoice', 'add_payment',
                     'void_payment', 'set_ebarimt', 'resend_invoice'))
               OR (n.nspname = 'app' AND p.proname IN ('open_invoice_drafts', 'queue_invoice_reminders', 'claim_invoice_mails', 'invoice_mail_units',
                     'finish_invoice_mail', 'invoice_mail_backlog')) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_platform_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  REVOKE CREATE ON SCHEMA app, platform FROM gps_platform_owner;
END $$;
REVOKE EXECUTE ON FUNCTION app.tg_invoice_frozen(), app.tg_invoice_part_frozen(), app.invoice_item_label(text), app.invoice_delta(uuid, date),
  app.invoice_balance(uuid, uuid), app.invoice_today(), app.invoice_doc(uuid, uuid), app.invoice_units(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoice_item_label(text), app.invoice_delta(uuid, date), app.invoice_balance(uuid, uuid), app.invoice_today(),
  app.invoice_doc(uuid, uuid), app.invoice_units(uuid, uuid) TO gps_platform_owner;
GRANT EXECUTE ON FUNCTION app.invoice_balance(uuid, uuid), app.invoice_today(), app.invoice_doc(uuid, uuid), app.invoice_units(uuid, uuid) TO gps_app;
GRANT EXECUTE ON FUNCTION app.open_invoice_drafts(uuid, integer), app.queue_invoice_reminders() TO gps_reports;
GRANT EXECUTE ON FUNCTION app.claim_invoice_mails(integer), app.invoice_mail_units(uuid, uuid), app.invoice_mail_backlog(),
  app.finish_invoice_mail(uuid, uuid, text, uuid, integer, boolean, boolean, text) TO gps_notify;
GRANT EXECUTE ON FUNCTION platform.get_seller(uuid), platform.set_seller(uuid, text, text, text, text, text, text, text, boolean, text),
  platform.get_billing_details(uuid, uuid), platform.set_billing_details(uuid, uuid, text, text, text, text),
  platform.list_invoices(uuid, text, uuid, timestamptz, uuid, integer), platform.invoice_summary(uuid), platform.get_invoice(uuid, uuid),
  platform.invoice_units(uuid, uuid), platform.create_invoice(uuid, uuid, uuid, text), platform.set_invoice_lines(uuid, uuid, jsonb, text),
  platform.issue_invoice(uuid, uuid, numeric, text), platform.skip_invoice(uuid, uuid, boolean, text), platform.refresh_invoice(uuid, uuid),
  platform.add_payment(uuid, uuid, date, numeric, text, text, text), platform.void_payment(uuid, uuid, text),
  platform.set_ebarimt(uuid, uuid, text, text), platform.resend_invoice(uuid, uuid, text) TO gps_platform;

-- migrate:down
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE (n.nspname = 'platform' AND p.proname IN ('lock_invoices', 'sum_invoice', 'rebuild_drafts', 'queue_invoice_mail', 'get_seller', 'set_seller',
                     'get_billing_details', 'set_billing_details', 'take_invoice', 'list_invoices', 'invoice_summary', 'get_invoice', 'invoice_buyer',
                     'invoice_units', 'create_invoice', 'set_invoice_lines', 'issue_invoice', 'skip_invoice', 'refresh_invoice', 'add_payment',
                     'void_payment', 'set_ebarimt', 'resend_invoice'))
               OR (n.nspname = 'app' AND p.proname IN ('open_invoice_drafts', 'queue_invoice_reminders', 'claim_invoice_mails', 'invoice_mail_units',
                     'finish_invoice_mail', 'invoice_mail_backlog', 'invoice_item_label', 'invoice_delta', 'invoice_balance', 'invoice_today',
                     'invoice_doc', 'invoice_units')) LOOP
    EXECUTE format('DROP FUNCTION %s CASCADE', f);
  END LOOP;
END $$;
DROP TABLE invoice_mails, invoice_payments, invoice_charges, invoice_lines, invoices, tenant_billing_details, app.invoice_counters, app.billing_seller;
DROP FUNCTION app.tg_invoice_frozen(), app.tg_invoice_part_frozen();
