-- Гэрээ дууссан байгууллагын өгөгдлийг устгах (M09, docs/modules/M09-platform-admin.md «Гэрээ дуусах»).
--   tenants.status → suspended: устгах өдөр = +30 хоног, эзэнд и-мэйл; 7 хоногийн өмнө сануулна. Буцаж нээвэл цуцлагдана.
--   Өдөр нь болсны дараа super_admin байгууллагын нэрийг бичиж батална. Автоматаар хэзээ ч устахгүй.
--   `purge` процесс (gps_purge) алхам алхмаар устгана: бүртгэл (Keycloak) → сангийн мөр → файл → ClickHouse → Valkey.
-- Үлдэх зүйл (хууль: 10 жил): байгууллагын нэр, төлөгчийн мэдээлэл, үнэ, нэхэмжлэл, төлбөр, манай ажилтны үйлдлийн түүх.

-- migrate:up
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_purge_writer') THEN
    CREATE ROLE gps_purge_writer NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_purge') THEN
    CREATE ROLE gps_purge NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

CREATE TABLE platform.tenant_closings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  state        text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'confirmed', 'running', 'done', 'cancelled')),
  closed_at    timestamptz NOT NULL DEFAULT now(),
  purge_after  timestamptz NOT NULL DEFAULT now() + interval '30 days',
  reminded_at  timestamptz,
  confirmed_by uuid REFERENCES platform.staff (id),
  confirmed_at timestamptz,
  attempt      integer NOT NULL DEFAULT 0,
  leased_until timestamptz,
  -- Сүүлийн оролдлогын алдааны код. Амжилттай дуустал дахин оролдсоор байна.
  error        text CHECK (length(error) <= 100),
  -- Устгасан тоо: {"rows": {хүснэгт: мөр}, "files": n, "accounts": n, "positions": n, "raw_packets": n}. Хувийн мэдээлэлгүй.
  counts       jsonb NOT NULL DEFAULT '{"rows": {}}',
  finished_at  timestamptz,
  CHECK (state IN ('waiting', 'cancelled') OR confirmed_by IS NOT NULL),
  CHECK ((state = 'done') = (finished_at IS NOT NULL))
);
CREATE UNIQUE INDEX tenant_closings_active_key ON platform.tenant_closings (tenant_id) WHERE state <> 'cancelled';
CREATE INDEX tenant_closings_tenant_idx ON platform.tenant_closings (tenant_id);

-- Хаяг нь users устсаны дараа ч акт илгээхэд хэрэгтэй тул энд хуулна; илгээмэгц арилна.
CREATE TABLE platform.tenant_closing_mails (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  closing_id uuid NOT NULL REFERENCES platform.tenant_closings (id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('closed', 'reminder', 'deleted')),
  email      text,
  state      text NOT NULL DEFAULT 'pending' CHECK (state IN ('held', 'pending', 'sent', 'failed')),
  attempts   integer NOT NULL DEFAULT 0,
  due_at     timestamptz DEFAULT now(),
  error      text CHECK (length(error) <= 100),
  CHECK ((state IN ('held', 'pending')) = (email IS NOT NULL)),
  CHECK ((state = 'pending') = (due_at IS NOT NULL))
);
CREATE INDEX tenant_closing_mails_closing_idx ON platform.tenant_closing_mails (closing_id);
CREATE INDEX tenant_closing_mails_due_idx ON platform.tenant_closing_mails (due_at) WHERE state = 'pending';

-- Устгах дараалал: хүүхэд нь эцгээсээ өмнө (FK). Шинэ хүснэгт нэмбэл энд эсвэл tenant_kept_tables()-д бичнэ:
-- db/postgres/tests/tenant_closing.sql орхигдсоныг, буруу дарааллыг илрүүлнэ.
CREATE FUNCTION app.tenant_purge_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY[
    'alert_actions', 'alert_deliveries', 'alert_rule_geofence_groups', 'alert_rule_geofences', 'alert_rule_unit_groups', 'alert_rule_units',
    'alerts', 'api_key_groups', 'api_key_usage', 'chat_messages', 'data_export_files', 'data_export_links', 'delivery_proof_files',
    'device_commands', 'driver_actions', 'driver_app_invites', 'driver_assignment_log', 'driver_assignments', 'driver_field_defs',
    'driver_pushes', 'geofence_group_members', 'installation_devices', 'installation_events', 'installation_invites', 'installation_photos',
    'invoice_mails', 'login_events', 'module_requests', 'order_counters', 'place_field_defs', 'place_photos', 'report_runs',
    'report_schedule_recipients', 'role_permissions', 'route_stop_orders', 'unit_document_files', 'unit_document_mails',
    'unit_document_reminders', 'unit_drive_factors', 'unit_field_defs', 'unit_group_members', 'unit_sensors', 'user_devices',
    'user_login_mails', 'user_notification_settings', 'user_push_devices', 'user_unit_groups', 'alert_rule_versions', 'chat_threads',
    'data_exports', 'delivery_proofs', 'devices', 'driver_push_devices', 'geofence_groups', 'geofences', 'installation_job_units',
    'order_files', 'report_schedules', 'route_stops', 'unit_documents', 'user_sessions', 'webhooks', 'alert_rules', 'drivers',
    'installation_jobs', 'order_events', 'report_templates', 'api_keys', 'orders', 'unit_groups', 'places', 'routes', 'units', 'users', 'roles',
    -- Дээрх устгал бүр мөр нэмдэг тул хамгийн сүүлд.
    'audit_log']
$$;
-- Санхүүгийн баримт (10 жил) ба outbox: сүүлийнх нь Kafka-д устгалын мэдэгдлээ хүргэсний дараа app.purge_outbox()-оор.
CREATE FUNCTION app.tenant_kept_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['tenant_billing_details', 'tenant_prices', 'tenant_modules', 'billing_unit_months', 'billing_module_months',
               'invoices', 'invoice_lines', 'invoice_charges', 'invoice_payments', 'outbox']
$$;

-- Төлбөрт тоологдсон сар нь баримт: машиныг андуурч нэмээд устгавал дагаж арилна (ADR-0024), байгууллага устахад үлдэнэ.
ALTER TABLE billing_unit_months DROP CONSTRAINT billing_unit_months_tenant_id_unit_id_fkey;
CREATE FUNCTION app.tg_unit_months_gone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM public.billing_unit_months m USING old_rows o
   WHERE m.tenant_id = o.tenant_id AND m.unit_id = o.id AND NOT app.tenant_purging(o.tenant_id);
  RETURN NULL;
END $$;
CREATE TRIGGER units_billing_del AFTER DELETE ON units REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_unit_months_gone();

-- ---------- Төлөв солигдох ----------
CREATE FUNCTION app.closing_owner_mails(p_closing uuid, p_kind text, p_state text) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO platform.tenant_closing_mails (closing_id, kind, email, state, due_at)
  SELECT DISTINCT c.id, p_kind, lower(u.email), p_state, CASE WHEN p_state = 'pending' THEN now() END
    FROM platform.tenant_closings c
    JOIN public.users u ON u.tenant_id = c.tenant_id AND u.status = 'active' AND u.email IS NOT NULL
    JOIN public.roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id AND r.builtin = 'owner'
   WHERE c.id = p_closing
$$;
CREATE FUNCTION app.tg_tenant_closing() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_id    uuid;
  v_state text;
BEGIN
  IF NEW.status = 'suspended' THEN
    INSERT INTO platform.tenant_closings (tenant_id) VALUES (NEW.id) RETURNING id INTO v_id;
    PERFORM app.closing_owner_mails(v_id, 'closed', 'pending');
    RETURN NULL;
  END IF;
  SELECT c.id, c.state INTO v_id, v_state FROM platform.tenant_closings c WHERE c.tenant_id = NEW.id AND c.state <> 'cancelled' FOR UPDATE;
  IF v_state <> 'waiting' THEN
    RAISE EXCEPTION 'closing: устгал эхэлсэн, эсвэл дууссан тул дахин нээхгүй' USING ERRCODE = '55000';
  END IF;
  UPDATE platform.tenant_closings SET state = 'cancelled' WHERE id = v_id;
  DELETE FROM platform.tenant_closing_mails WHERE closing_id = v_id AND state IN ('held', 'pending');
  RETURN NULL;
END $$;
CREATE TRIGGER tenants_closing AFTER UPDATE OF status ON tenants
  FOR EACH ROW WHEN ((OLD.status = 'suspended') IS DISTINCT FROM (NEW.status = 'suspended')) EXECUTE FUNCTION app.tg_tenant_closing();
-- Өмнө нь зогссон байгууллагад хугацаа өнөөдрөөс: мэдээгүй байхад нь устгахгүй.
INSERT INTO platform.tenant_closings (tenant_id) SELECT id FROM tenants WHERE status = 'suspended';

-- Баталсны дараа шинэ өгөгдөл орохгүй: устгал дуусаад ч үлдэх байсан.
CREATE FUNCTION app.tg_closing_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM platform.tenant_closings c WHERE c.tenant_id = NEW.tenant_id AND c.state IN ('confirmed', 'running', 'done')) THEN
    RAISE EXCEPTION 'closing: байгууллагын өгөгдлийг устгасан' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'units', 'roles', 'installation_jobs', 'data_exports', 'report_runs'] LOOP
    EXECUTE format('CREATE TRIGGER %s_closing_guard BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION app.tg_closing_guard()', t, t);
  END LOOP;
END $$;

-- Үйлдлийн бүртгэлийг хугацаанаас нь өмнө зөвхөн баталсан устгал арилгана.
CREATE FUNCTION app.tenant_purging(p_tenant uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM platform.tenant_closings c WHERE c.tenant_id = p_tenant AND c.state = 'running')
$$;
CREATE OR REPLACE FUNCTION app.tg_audit_log_append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP <> 'TRUNCATE' THEN
    IF OLD.txid = pg_current_xact_id()::text::bigint AND OLD.at = now() THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
    IF TG_OP = 'DELETE' AND (OLD.at < now() - interval '1 year' OR app.tenant_purging(OLD.tenant_id)) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'audit_log: зөвхөн INSERT (%)', TG_OP USING ERRCODE = '42501';
END $$;

-- ---------- Эзэнд ----------
CREATE FUNCTION app.closing_date() RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.purge_after FROM platform.tenant_closings c WHERE c.tenant_id = app.current_tenant_id() AND c.state <> 'cancelled'
$$;

-- ---------- Ажилтан ----------
CREATE FUNCTION platform.tenant_closings(p_staff uuid)
  RETURNS TABLE (tenant_id uuid, tenant_name text, state text, closed_at timestamptz, purge_after timestamptz, exported_at timestamptz,
                 draft_invoices integer, confirmed_by text, confirmed_at timestamptz, error text, counts jsonb, finished_at timestamptz,
                 mails jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support', 'finance']) THEN
    RAISE EXCEPTION 'tenant_closings: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT c.tenant_id, t.name, c.state, c.closed_at, c.purge_after,
         (SELECT max(e.finished_at) FROM public.data_exports e WHERE e.tenant_id = c.tenant_id AND e.status IN ('ready', 'expired')),
         (SELECT count(*)::integer FROM public.invoices i WHERE i.tenant_id = c.tenant_id AND i.status = 'draft'),
         s.display_name, c.confirmed_at, c.error, c.counts, c.finished_at,
         (SELECT coalesce(jsonb_object_agg(m.kind, m.n), '{}')
            FROM (SELECT kind, jsonb_build_object('sent', count(*) FILTER (WHERE state = 'sent'), 'failed', count(*) FILTER (WHERE state = 'failed'),
                                                  'pending', count(*) FILTER (WHERE state IN ('held', 'pending'))) AS n
                    FROM platform.tenant_closing_mails WHERE closing_id = c.id GROUP BY kind) m)
    FROM platform.tenant_closings c JOIN public.tenants t ON t.id = c.tenant_id LEFT JOIN platform.staff s ON s.id = c.confirmed_by
   WHERE c.state <> 'cancelled' ORDER BY c.purge_after;
END $$;

CREATE FUNCTION platform.confirm_tenant_purge(p_staff uuid, p_tenant uuid, p_name text, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_name text;
  c      platform.tenant_closings%ROWTYPE;
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin']) THEN
    RAISE EXCEPTION 'confirm_tenant_purge: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'confirm_tenant_purge: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
  -- update_tenant-тай ижил дараалал: эхлээд tenants.
  SELECT t.name INTO v_name FROM public.tenants t WHERE t.id = p_tenant FOR UPDATE;
  SELECT * INTO c FROM platform.tenant_closings x WHERE x.tenant_id = p_tenant AND x.state <> 'cancelled' FOR UPDATE;
  IF c.id IS NULL THEN RAISE EXCEPTION 'confirm_tenant_purge: гэрээ зогсоогүй' USING ERRCODE = 'P0002'; END IF;
  IF c.state <> 'waiting' THEN RAISE EXCEPTION 'closing: аль хэдийн баталсан' USING ERRCODE = '55000'; END IF;
  IF c.purge_after > now() THEN RAISE EXCEPTION 'closing: устгах өдөр болоогүй' USING ERRCODE = '55000'; END IF;
  IF btrim(p_name) IS DISTINCT FROM btrim(v_name) THEN
    RAISE EXCEPTION 'confirm_tenant_purge: байгууллагын нэр таарахгүй' USING ERRCODE = '22023';
  END IF;
  -- Ноорогт машины нэр, төлөгчийн и-мэйл одоогийн бүртгэлээс орно: устгасны дараа гаргавал хоосон болно.
  IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.tenant_id = p_tenant AND i.status = 'draft') THEN
    RAISE EXCEPTION 'closing: ноорог нэхэмжлэлийг эхлээд гаргах, эсвэл алгасах хэрэгтэй' USING ERRCODE = '55000';
  END IF;
  UPDATE platform.tenant_closings SET state = 'confirmed', confirmed_by = p_staff, confirmed_at = now() WHERE id = c.id;
  DELETE FROM platform.tenant_closing_mails WHERE closing_id = c.id AND state = 'pending';
  PERFORM app.closing_owner_mails(c.id, 'deleted', 'held');
  PERFORM platform.audit(p_staff, 'tenant.purge', p_tenant, 'tenant', p_tenant::text, btrim(p_reason), NULL, NULL);
END $$;

-- ---------- `purge` процесс ----------
-- Түрээс 2 минут. Унасан, алдаа гарсан ажлыг дараагийн удаа үлдсэнээс нь үргэлжлүүлнэ: алхам бүр давтагдаж болно.
CREATE FUNCTION app.claim_tenant_purge() RETURNS TABLE (id uuid, tenant_id uuid, attempt integer)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE platform.tenant_closings c
     SET state = 'running', attempt = c.attempt + 1, leased_until = now() + interval '2 minutes'
   WHERE c.id = (SELECT x.id FROM platform.tenant_closings x
                  WHERE x.state = 'confirmed' OR (x.state = 'running' AND x.leased_until <= now())
                  ORDER BY x.confirmed_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING c.id, c.tenant_id, c.attempt
$$;
CREATE FUNCTION app.tenant_purge_alive(p_id uuid, p_attempt integer) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE platform.tenant_closings SET leased_until = now() + interval '2 minutes'
     WHERE id = p_id AND state = 'running' AND attempt = p_attempt RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM upd)
$$;
-- Түрээстэй ажлын байгууллага. Алдсан бол алдаа: хуучин процесс юу ч устгахгүй.
CREATE FUNCTION app.tenant_purge_lease(p_id uuid, p_attempt integer) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v uuid;
BEGIN
  SELECT c.tenant_id INTO v FROM platform.tenant_closings c WHERE c.id = p_id AND c.state = 'running' AND c.attempt = p_attempt FOR UPDATE;
  IF v IS NULL THEN RAISE EXCEPTION 'tenant_purge: түрээс дууссан' USING ERRCODE = '55P03'; END IF;
  RETURN v;
END $$;
CREATE FUNCTION app.tenant_purge_accounts(p_id uuid, p_attempt integer) RETURNS TABLE (kind text, subject text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tenant uuid := app.tenant_purge_lease(p_id, p_attempt);
BEGIN
  RETURN QUERY SELECT u.kind, u.idp_subject FROM public.users u
   WHERE u.tenant_id = v_tenant AND u.idp_subject IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.users o WHERE o.idp_subject = u.idp_subject AND o.tenant_id <> v_tenant);
END $$;
CREATE FUNCTION app.tenant_purge_count(p_id uuid, p_attempt integer, p_key text, p_n bigint) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM app.tenant_purge_lease(p_id, p_attempt);
  IF p_key NOT IN ('files', 'accounts', 'positions', 'raw_packets') OR p_n < 0 THEN
    RAISE EXCEPTION 'tenant_purge_count: %', p_key USING ERRCODE = '22023';
  END IF;
  UPDATE platform.tenant_closings SET counts = counts || jsonb_build_object(p_key, coalesce((counts ->> p_key)::bigint, 0) + p_n) WHERE id = p_id;
END $$;
-- Нэг хүснэгтээс нэг багц мөр. Хоосон болтол нь давтана; дууссан бол NULL.
CREATE FUNCTION app.purge_tenant_rows(p_id uuid, p_attempt integer, p_limit integer) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tenant uuid := app.tenant_purge_lease(p_id, p_attempt);
  t        text;
  v_n      integer;
  v_ids    uuid[];
BEGIN
  FOREACH t IN ARRAY app.tenant_purge_tables() LOOP
    IF t IN ('alert_rules', 'units') THEN
      EXECUTE format('WITH d AS (DELETE FROM public.%1$I WHERE tenant_id = $1 AND id IN (SELECT id FROM public.%1$I WHERE tenant_id = $1 LIMIT $2)
                                 RETURNING id) SELECT array_agg(id) FROM d', t) INTO v_ids USING v_tenant, p_limit;
      v_n := coalesce(cardinality(v_ids), 0);
      -- Эдгээрт DELETE trigger байхгүй (хэвийн үед мөр устдаггүй): Kafka-гийн compact topic-д устгалын мэдэгдлийг эндээс.
      IF v_n > 0 AND t = 'alert_rules' THEN PERFORM app.emit_alert_rules(v_tenant, v_ids);
      ELSIF v_n > 0 THEN PERFORM app.emit_unit_groups(v_tenant, v_ids); END IF;
    ELSE
      -- unit_groups: эцэг, хүүхэд нь нэг statement-д устах ёстой. Партицтай хүснэгтэд ctid дангаараа давтагдана.
      EXECUTE format('DELETE FROM public.%1$I WHERE tenant_id = $1 AND (tableoid, ctid) IN (SELECT tableoid, ctid FROM public.%1$I WHERE tenant_id = $1 LIMIT $2)', t)
        USING v_tenant, CASE WHEN t = 'unit_groups' THEN NULL ELSE p_limit END;
      GET DIAGNOSTICS v_n = ROW_COUNT;
    END IF;
    IF v_n > 0 THEN
      -- audit_log-ийн тоо устгалын өөрийнх нь мөрөөр хөөрөгдсөн: актад төөрөгдүүлнэ.
      IF t <> 'audit_log' THEN
        UPDATE platform.tenant_closings
           SET counts = jsonb_set(counts, ARRAY['rows', t], to_jsonb(coalesce((counts #>> ARRAY['rows', t])::bigint, 0) + v_n)) WHERE id = p_id;
      END IF;
      RETURN t;
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
-- Kafka-д хүрсэн мэдэгдлийг арилгаж, хүрээгүйн тоог буцаана (relay унтарсан бол хүлээнэ).
CREATE FUNCTION app.purge_outbox(p_id uuid, p_attempt integer, p_limit integer) RETURNS TABLE (deleted integer, pending bigint)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tenant uuid := app.tenant_purge_lease(p_id, p_attempt);
BEGIN
  DELETE FROM public.outbox o WHERE o.id IN (SELECT x.id FROM public.outbox x WHERE x.tenant_id = v_tenant AND x.published_at IS NOT NULL LIMIT p_limit);
  GET DIAGNOSTICS deleted = ROW_COUNT;
  SELECT count(*) INTO pending FROM public.outbox o WHERE o.tenant_id = v_tenant AND o.published_at IS NULL;
  RETURN NEXT;
END $$;
-- p_error NULL: дууссан. Нэг мөр ч үлдсэн бол дуусгахгүй. Алдаатай бол завсарлаад (дээд тал нь 1 цаг) дахин.
CREATE FUNCTION app.finish_tenant_purge(p_id uuid, p_attempt integer, p_error text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tenant uuid := app.tenant_purge_lease(p_id, p_attempt);
  v_left   boolean;
  t        text;
  c        platform.tenant_closings%ROWTYPE;
BEGIN
  IF p_error IS NOT NULL THEN
    UPDATE platform.tenant_closings
       SET error = left(p_error, 100), leased_until = now() + least(interval '1 hour', interval '15 seconds' * power(2, least(p_attempt, 10))) WHERE id = p_id;
    RETURN;
  END IF;
  FOREACH t IN ARRAY app.tenant_purge_tables() || 'outbox'::text LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE tenant_id = $1)', t) INTO v_left USING v_tenant;
    IF v_left THEN RAISE EXCEPTION 'finish_tenant_purge: % хүснэгтэд мөр үлдсэн', t USING ERRCODE = '55000'; END IF;
  END LOOP;
  UPDATE platform.tenant_closings SET state = 'done', finished_at = now(), leased_until = NULL, error = NULL WHERE id = p_id RETURNING * INTO c;
  UPDATE platform.tenant_closing_mails SET state = 'pending', due_at = now() WHERE closing_id = p_id AND state = 'held';
  PERFORM platform.audit(c.confirmed_by, 'tenant.purged', v_tenant, 'tenant', v_tenant::text, NULL, NULL, c.counts);
END $$;
-- Нөөцөөс сэргээсний дараа: устгасан байх ёстой ч санд амьд байгаа байгууллагууд (infra/runbooks/tenant-purge.md).
CREATE FUNCTION app.resurrected_tenants(p_tenants uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT t.id FROM public.tenants t WHERE t.id = ANY (p_tenants)
     AND NOT EXISTS (SELECT 1 FROM platform.tenant_closings c WHERE c.tenant_id = t.id AND c.state IN ('confirmed', 'running', 'done'))
$$;
CREATE FUNCTION app.tenant_purge_backlog() RETURNS TABLE (ready integer, unfinished integer, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*) FILTER (WHERE c.state = 'waiting' AND c.purge_after <= now())::integer,
         count(*) FILTER (WHERE c.state IN ('confirmed', 'running'))::integer,
         coalesce(extract(epoch FROM now() - min(c.confirmed_at) FILTER (WHERE c.state IN ('confirmed', 'running'))), 0)::double precision
    FROM platform.tenant_closings c
$$;

-- ---------- И-мэйл (`notify`) ----------
CREATE FUNCTION app.claim_closing_mails(p_limit integer)
  RETURNS TABLE (id uuid, kind text, attempt integer, email text, organization text, timezone text, purge_after timestamptz, finished_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  WITH due AS (
    UPDATE platform.tenant_closings SET reminded_at = now()
     WHERE state = 'waiting' AND reminded_at IS NULL AND purge_after BETWEEN now() AND now() + interval '7 days' RETURNING id
  ) SELECT count(app.closing_owner_mails(due.id, 'reminder', 'pending')) INTO attempt FROM due;
  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM platform.tenant_closing_mails m WHERE m.state = 'pending' AND m.due_at <= now() ORDER BY m.due_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE platform.tenant_closing_mails m SET attempts = m.attempts + 1, due_at = now() + interval '2 minutes' FROM due WHERE m.id = due.id RETURNING m.*
  )
  SELECT u.id, u.kind, u.attempts, u.email, t.name, t.timezone, c.purge_after, c.finished_at
    FROM upd u JOIN platform.tenant_closings c ON c.id = u.closing_id JOIN public.tenants t ON t.id = c.tenant_id;
END $$;
CREATE FUNCTION app.finish_closing_mail(p_id uuid, p_attempt integer, p_ok boolean, p_permanent boolean, p_error text) RETURNS text
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE platform.tenant_closing_mails m
       SET state = CASE WHEN p_ok THEN 'sent' WHEN p_permanent OR m.attempts >= 8 THEN 'failed' ELSE 'pending' END,
           email = CASE WHEN NOT p_ok AND NOT p_permanent AND m.attempts < 8 THEN m.email END,
           due_at = CASE WHEN NOT p_ok AND NOT p_permanent AND m.attempts < 8
                         THEN now() + least(interval '6 hours', interval '1 minute' * power(4, m.attempts - 1)) END,
           error = left(p_error, 100)
     WHERE m.id = p_id AND m.state = 'pending' AND m.attempts = p_attempt RETURNING m.state
  ) SELECT coalesce((SELECT CASE state WHEN 'pending' THEN 'retry' ELSE state END FROM upd), 'stale')
$$;
CREATE FUNCTION app.closing_mail_backlog() RETURNS TABLE (pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*), coalesce(greatest(extract(epoch FROM now() - min(m.due_at)), 0), 0)::double precision
    FROM platform.tenant_closing_mails m WHERE m.state = 'pending'
$$;

-- ---------- Эзэмшигч, эрх ----------
GRANT USAGE ON SCHEMA app, platform TO gps_purge_writer;
GRANT USAGE ON SCHEMA app TO gps_purge;
GRANT SELECT, INSERT, UPDATE ON platform.tenant_closings TO gps_purge_writer;
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.tenant_closing_mails TO gps_purge_writer;
GRANT SELECT (id, display_name) ON platform.staff TO gps_purge_writer;
CREATE POLICY purge_writer_read ON tenants FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_lock ON tenants FOR UPDATE TO gps_purge_writer USING (true) WITH CHECK (false);
GRANT SELECT, UPDATE (updated_at) ON tenants TO gps_purge_writer;   -- FOR UPDATE түгжээ; бичихийг policy хориглоно
CREATE POLICY purge_writer_read ON invoices FOR SELECT TO gps_purge_writer USING (true);
GRANT SELECT (tenant_id, status) ON invoices TO gps_purge_writer;
DO $$
DECLARE
  t text;
BEGIN
  -- Санхүүгийн хүснэгтэд DELETE байхгүй: кодын алдаа ч баримтыг устгаж чадахгүй. Мөрийг зөвхөн баталсан байгууллагынхыг.
  FOREACH t IN ARRAY app.tenant_purge_tables() || 'outbox'::text LOOP
    EXECUTE format('CREATE POLICY purge_writer_read ON public.%I FOR SELECT TO gps_purge_writer USING (true)', t);
    EXECUTE format('CREATE POLICY purge_writer_delete ON public.%I FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id))', t);
    EXECUTE format('GRANT SELECT, DELETE ON public.%I TO gps_purge_writer', t);
  END LOOP;
  -- Устгалын trigger-үүд дуудагчийн эрхээр: outbox-ийн мэдэгдэл, жолоочийн хэрэглэгч, машины түгжээ.
  FOREACH t IN ARRAY ARRAY['users', 'units', 'alert_rules'] LOOP
    EXECUTE format('CREATE POLICY purge_writer_update ON public.%I FOR UPDATE TO gps_purge_writer USING (app.tenant_purging(tenant_id))', t);
    EXECUTE format('GRANT UPDATE ON public.%I TO gps_purge_writer', t);
  END LOOP;
END $$;
CREATE POLICY purge_writer_insert ON outbox FOR INSERT TO gps_purge_writer WITH CHECK (app.tenant_purging(tenant_id));
GRANT INSERT ON outbox TO gps_purge_writer;
GRANT EXECUTE ON FUNCTION app.current_tenant_id(), platform.staff_role_in(uuid, text[]),
  platform.audit(uuid, text, uuid, text, text, text, jsonb, jsonb) TO gps_purge_writer;
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'app' AND p.proname ~ '^(emit_|pb_|unit_group|device_registry_payload)'
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO gps_purge_writer', f);
  END LOOP;
END $$;
GRANT CREATE ON SCHEMA app, platform TO gps_purge_writer;
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('app', 'platform') AND p.proname ~ '(tenant_purg|purge_tenant|purge_outbox|closing|tenant_kept|resurrected)'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_purge_writer', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA app, platform FROM gps_purge_writer;
SET LOCAL ROLE gps_purge_writer;
-- RLS policy, audit_log-ийн trigger-ээс дуудагдана: зөвхөн тийм/үгүй.
GRANT EXECUTE ON FUNCTION app.tenant_purging(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app.closing_date() TO gps_app;
GRANT EXECUTE ON FUNCTION platform.tenant_closings(uuid), platform.confirm_tenant_purge(uuid, uuid, text, text) TO gps_platform;
GRANT EXECUTE ON FUNCTION app.claim_tenant_purge(), app.tenant_purge_alive(uuid, integer), app.tenant_purge_accounts(uuid, integer),
  app.tenant_purge_count(uuid, integer, text, bigint), app.purge_tenant_rows(uuid, integer, integer), app.purge_outbox(uuid, integer, integer),
  app.finish_tenant_purge(uuid, integer, text), app.resurrected_tenants(uuid[]), app.tenant_purge_backlog() TO gps_purge;
GRANT EXECUTE ON FUNCTION app.claim_closing_mails(integer), app.finish_closing_mail(uuid, integer, boolean, boolean, text),
  app.closing_mail_backlog() TO gps_notify;
RESET ROLE;

-- migrate:down
DROP TRIGGER tenants_closing ON tenants;
DROP TRIGGER units_billing_del ON units;
DROP FUNCTION app.tg_unit_months_gone();
DELETE FROM billing_unit_months m WHERE NOT EXISTS (SELECT 1 FROM units u WHERE u.tenant_id = m.tenant_id AND u.id = m.unit_id);
ALTER TABLE billing_unit_months ADD CONSTRAINT billing_unit_months_tenant_id_unit_id_fkey
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'units', 'roles', 'installation_jobs', 'data_exports', 'report_runs'] LOOP
    EXECUTE format('DROP TRIGGER %s_closing_guard ON public.%I', t, t);
  END LOOP;
  FOREACH t IN ARRAY app.tenant_purge_tables() || ARRAY['outbox', 'tenants', 'invoices'] LOOP
    EXECUTE format('DROP POLICY purge_writer_read ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS purge_writer_delete ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS purge_writer_update ON public.%I', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM gps_purge_writer', t);
  END LOOP;
END $$;
REVOKE UPDATE (updated_at) ON tenants FROM gps_purge_writer;
REVOKE SELECT (tenant_id, status) ON invoices FROM gps_purge_writer;
DROP POLICY purge_writer_lock ON tenants;
DROP POLICY purge_writer_insert ON outbox;
CREATE OR REPLACE FUNCTION app.tg_audit_log_append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP <> 'TRUNCATE' THEN
    IF OLD.txid = pg_current_xact_id()::text::bigint AND OLD.at = now() THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
    IF TG_OP = 'DELETE' AND OLD.at < now() - interval '1 year' THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'audit_log: зөвхөн INSERT (%)', TG_OP USING ERRCODE = '42501';
END $$;
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('app', 'platform') AND p.proname ~ '(tenant_purg|purge_tenant|purge_outbox|closing|tenant_kept|resurrected)'
  LOOP
    EXECUTE format('DROP FUNCTION %s', f);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('app', 'platform')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM gps_purge_writer', f);
  END LOOP;
END $$;
DROP TABLE platform.tenant_closing_mails, platform.tenant_closings;
REVOKE SELECT (id, display_name) ON platform.staff FROM gps_purge_writer;
REVOKE USAGE ON SCHEMA app, platform FROM gps_purge_writer;
REVOKE USAGE ON SCHEMA app FROM gps_purge;
