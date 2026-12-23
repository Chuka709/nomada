-- Модуль ба үнэ (M09, ADR-0024 §2–3).
--
-- 1. tenant_modules — байгууллагад асаалттай модуль. ends_on (байгууллагын цагаар, сарын 1) = цуцлагдсан: тэр өдрөөс хаалттай.
--    Унтрахад өгөгдөл устахгүй. Шинэ байгууллага бүх модультай үүсдэг (trigger); create_tenant гэрээнд байхгүйг нь хасна.
-- 2. price_list (бүгдэд), tenant_prices (гэрээний үнэ). Үнэ зөвхөн сарын 1-нээс, өнгөрсөн сарынх өөрчлөгдөхгүй.
-- 3. module_requests — эзний хүсэлт; батлахад л модуль асна, цуцлагдана.
-- 4. billing_module_months — тухайн сард нэг ч өдөр асаалттай байсан модуль: нэхэмжлэлийн тоо үүнээс.
-- 5. Унтарсан модулийн арын ажил зогсоно: анхааруулга, webhook, хуваарьт тайлан. API-г guard хаана (@NeedsModule).

-- migrate:up
CREATE DOMAIN app.module AS text CONSTRAINT module_known
  CHECK (VALUE IN ('alerts', 'reports', 'delivery', 'commands', 'integration'));

CREATE TABLE tenant_modules (
  tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  module     app.module  NOT NULL,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  ends_on    date        CHECK (extract(day FROM ends_on) = 1),
  PRIMARY KEY (tenant_id, module)
);
CREATE TABLE billing_module_months (
  tenant_id  uuid        NOT NULL,
  month      date        NOT NULL CHECK (extract(day FROM month) = 1),
  module     app.module  NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, month, module),
  FOREIGN KEY (tenant_id, module) REFERENCES tenant_modules (tenant_id, module) ON DELETE CASCADE
);
-- НӨАТ-гүй, бүхэл ₮. item: 'unit' (машины сарын үнэ) эсвэл модуль. basis: машин тутамд | байгууллагад тогтмол.
-- Байгууллагын өгөгдөл биш, бүгдэд нэг тул app схемд (app.device_models шиг).
CREATE TABLE app.price_list (
  item           text          NOT NULL CHECK (item IN ('unit', 'alerts', 'reports', 'delivery', 'commands', 'integration')),
  effective_from date          NOT NULL CHECK (extract(day FROM effective_from) = 1),
  basis          text          NOT NULL CHECK (basis IN ('unit', 'tenant')),
  amount         numeric(12,0) NOT NULL CHECK (amount >= 0),
  created_at     timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (item, effective_from),
  CHECK (item <> 'unit' OR basis = 'unit')
);
CREATE TABLE tenant_prices (
  tenant_id      uuid          NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  item           text          NOT NULL CHECK (item IN ('unit', 'alerts', 'reports', 'delivery', 'commands', 'integration')),
  effective_from date          NOT NULL CHECK (extract(day FROM effective_from) = 1),
  -- Хоёулаа NULL: гэрээний үнэ дуусаж, үнийн жагсаалт руу буцна.
  basis          text          CHECK (basis IN ('unit', 'tenant')),
  amount         numeric(12,0) CHECK (amount >= 0),
  created_at     timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, item, effective_from),
  CHECK ((basis IS NULL) = (amount IS NULL) AND (item <> 'unit' OR basis IS NULL OR basis = 'unit'))
);
CREATE TABLE module_requests (
  id            uuid          NOT NULL DEFAULT gen_random_uuid(),
  tenant_id     uuid          NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  module        app.module    NOT NULL,
  action        text          NOT NULL CHECK (action IN ('enable', 'cancel')),
  status        text          NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  -- Хүсэлт илгээхэд харсан үнэ: дараа нь маргаан гарвал нотолгоо.
  basis         text          CHECK (basis IN ('unit', 'tenant')),
  amount        numeric(12,0),
  note          text          CHECK (length(note) BETWEEN 1 AND 1000),
  requested_by  uuid,
  requested_at  timestamptz   NOT NULL DEFAULT now(),
  decided_at    timestamptz,
  -- Татгалзсан шалтгаан: харилцагчид харагдана.
  decision_note text          CHECK (length(decision_note) BETWEEN 1 AND 1000),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (requested_by),
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CHECK (action <> 'enable' OR (basis IS NOT NULL AND amount IS NOT NULL))
);
CREATE UNIQUE INDEX module_requests_pending_key ON module_requests (tenant_id, module) WHERE status = 'pending';
CREATE INDEX module_requests_queue_idx ON module_requests (requested_at, id) WHERE status = 'pending';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_modules', 'billing_module_months', 'tenant_prices', 'module_requests'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I FOR SELECT TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))', t);
    EXECUTE format('CREATE POLICY platform_owner_all ON public.%I TO gps_platform_owner USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT ON public.%I TO gps_app', t);
  END LOOP;
END $$;
GRANT SELECT ON app.price_list TO gps_app;
-- Апп зөвхөн хүсэлт илгээж, хүлээгдэж буйг буцаана. Батлах нь зөвхөн platform.decide_module_request.
CREATE POLICY tenant_insert ON module_requests FOR INSERT TO gps_app
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND status = 'pending');
CREATE POLICY tenant_withdraw ON module_requests FOR UPDATE TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND status = 'pending')
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND status = 'withdrawn');
GRANT INSERT (tenant_id, module, action, basis, amount, note, requested_by), UPDATE (status, decided_at) ON module_requests TO gps_app;

-- Арын процессуудад (RLS-гүй хандах функцүүдийн дотор). gps_app-д олгохгүй: өөр байгууллагын төлөв харагдана.
CREATE FUNCTION app.module_active(p_tenant uuid, p_module text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.tenant_modules m JOIN public.tenants t ON t.id = m.tenant_id
                  WHERE m.tenant_id = p_tenant AND m.module::text = p_module
                    AND (m.ends_on IS NULL OR m.ends_on > (now() AT TIME ZONE t.timezone)::date))
$$;

-- Тухайн сард үйлчлэх үнэ: гэрээний, үгүй бол жагсаалтын. Дуудсан хүний эрхээр (RLS) ажиллана. Үнэ тогтоогоогүй бол мөргүй.
-- ROWS 1: анхны таамаг (1000 мөр) нь жижиг асуулгад JIT асааж, 0.7 секунд нэмдэг.
CREATE FUNCTION app.price_on(p_tenant uuid, p_item text, p_month date)
  RETURNS TABLE (basis text, amount numeric, contract boolean)
  LANGUAGE sql STABLE ROWS 1 SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(c.basis, l.basis), coalesce(c.amount, l.amount), c.amount IS NOT NULL
    FROM (VALUES (1)) one
    LEFT JOIN LATERAL (SELECT x.basis, x.amount FROM public.tenant_prices x
                        WHERE x.tenant_id = p_tenant AND x.item = p_item AND x.effective_from <= p_month
                        ORDER BY x.effective_from DESC LIMIT 1) c ON true
    LEFT JOIN LATERAL (SELECT x.basis, x.amount FROM app.price_list x
                        WHERE x.item = p_item AND x.effective_from <= p_month
                        ORDER BY x.effective_from DESC LIMIT 1) l ON true
   WHERE coalesce(c.amount, l.amount) IS NOT NULL
$$;
-- Дараагийн өөрчлөлт: одоогийнхоос ялгаатай хамгийн ойрын сар.
CREATE FUNCTION app.next_price(p_tenant uuid, p_item text, p_month date)
  RETURNS TABLE (effective_from date, basis text, amount numeric)
  LANGUAGE sql STABLE ROWS 1 SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.day, p.basis, p.amount
    FROM (SELECT x.effective_from AS day FROM public.tenant_prices x
           WHERE x.tenant_id = p_tenant AND x.item = p_item AND x.effective_from > p_month
          UNION
          SELECT x.effective_from FROM app.price_list x WHERE x.item = p_item AND x.effective_from > p_month) d
    CROSS JOIN LATERAL app.price_on(p_tenant, p_item, d.day) p
   WHERE NOT EXISTS (SELECT 1 FROM app.price_on(p_tenant, p_item, p_month) n WHERE n.basis = p.basis AND n.amount = p.amount)
   ORDER BY d.day LIMIT 1
$$;

CREATE FUNCTION app.tg_tenant_modules_default() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO public.tenant_modules (tenant_id, module)
  SELECT NEW.id, m FROM unnest(ARRAY['alerts', 'reports', 'delivery', 'commands', 'integration']) m;
  RETURN NULL;
END $$;
CREATE TRIGGER tenants_modules AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION app.tg_tenant_modules_default();

-- Асаасан сар бүтнээр. Нэг сард унтрааж, дахин асаахад нэг л удаа.
CREATE FUNCTION app.tg_module_billing() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO public.billing_module_months (tenant_id, month, module)
  SELECT t.id, m.month, NEW.module
    FROM public.tenants t CROSS JOIN LATERAL (SELECT date_trunc('month', now() AT TIME ZONE t.timezone)::date AS month) m
   WHERE t.id = NEW.tenant_id AND t.status <> 'suspended' AND (NEW.ends_on IS NULL OR NEW.ends_on > m.month)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER tenant_modules_billing AFTER INSERT OR UPDATE ON tenant_modules
  FOR EACH ROW EXECUTE FUNCTION app.tg_module_billing();

CREATE OR REPLACE FUNCTION app.open_billing_month() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
  k integer;
BEGIN
  INSERT INTO public.billing_unit_months (tenant_id, month, unit_id)
  SELECT u.tenant_id, m.month, u.id
    FROM public.tenants t
    CROSS JOIN LATERAL (SELECT date_trunc('month', now() AT TIME ZONE t.timezone)::date AS month) m
    JOIN public.units u ON u.tenant_id = t.id AND u.status <> 'deleted'
   WHERE t.status <> 'suspended'
     AND NOT EXISTS (SELECT 1 FROM public.billing_unit_months b
                      WHERE b.tenant_id = u.tenant_id AND b.month = m.month AND b.unit_id = u.id)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO public.billing_module_months (tenant_id, month, module)
  SELECT x.tenant_id, m.month, x.module
    FROM public.tenants t
    CROSS JOIN LATERAL (SELECT date_trunc('month', now() AT TIME ZONE t.timezone)::date AS month) m
    JOIN public.tenant_modules x ON x.tenant_id = t.id AND (x.ends_on IS NULL OR x.ends_on > m.month)
   WHERE t.status <> 'suspended'
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS k = ROW_COUNT;
  RETURN n + k;
END $$;

-- Унтарсан модулийн мөр огт үүсэхгүй. Анхааруулга үүсэхгүй бол хүргэлт, цонхны мэдэгдэл ч гарахгүй.
CREATE FUNCTION app.tg_skip_without_module() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN CASE WHEN app.module_active(NEW.tenant_id, TG_ARGV[0]) THEN NEW END;
END $$;
CREATE TRIGGER alerts_module BEFORE INSERT ON alerts
  FOR EACH ROW EXECUTE FUNCTION app.tg_skip_without_module('alerts');
CREATE TRIGGER alert_deliveries_module BEFORE INSERT ON alert_deliveries
  FOR EACH ROW WHEN (NEW.channel = 'webhook') EXECUTE FUNCTION app.tg_skip_without_module('integration');

REVOKE EXECUTE ON FUNCTION app.module_active(uuid, text), app.price_on(uuid, text, date), app.next_price(uuid, text, date),
  app.tg_tenant_modules_default(), app.tg_module_billing(), app.tg_skip_without_module() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.module_active(uuid, text) TO gps_reports_writer;
GRANT EXECUTE ON FUNCTION app.price_on(uuid, text, date), app.next_price(uuid, text, date) TO gps_app, gps_platform_owner;

CREATE OR REPLACE FUNCTION app.enqueue_due_reports(p_limit integer) RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  s      record;
  r      record;
  v_at   timestamptz;
  v_next timestamptz;
  v_day  date;
  v_from date;
  v_to   date;
  v_err  text;
  v_n    integer := 0;
BEGIN
  FOR s IN
    SELECT x.*, t.timezone FROM public.report_schedules x JOIN public.tenants t ON t.id = x.tenant_id AND t.status = 'active'
     WHERE x.enabled AND x.next_run_at <= now() AND app.module_active(x.tenant_id, 'reports') ORDER BY x.next_run_at LIMIT p_limit FOR UPDATE OF x SKIP LOCKED
  LOOP
    v_at := greatest(s.next_run_at, now() - interval '62 days');
    LOOP
      v_next := app.next_report_time(s.frequency, s.weekday, s.month_day, s.hour, s.timezone, v_at);
      EXIT WHEN v_next > now();
      v_at := v_next;
    END LOOP;
    v_day := (v_at AT TIME ZONE s.timezone)::date;
    v_to := v_day - 1;
    v_from := v_to;
    IF s.frequency = 'weekly' THEN
      v_from := v_day - 7;
    ELSIF s.frequency = 'monthly' THEN
      v_from := (date_trunc('month', v_day) - interval '1 month')::date;
      v_to := date_trunc('month', v_day)::date - 1;
    END IF;
    FOR r IN SELECT c.user_id FROM public.report_schedule_recipients c
              WHERE c.tenant_id = s.tenant_id AND c.schedule_id = s.id ORDER BY c.user_id
    LOOP
      -- Нэг эвдэрсэн хуваарь бусад байгууллагын илгээлтийг зогсоохгүй.
      BEGIN
        v_err := app.enqueue_scheduled_report(s.tenant_id, s.id, r.user_id, v_from, v_to);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'хуваарь %: % %', s.id, SQLSTATE, SQLERRM;
        v_err := 'internal';
      END;
      UPDATE public.report_schedule_recipients c SET last_error = v_err
       WHERE c.tenant_id = s.tenant_id AND c.schedule_id = s.id AND c.user_id = r.user_id AND c.last_error IS DISTINCT FROM v_err;
    END LOOP;
    UPDATE public.report_schedules x SET next_run_at = v_next, last_run_at = now()
     WHERE x.tenant_id = s.tenant_id AND x.id = s.id;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION app.enqueue_scheduled_report(p_tenant uuid, p_schedule uuid, p_user uuid, p_from date, p_to date) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  tp       public.report_templates%ROWTYPE;
  v_perms  text[];
  v_tables text[];
  v_groups uuid[];
  v_picked uuid[];
  v_units  uuid[];
  v_names  text[];
BEGIN
  SELECT t.* INTO STRICT tp FROM public.report_templates t JOIN public.report_schedules s
      ON s.tenant_id = t.tenant_id AND s.template_id = t.id
   WHERE s.tenant_id = p_tenant AND s.id = p_schedule;
  SELECT array_agg(rp.permission::text) INTO v_perms
    FROM public.users u JOIN public.role_permissions rp ON rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.status = 'active';
  -- Байршил, захиалга харах эрхгүй бол тэдний хүснэгт орохгүй (api/src/reports/tables.ts TABLE_PERMISSION).
  SELECT array_agg(k ORDER BY n) INTO v_tables FROM unnest(tp.tables) WITH ORDINALITY x (k, n)
   WHERE (('positions.view' = ANY (v_perms) OR k NOT IN ('geofence_visits', 'events', 'last_data'))
     AND ('orders.manage' = ANY (v_perms) OR k NOT IN ('routes', 'route_stops')))
     -- Унтарсан модулийн хүснэгт орохгүй (api/src/reports/tables.ts TABLE_MODULE).
     AND (k NOT IN ('geofence_visits', 'events') OR app.module_active(p_tenant, 'alerts'))
     AND (k NOT IN ('routes', 'route_stops') OR app.module_active(p_tenant, 'delivery'));
  IF ('reports.view' = ANY (v_perms)) IS NOT TRUE OR v_tables IS NULL THEN
    RETURN 'no_access';
  END IF;

  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_groups FROM jsonb_array_elements_text(tp.scope -> 'group_ids') v;
  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_picked FROM jsonb_array_elements_text(tp.scope -> 'unit_ids') v;
  -- app.visible_unit_ids-тай ижил эрх; тэр нь tenant-ийг session-ы тохиргооноос авдаг, энд солих эрхгүй (ADR-0008).
  WITH RECURSIVE g AS (
    SELECT x.id FROM public.unit_groups x WHERE x.tenant_id = p_tenant AND x.id = ANY (v_groups)
    UNION
    SELECT c.id FROM public.unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = p_tenant
  ), mine AS (
    SELECT ug.group_id AS id FROM public.user_unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.user_id = p_user
    UNION
    SELECT c.id FROM public.unit_groups c JOIN mine ON c.parent_id = mine.id WHERE c.tenant_id = p_tenant
  ), un AS (
    SELECT u.id, u.name FROM public.units u
     WHERE u.tenant_id = p_tenant AND u.status <> 'deleted'
       AND ((SELECT x.unit_access FROM public.users x WHERE x.tenant_id = p_tenant AND x.id = p_user) = 'all'
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN mine ON mine.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
       AND ((tp.scope ->> 'all')::boolean OR u.id = ANY (v_picked)
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN g ON g.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
     ORDER BY u.name, u.id LIMIT 501
  ) SELECT array_agg(un.id ORDER BY un.name, un.id), array_agg(un.name ORDER BY un.name, un.id) FILTER (WHERE un.id = ANY (v_picked))
      INTO v_units, v_names FROM un;
  IF v_units IS NULL THEN
    RETURN 'no_units';
  ELSIF cardinality(v_units) > 500 THEN
    RETURN 'too_many_units';
  END IF;
  -- Нэр: API-ийн гараар захиалсантай ижил («A, B, C +2»).
  SELECT array_agg(x.name) || v_names INTO v_names
    FROM (SELECT ug.name FROM public.unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.id = ANY (v_groups) ORDER BY ug.name) x;

  INSERT INTO public.report_runs (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, options,
                                  schedule_id, schedule_name)
  SELECT p_tenant, p_user, v_tables, v_units,
         CASE WHEN (tp.scope ->> 'all')::boolean THEN 'Бүх машин'
              ELSE coalesce(nullif(left(array_to_string(v_names[1:3], ', '), 180), ''), 'Машин')
                   || CASE WHEN cardinality(v_names) > 3 THEN format(' +%s', cardinality(v_names) - 3) ELSE '' END END,
         p_from, p_to, t.timezone,
         CASE WHEN 'speeding' = ANY (v_tables) THEN jsonb_build_object('speed_limit_kmh', tp.options -> 'speed_limit_kmh') ELSE '{}' END
         || CASE WHEN 'geofence_visits' = ANY (v_tables) THEN jsonb_build_object('geofence_ids', tp.options -> 'geofence_ids') ELSE '{}' END,
         p_schedule, tp.name
    FROM public.tenants t WHERE t.id = p_tenant;
  RETURN NULL;
END $$;

-- Одоогийн бүх байгууллага бүх модультай: хэнийх ч хаагдахгүй. Энэ сараас бүртгэгдэнэ.
INSERT INTO tenant_modules (tenant_id, module)
SELECT t.id, m FROM tenants t CROSS JOIN unnest(ARRAY['alerts', 'reports', 'delivery', 'commands', 'integration']) m;

-- Байгууллагын үйлдлийн бүртгэлд (backfill-ийн дараа: анхны төлөв үйлдэл биш).
CREATE TRIGGER tenant_modules_audit_upd AFTER UPDATE OF enabled_at, ends_on ON tenant_modules
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('module', 'module', 'module', '', 'enabled_at,ends_on', '');
CREATE TRIGGER module_requests_audit_ins AFTER INSERT ON module_requests
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('module_request', 'id', 'module', '', 'action,status,note', '');
CREATE TRIGGER module_requests_audit_upd AFTER UPDATE OF status, decision_note ON module_requests
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('module_request', 'id', 'module', '', 'status,decision_note', '');

-- ---------- Платформын ажилтан ----------
GRANT USAGE ON SCHEMA app TO gps_platform_owner;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_modules TO gps_platform_owner;
GRANT SELECT, DELETE ON billing_module_months TO gps_platform_owner;
GRANT SELECT, INSERT, UPDATE ON app.price_list, tenant_prices TO gps_platform_owner;
GRANT SELECT, UPDATE (status, decided_at, decision_note) ON module_requests TO gps_platform_owner;

CREATE FUNCTION platform.need_billing(p_staff uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'finance']) THEN
    RAISE EXCEPTION 'billing: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'billing: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
END $$;
CREATE FUNCTION platform.need_billing_view(p_staff uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'finance', 'support']) THEN
    RAISE EXCEPTION 'billing: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
END $$;
CREATE FUNCTION platform.tenant_month(p_tenant uuid) RETURNS date
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v date;
BEGIN
  SELECT date_trunc('month', now() AT TIME ZONE t.timezone)::date INTO v FROM public.tenants t WHERE t.id = p_tenant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'billing: харилцагч олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  RETURN v;
END $$;
-- Эхлэх сар: дараагийн сараас хойш. Энэ сараас зөвхөн өмнө нь үнэгүй байсан бол (анхны үнэ).
CREATE FUNCTION platform.check_price(p_item text, p_basis text, p_amount numeric, p_from date, p_month date, p_first boolean)
  RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_item IS NULL OR p_item NOT IN ('unit', 'alerts', 'reports', 'delivery', 'commands', 'integration') THEN
    RAISE EXCEPTION 'billing: ийм модуль алга' USING ERRCODE = '22023';
  END IF;
  IF p_item = 'unit' AND p_basis = 'tenant' THEN
    RAISE EXCEPTION 'billing: машины үнэ зөвхөн машин тутамд' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL OR extract(day FROM p_from) <> 1 OR p_from < p_month OR p_from > p_month + interval '24 months' THEN
    RAISE EXCEPTION 'billing: үнэ сарын 1-нээс, 24 сар хүртэл урьдчилж' USING ERRCODE = '22023';
  END IF;
  IF p_from = p_month AND NOT p_first THEN
    RAISE EXCEPTION 'billing: энэ сарын үнэ тогтсон, дараа сараас өөрчилнө' USING ERRCODE = '55000';
  END IF;
END $$;

CREATE FUNCTION platform.list_prices(p_staff uuid)
  RETURNS TABLE (item text, effective_from date, basis text, amount numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_billing_view(p_staff);
  RETURN QUERY SELECT p.item, p.effective_from, p.basis, p.amount FROM app.price_list p ORDER BY p.item, p.effective_from DESC;
END $$;

CREATE FUNCTION platform.set_price(p_staff uuid, p_item text, p_basis text, p_amount numeric, p_from date, p_reason text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_month date := date_trunc('month', now() AT TIME ZONE 'Asia/Ulaanbaatar')::date;
  v_old   jsonb;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  PERFORM pg_advisory_xact_lock(hashtextextended('price_list', 0));
  PERFORM platform.check_price(p_item, p_basis, p_amount, p_from, v_month,
    NOT EXISTS (SELECT 1 FROM app.price_list p WHERE p.item = p_item AND p.effective_from <= v_month));
  SELECT jsonb_build_object('basis', p.basis, 'amount', p.amount) INTO v_old FROM app.price_list p
   WHERE p.item = p_item AND p.effective_from <= p_from ORDER BY p.effective_from DESC LIMIT 1;
  INSERT INTO app.price_list (item, effective_from, basis, amount) VALUES (p_item, p_from, p_basis, p_amount)
  ON CONFLICT (item, effective_from) DO UPDATE SET basis = excluded.basis, amount = excluded.amount, created_at = now();
  PERFORM platform.audit(p_staff, 'price.set', NULL, 'price', p_item, btrim(p_reason), v_old,
                         jsonb_build_object('basis', p_basis, 'amount', p_amount, 'from', p_from));
END $$;

-- p_amount NULL: гэрээний үнийг дуусгаж, жагсаалтын үнэ рүү буцаана.
CREATE FUNCTION platform.set_tenant_price(p_staff uuid, p_tenant uuid, p_item text, p_basis text, p_amount numeric, p_from date, p_reason text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_month date;
  v_old   jsonb;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  v_month := platform.tenant_month(p_tenant);
  PERFORM pg_advisory_xact_lock(hashtextextended('tenant_prices:' || p_tenant::text, 0));
  PERFORM platform.check_price(p_item, p_basis, p_amount, p_from, v_month,
    NOT EXISTS (SELECT 1 FROM public.tenant_prices p WHERE p.tenant_id = p_tenant AND p.item = p_item AND p.effective_from <= v_month));
  SELECT jsonb_build_object('basis', p.basis, 'amount', p.amount) INTO v_old FROM app.price_on(p_tenant, p_item, p_from) p;
  INSERT INTO public.tenant_prices (tenant_id, item, effective_from, basis, amount) VALUES (p_tenant, p_item, p_from, p_basis, p_amount)
  ON CONFLICT (tenant_id, item, effective_from) DO UPDATE SET basis = excluded.basis, amount = excluded.amount, created_at = now();
  PERFORM platform.audit(p_staff, 'tenant_price.set', p_tenant, 'price', p_item, btrim(p_reason), v_old,
                         jsonb_build_object('basis', p_basis, 'amount', p_amount, 'from', p_from));
END $$;

CREATE FUNCTION platform.tenant_modules(p_staff uuid, p_tenant uuid)
  RETURNS TABLE (item text, enabled boolean, ends_on date, basis text, amount numeric, contract boolean,
                 next_from date, next_basis text, next_amount numeric, quantity integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_month date;
BEGIN
  PERFORM platform.need_billing_view(p_staff);
  v_month := platform.tenant_month(p_tenant);
  RETURN QUERY
  SELECT i.item, i.item = 'unit' OR coalesce(app.module_active(p_tenant, i.item), false), m.ends_on, p.basis, p.amount,
         coalesce(p.contract, false), n.effective_from, n.basis, n.amount,
         -- Энэ сард бодогдох тоо; модуль энэ сард тооцогдохгүй бол 0.
         CASE WHEN i.item <> 'unit' AND NOT EXISTS (SELECT 1 FROM public.billing_module_months b
                    WHERE b.tenant_id = p_tenant AND b.month = v_month AND b.module::text = i.item) THEN 0
              WHEN p.basis = 'tenant' THEN 1
              ELSE (SELECT count(*)::integer FROM public.billing_unit_months b WHERE b.tenant_id = p_tenant AND b.month = v_month) END
    FROM unnest(ARRAY['unit', 'alerts', 'reports', 'delivery', 'commands', 'integration']) WITH ORDINALITY i (item, n)
    LEFT JOIN public.tenant_modules m ON m.tenant_id = p_tenant AND m.module::text = i.item
    LEFT JOIN LATERAL app.price_on(p_tenant, i.item, v_month) p ON true
    LEFT JOIN LATERAL app.next_price(p_tenant, i.item, v_month) n ON true
   ORDER BY i.n;
END $$;

-- Дотоод. Цуцлалт p_month (хүсэлт илгээсэн сар)-ын эцэст: батлах нь дараа сар болж хоцорсон ч илүү сар нэхэмжлэхгүй.
CREATE FUNCTION platform.switch_module(p_tenant uuid, p_module text, p_on boolean, p_month date) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_ends date := (p_month + interval '1 month')::date;
BEGIN
  IF p_on THEN
    INSERT INTO public.tenant_modules AS m (tenant_id, module) VALUES (p_tenant, p_module)
    ON CONFLICT (tenant_id, module) DO UPDATE
       SET ends_on = NULL,
           -- Цуцлалтыг хугацаанаас нь өмнө буцаавал тасралтгүй ажилласан хэвээр.
           enabled_at = CASE WHEN app.module_active(p_tenant, p_module) THEN m.enabled_at ELSE now() END
     WHERE m.ends_on IS NOT NULL;
    RETURN FOUND;
  END IF;
  UPDATE public.tenant_modules m SET ends_on = v_ends
   WHERE m.tenant_id = p_tenant AND m.module::text = p_module AND m.ends_on IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM public.billing_module_months b WHERE b.tenant_id = p_tenant AND b.module::text = p_module AND b.month >= v_ends;
  RETURN true;
END $$;

CREATE FUNCTION platform.set_module(p_staff uuid, p_tenant uuid, p_module text, p_on boolean, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  IF EXISTS (SELECT 1 FROM public.module_requests r WHERE r.tenant_id = p_tenant AND r.module::text = p_module AND r.status = 'pending') THEN
    RAISE EXCEPTION 'billing: энэ модульд хүлээгдэж буй хүсэлт бий, түүнийг шийднэ' USING ERRCODE = '55000';
  END IF;
  IF platform.switch_module(p_tenant, p_module, p_on, platform.tenant_month(p_tenant)) THEN
    PERFORM platform.audit(p_staff, CASE WHEN p_on THEN 'module.enable' ELSE 'module.cancel' END, p_tenant, 'module', p_module,
                           btrim(p_reason), NULL, NULL);
  END IF;
END $$;

CREATE FUNCTION platform.list_module_requests(p_staff uuid, p_tenant uuid, p_pending boolean, p_limit integer)
  RETURNS TABLE (id uuid, tenant_id uuid, tenant_name text, module text, action text, status text, basis text, amount numeric,
                 note text, requested_by text, requested_at timestamptz, decided_at timestamptz, decision_note text,
                 units integer, current_basis text, current_amount numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_billing_view(p_staff);
  RETURN QUERY
  SELECT r.id, r.tenant_id, t.name, r.module::text, r.action, r.status, r.basis, r.amount, r.note, u.display_name, r.requested_at,
         r.decided_at, r.decision_note,
         (SELECT count(*)::integer FROM public.units x WHERE x.tenant_id = r.tenant_id AND x.status <> 'deleted'), p.basis, p.amount
    FROM public.module_requests r
    JOIN public.tenants t ON t.id = r.tenant_id
    LEFT JOIN public.users u ON u.tenant_id = r.tenant_id AND u.id = r.requested_by
    LEFT JOIN LATERAL app.price_on(r.tenant_id, r.module::text, date_trunc('month', now() AT TIME ZONE t.timezone)::date) p ON true
   WHERE (p_tenant IS NULL OR r.tenant_id = p_tenant) AND (r.status = 'pending') = p_pending
   ORDER BY CASE WHEN p_pending THEN r.requested_at END, r.decided_at DESC, r.id
   LIMIT least(greatest(p_limit, 1), 200);
END $$;

CREATE FUNCTION platform.decide_module_request(p_staff uuid, p_id uuid, p_approve boolean, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  r       public.module_requests%ROWTYPE;
  v_month date;
BEGIN
  PERFORM platform.need_billing(p_staff, p_reason);
  SELECT * INTO r FROM public.module_requests x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'billing: хүсэлт олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'billing: хүсэлт аль хэдийн шийдэгдсэн' USING ERRCODE = '55000';
  END IF;
  IF p_approve THEN
    v_month := platform.tenant_month(r.tenant_id);
    IF r.action = 'enable' AND NOT EXISTS (SELECT 1 FROM app.price_on(r.tenant_id, r.module::text, v_month) p
                                            WHERE p.basis = r.basis AND p.amount <= r.amount) THEN
      -- Харилцагч зөвшөөрснөөс өндөр үнээр асаахгүй.
      RAISE EXCEPTION 'billing: хүсэлтээс хойш үнэ өөрчлөгдсөн, харилцагч дахин илгээнэ' USING ERRCODE = '55000';
    END IF;
    SELECT date_trunc('month', r.requested_at AT TIME ZONE t.timezone)::date INTO v_month FROM public.tenants t WHERE t.id = r.tenant_id;
    PERFORM platform.switch_module(r.tenant_id, r.module::text, r.action = 'enable', v_month);
  END IF;
  UPDATE public.module_requests x SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, decided_at = now(),
         decision_note = CASE WHEN NOT p_approve THEN btrim(p_reason) END
   WHERE x.id = p_id;
  PERFORM platform.audit(p_staff, CASE WHEN p_approve THEN 'module_request.approve' ELSE 'module_request.reject' END, r.tenant_id,
                         'module', r.module::text, btrim(p_reason), NULL,
                         jsonb_strip_nulls(jsonb_build_object('action', r.action, 'basis', r.basis, 'amount', r.amount)));
END $$;

-- Шинэ харилцагч: гэрээнд орсон модулиудтай үүснэ.
DROP FUNCTION platform.create_tenant(uuid, text, integer, text, text);
CREATE FUNCTION platform.create_tenant(p_staff uuid, p_name text, p_unit_limit integer, p_timezone text, p_modules text[], p_reason text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_tz text := coalesce(nullif(p_timezone, ''), 'Asia/Ulaanbaatar');
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin']) THEN
    RAISE EXCEPTION 'create_tenant: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'create_tenant: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = v_tz) THEN
    RAISE EXCEPTION 'create_tenant: цагийн бүс %', v_tz USING ERRCODE = '22023';
  END IF;
  IF p_modules IS NULL OR NOT p_modules <@ ARRAY['alerts', 'reports', 'delivery', 'commands', 'integration'] THEN
    RAISE EXCEPTION 'create_tenant: ийм модуль алга' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.tenants (id, name, unit_limit, timezone) VALUES (v_id, btrim(p_name), p_unit_limit, v_tz);
  DELETE FROM public.tenant_modules m WHERE m.tenant_id = v_id AND NOT m.module::text = ANY (p_modules);
  PERFORM platform.audit(p_staff, 'tenant.create', v_id, 'tenant', v_id::text, btrim(p_reason), NULL,
                         jsonb_build_object('name', btrim(p_name), 'unit_limit', p_unit_limit, 'timezone', v_tz,
                                            'modules', to_jsonb(p_modules)));
  RETURN v_id;
END $$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'platform.need_billing(uuid, text)', 'platform.need_billing_view(uuid)', 'platform.tenant_month(uuid)',
    'platform.check_price(text, text, numeric, date, date, boolean)', 'platform.switch_module(uuid, text, boolean, date)',
    'platform.list_prices(uuid)', 'platform.set_price(uuid, text, text, numeric, date, text)',
    'platform.set_tenant_price(uuid, uuid, text, text, numeric, date, text)', 'platform.tenant_modules(uuid, uuid)',
    'platform.set_module(uuid, uuid, text, boolean, text)', 'platform.list_module_requests(uuid, uuid, boolean, integer)',
    'platform.decide_module_request(uuid, uuid, boolean, text)', 'platform.create_tenant(uuid, text, integer, text, text[], text)'
  ]::regprocedure[] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_platform_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION app.module_active(uuid, text) TO gps_platform_owner;
GRANT EXECUTE ON FUNCTION platform.list_prices(uuid), platform.set_price(uuid, text, text, numeric, date, text),
  platform.set_tenant_price(uuid, uuid, text, text, numeric, date, text), platform.tenant_modules(uuid, uuid),
  platform.set_module(uuid, uuid, text, boolean, text), platform.list_module_requests(uuid, uuid, boolean, integer),
  platform.decide_module_request(uuid, uuid, boolean, text), platform.create_tenant(uuid, text, integer, text, text[], text)
  TO gps_platform;

-- migrate:down
DROP FUNCTION platform.create_tenant(uuid, text, integer, text, text[], text);
CREATE FUNCTION platform.create_tenant(p_staff uuid, p_name text, p_unit_limit integer, p_timezone text,
                                       p_reason text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_tz text := coalesce(nullif(p_timezone, ''), 'Asia/Ulaanbaatar');
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin']) THEN
    RAISE EXCEPTION 'create_tenant: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'create_tenant: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = v_tz) THEN
    RAISE EXCEPTION 'create_tenant: цагийн бүс %', v_tz USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.tenants (id, name, unit_limit, timezone) VALUES (v_id, btrim(p_name), p_unit_limit, v_tz);
  PERFORM platform.audit(p_staff, 'tenant.create', v_id, 'tenant', v_id::text, btrim(p_reason), NULL,
                         jsonb_build_object('name', btrim(p_name), 'unit_limit', p_unit_limit, 'timezone', v_tz));
  RETURN v_id;
END $$;
ALTER FUNCTION platform.create_tenant(uuid, text, integer, text, text) OWNER TO gps_platform_owner;
REVOKE EXECUTE ON FUNCTION platform.create_tenant(uuid, text, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.create_tenant(uuid, text, integer, text, text) TO gps_platform;
DROP FUNCTION platform.decide_module_request(uuid, uuid, boolean, text);
DROP FUNCTION platform.list_module_requests(uuid, uuid, boolean, integer);
DROP FUNCTION platform.set_module(uuid, uuid, text, boolean, text);
DROP FUNCTION platform.switch_module(uuid, text, boolean, date);
DROP FUNCTION platform.tenant_modules(uuid, uuid);
DROP FUNCTION platform.set_tenant_price(uuid, uuid, text, text, numeric, date, text);
DROP FUNCTION platform.set_price(uuid, text, text, numeric, date, text);
DROP FUNCTION platform.list_prices(uuid);
DROP FUNCTION platform.check_price(text, text, numeric, date, date, boolean);
DROP FUNCTION platform.tenant_month(uuid);
DROP FUNCTION platform.need_billing_view(uuid);
DROP FUNCTION platform.need_billing(uuid, text);
CREATE OR REPLACE FUNCTION app.enqueue_scheduled_report(p_tenant uuid, p_schedule uuid, p_user uuid, p_from date, p_to date) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  tp       public.report_templates%ROWTYPE;
  v_perms  text[];
  v_tables text[];
  v_groups uuid[];
  v_picked uuid[];
  v_units  uuid[];
  v_names  text[];
BEGIN
  SELECT t.* INTO STRICT tp FROM public.report_templates t JOIN public.report_schedules s
      ON s.tenant_id = t.tenant_id AND s.template_id = t.id
   WHERE s.tenant_id = p_tenant AND s.id = p_schedule;
  SELECT array_agg(rp.permission::text) INTO v_perms
    FROM public.users u JOIN public.role_permissions rp ON rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.status = 'active';
  -- Байршил, захиалга харах эрхгүй бол тэдний хүснэгт орохгүй (api/src/reports/tables.ts TABLE_PERMISSION).
  SELECT array_agg(k ORDER BY n) INTO v_tables FROM unnest(tp.tables) WITH ORDINALITY x (k, n)
   WHERE ('positions.view' = ANY (v_perms) OR k NOT IN ('geofence_visits', 'events', 'last_data'))
     AND ('orders.manage' = ANY (v_perms) OR k NOT IN ('routes', 'route_stops'));
  IF ('reports.view' = ANY (v_perms)) IS NOT TRUE OR v_tables IS NULL THEN
    RETURN 'no_access';
  END IF;

  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_groups FROM jsonb_array_elements_text(tp.scope -> 'group_ids') v;
  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_picked FROM jsonb_array_elements_text(tp.scope -> 'unit_ids') v;
  -- app.visible_unit_ids-тай ижил эрх; тэр нь tenant-ийг session-ы тохиргооноос авдаг, энд солих эрхгүй (ADR-0008).
  WITH RECURSIVE g AS (
    SELECT x.id FROM public.unit_groups x WHERE x.tenant_id = p_tenant AND x.id = ANY (v_groups)
    UNION
    SELECT c.id FROM public.unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = p_tenant
  ), mine AS (
    SELECT ug.group_id AS id FROM public.user_unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.user_id = p_user
    UNION
    SELECT c.id FROM public.unit_groups c JOIN mine ON c.parent_id = mine.id WHERE c.tenant_id = p_tenant
  ), un AS (
    SELECT u.id, u.name FROM public.units u
     WHERE u.tenant_id = p_tenant AND u.status <> 'deleted'
       AND ((SELECT x.unit_access FROM public.users x WHERE x.tenant_id = p_tenant AND x.id = p_user) = 'all'
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN mine ON mine.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
       AND ((tp.scope ->> 'all')::boolean OR u.id = ANY (v_picked)
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN g ON g.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
     ORDER BY u.name, u.id LIMIT 501
  ) SELECT array_agg(un.id ORDER BY un.name, un.id), array_agg(un.name ORDER BY un.name, un.id) FILTER (WHERE un.id = ANY (v_picked))
      INTO v_units, v_names FROM un;
  IF v_units IS NULL THEN
    RETURN 'no_units';
  ELSIF cardinality(v_units) > 500 THEN
    RETURN 'too_many_units';
  END IF;
  -- Нэр: API-ийн гараар захиалсантай ижил («A, B, C +2»).
  SELECT array_agg(x.name) || v_names INTO v_names
    FROM (SELECT ug.name FROM public.unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.id = ANY (v_groups) ORDER BY ug.name) x;

  INSERT INTO public.report_runs (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, options,
                                  schedule_id, schedule_name)
  SELECT p_tenant, p_user, v_tables, v_units,
         CASE WHEN (tp.scope ->> 'all')::boolean THEN 'Бүх машин'
              ELSE coalesce(nullif(left(array_to_string(v_names[1:3], ', '), 180), ''), 'Машин')
                   || CASE WHEN cardinality(v_names) > 3 THEN format(' +%s', cardinality(v_names) - 3) ELSE '' END END,
         p_from, p_to, t.timezone,
         CASE WHEN 'speeding' = ANY (v_tables) THEN jsonb_build_object('speed_limit_kmh', tp.options -> 'speed_limit_kmh') ELSE '{}' END
         || CASE WHEN 'geofence_visits' = ANY (v_tables) THEN jsonb_build_object('geofence_ids', tp.options -> 'geofence_ids') ELSE '{}' END,
         p_schedule, tp.name
    FROM public.tenants t WHERE t.id = p_tenant;
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION app.enqueue_due_reports(p_limit integer) RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  s      record;
  r      record;
  v_at   timestamptz;
  v_next timestamptz;
  v_day  date;
  v_from date;
  v_to   date;
  v_err  text;
  v_n    integer := 0;
BEGIN
  FOR s IN
    SELECT x.*, t.timezone FROM public.report_schedules x JOIN public.tenants t ON t.id = x.tenant_id AND t.status = 'active'
     WHERE x.enabled AND x.next_run_at <= now() ORDER BY x.next_run_at LIMIT p_limit FOR UPDATE OF x SKIP LOCKED
  LOOP
    v_at := greatest(s.next_run_at, now() - interval '62 days');
    LOOP
      v_next := app.next_report_time(s.frequency, s.weekday, s.month_day, s.hour, s.timezone, v_at);
      EXIT WHEN v_next > now();
      v_at := v_next;
    END LOOP;
    v_day := (v_at AT TIME ZONE s.timezone)::date;
    v_to := v_day - 1;
    v_from := v_to;
    IF s.frequency = 'weekly' THEN
      v_from := v_day - 7;
    ELSIF s.frequency = 'monthly' THEN
      v_from := (date_trunc('month', v_day) - interval '1 month')::date;
      v_to := date_trunc('month', v_day)::date - 1;
    END IF;
    FOR r IN SELECT c.user_id FROM public.report_schedule_recipients c
              WHERE c.tenant_id = s.tenant_id AND c.schedule_id = s.id ORDER BY c.user_id
    LOOP
      -- Нэг эвдэрсэн хуваарь бусад байгууллагын илгээлтийг зогсоохгүй.
      BEGIN
        v_err := app.enqueue_scheduled_report(s.tenant_id, s.id, r.user_id, v_from, v_to);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'хуваарь %: % %', s.id, SQLSTATE, SQLERRM;
        v_err := 'internal';
      END;
      UPDATE public.report_schedule_recipients c SET last_error = v_err
       WHERE c.tenant_id = s.tenant_id AND c.schedule_id = s.id AND c.user_id = r.user_id AND c.last_error IS DISTINCT FROM v_err;
    END LOOP;
    UPDATE public.report_schedules x SET next_run_at = v_next, last_run_at = now()
     WHERE x.tenant_id = s.tenant_id AND x.id = s.id;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
CREATE OR REPLACE FUNCTION app.open_billing_month() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  INSERT INTO public.billing_unit_months (tenant_id, month, unit_id)
  SELECT u.tenant_id, m.month, u.id
    FROM public.tenants t
    CROSS JOIN LATERAL (SELECT date_trunc('month', now() AT TIME ZONE t.timezone)::date AS month) m
    JOIN public.units u ON u.tenant_id = t.id AND u.status <> 'deleted'
   WHERE t.status <> 'suspended'
     AND NOT EXISTS (SELECT 1 FROM public.billing_unit_months b
                      WHERE b.tenant_id = u.tenant_id AND b.month = m.month AND b.unit_id = u.id)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
DROP TRIGGER alert_deliveries_module ON alert_deliveries;
DROP TRIGGER alerts_module ON alerts;
DROP FUNCTION app.tg_skip_without_module();
DROP TRIGGER tenants_modules ON tenants;
DROP FUNCTION app.tg_tenant_modules_default();
DROP FUNCTION app.next_price(uuid, text, date);
DROP FUNCTION app.price_on(uuid, text, date);
DROP FUNCTION app.module_active(uuid, text);
DROP TABLE module_requests, tenant_prices, app.price_list, billing_module_months, tenant_modules;
DROP FUNCTION app.tg_module_billing();
DROP DOMAIN app.module;
