-- Хуваарьт тайлан (M03, ADR-0020 §5, 4-р PR): загварыг өдөр, долоо хоног, сар бүр гаргаж, и-мэйлээр холбоосыг илгээнэ.
--
-- 1. report_schedules, report_schedule_recipients — хэзээ, хэнд.
-- 2. `reports` процесс цаг нь болсныг report_runs-ийн дараалалд нэмнэ: хүлээн авагч бүрд тусдаа, түүний эрхээр.
-- 3. Гарсан (эсвэл гараагүй) тайлангийн мэдэгдлийг `notify` процесс и-мэйлээр илгээнэ.

-- migrate:up
CREATE TABLE report_schedules (
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL,
  frequency   text NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  -- ISO: 1 — Даваа.
  weekday     smallint CHECK (weekday BETWEEN 1 AND 7),
  -- 28 хүртэл: сар бүрд байдаг өдөр.
  month_day   smallint CHECK (month_day BETWEEN 1 AND 28),
  -- Байгууллагын цагийн бүсээр.
  hour        smallint NOT NULL CHECK (hour BETWEEN 0 AND 23),
  enabled     boolean NOT NULL DEFAULT true,
  next_run_at timestamptz NOT NULL,
  last_run_at timestamptz,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK ((frequency = 'weekly') = (weekday IS NOT NULL)),
  CHECK ((frequency = 'monthly') = (month_day IS NOT NULL)),
  -- Хуваарьтай загварыг устгахгүй: илгээлт чимээгүй зогсохгүй.
  FOREIGN KEY (tenant_id, template_id) REFERENCES report_templates (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by)
);
CREATE INDEX report_schedules_due_idx ON report_schedules (next_run_at) WHERE enabled;
CREATE INDEX report_schedules_template_idx ON report_schedules (tenant_id, template_id);
CREATE INDEX report_schedules_author_idx ON report_schedules (tenant_id, created_by);
CREATE TRIGGER report_schedules_touch BEFORE UPDATE ON report_schedules
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE report_schedule_recipients (
  tenant_id   uuid NOT NULL,
  schedule_id uuid NOT NULL,
  user_id     uuid NOT NULL,
  -- Сүүлийн удаа тайлан захиалагдаагүй шалтгаан: no_access, no_units, too_many_units, internal.
  last_error  text CHECK (length(last_error) <= 100),
  PRIMARY KEY (tenant_id, schedule_id, user_id),
  FOREIGN KEY (tenant_id, schedule_id) REFERENCES report_schedules (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX report_schedule_recipients_user_idx ON report_schedule_recipients (tenant_id, user_id);

ALTER TABLE report_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_schedules FORCE ROW LEVEL SECURITY;
ALTER TABLE report_schedule_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_schedule_recipients FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_schedules TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON report_schedule_recipients TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, DELETE,
  INSERT (tenant_id, template_id, frequency, weekday, month_day, hour, enabled, next_run_at, created_by),
  UPDATE (template_id, frequency, weekday, month_day, hour, enabled, next_run_at) ON report_schedules TO gps_app;
GRANT SELECT, DELETE, INSERT (tenant_id, schedule_id, user_id) ON report_schedule_recipients TO gps_app;

-- Дараагийн илгээх мөч: `p_after`-аас хойшхи анхных. API хадгалахдаа, процесс илгээсний дараа ижил тооцоог хэрэглэнэ.
CREATE FUNCTION app.next_report_time(p_frequency text, p_weekday integer, p_month_day integer, p_hour integer, p_zone text,
                                     p_after timestamptz) RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT x.at
    FROM generate_series(0, 62) n
    CROSS JOIN LATERAL (SELECT (p_after AT TIME ZONE p_zone)::date + n AS day) d
    CROSS JOIN LATERAL (SELECT (d.day + make_interval(hours => p_hour)) AT TIME ZONE p_zone AS at) x
   WHERE x.at > p_after
     AND CASE p_frequency WHEN 'daily' THEN true
                          WHEN 'weekly' THEN extract(isodow FROM d.day) = p_weekday
                          ELSE extract(day FROM d.day) = p_month_day END
   ORDER BY n LIMIT 1;
$$;
REVOKE EXECUTE ON FUNCTION app.next_report_time(text, integer, integer, integer, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.next_report_time(text, integer, integer, integer, text, timestamptz) TO gps_app, gps_reports_writer;

ALTER TABLE report_runs
  ADD COLUMN schedule_id   uuid,
  -- Загварын тухайн үеийн нэр: загвар, хуваарь нь өөрчлөгдсөн ч тайлан ойлгомжтой.
  ADD COLUMN schedule_name text CHECK (length(schedule_name) <= 100),
  ADD COLUMN mail_state    text CHECK (mail_state IN ('pending', 'sent', 'failed')),
  ADD COLUMN mail_attempts integer NOT NULL DEFAULT 0,
  -- Илгээх, дахин оролдох цаг; илгээж байх үед түрээсийн төгсгөл.
  ADD COLUMN mail_due_at   timestamptz,
  ADD COLUMN mail_error    text CHECK (length(mail_error) <= 100),
  ADD CONSTRAINT report_runs_schedule_fkey FOREIGN KEY (tenant_id, schedule_id)
    REFERENCES report_schedules (tenant_id, id) ON DELETE SET NULL (schedule_id);
CREATE INDEX report_runs_schedule_idx ON report_runs (tenant_id, schedule_id) WHERE schedule_id IS NOT NULL;
CREATE INDEX report_runs_mail_idx ON report_runs (mail_due_at) WHERE mail_state = 'pending';

-- Хуваарийн тайлан дуусмагц (амжилтгүй ч) и-мэйлийн дараалалд. Эрх нь хасагдсан хүнд бичихгүй.
CREATE FUNCTION app.tg_report_mail() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  NEW.mail_state := 'pending';
  NEW.mail_due_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER report_runs_mail BEFORE UPDATE OF status ON report_runs
  FOR EACH ROW WHEN (NEW.schedule_id IS NOT NULL AND OLD.status <> NEW.status AND NEW.mail_state IS NULL
                     AND (NEW.status = 'done' OR (NEW.status = 'failed' AND NEW.error IS DISTINCT FROM 'no_access')))
  EXECUTE FUNCTION app.tg_report_mail();

CREATE POLICY reports_writer_all ON report_schedules TO gps_reports_writer USING (true) WITH CHECK (true);
CREATE POLICY reports_writer_all ON report_schedule_recipients TO gps_reports_writer USING (true) WITH CHECK (true);
CREATE POLICY reports_writer_read ON report_templates FOR SELECT TO gps_reports_writer USING (true);
GRANT SELECT, UPDATE ON report_schedules, report_schedule_recipients TO gps_reports_writer;
GRANT SELECT ON report_templates TO gps_reports_writer;
GRANT INSERT ON report_runs TO gps_reports_writer;
GRANT SELECT (email) ON users TO gps_reports_writer;
GRANT SELECT (timezone) ON tenants TO gps_reports_writer;

-- Нэг хүлээн авагчийн тайланг захиална. Буцаах: NULL — захиалсан, эсвэл шалтгаан.
CREATE FUNCTION app.enqueue_scheduled_report(p_tenant uuid, p_schedule uuid, p_user uuid, p_from date, p_to date) RETURNS text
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
  -- Байршил харах эрхгүй бол эдгээр хүснэгт орохгүй (api/src/reports/tables.ts POSITION_TABLES).
  SELECT array_agg(k ORDER BY n) INTO v_tables FROM unnest(tp.tables) WITH ORDINALITY x (k, n)
   WHERE 'positions.view' = ANY (v_perms) OR k NOT IN ('geofence_visits', 'events', 'last_data');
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

-- Цаг нь болсон хуваариудыг захиалж, дараагийн цагийг тавина. Процесс унтарсан байсан бол алгассан бүрийг биш, зөвхөн
-- хамгийн сүүлийнхийг гаргана. Буцаах: боловсруулсан хуваарийн тоо.
CREATE FUNCTION app.enqueue_due_reports(p_limit integer) RETURNS integer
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

-- Хамгийн их хоцорсон хуваарь, секундээр.
CREATE FUNCTION app.report_schedule_lag() RETURNS double precision
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT coalesce(greatest(extract(epoch FROM now() - min(s.next_run_at)), 0), 0)::double precision
    FROM public.report_schedules s JOIN public.tenants t ON t.id = s.tenant_id AND t.status = 'active' WHERE s.enabled;
$$;

-- `notify` процесс: илгээх мэдэгдлийг 2 минут түрээслэнэ. Хүлээн авагчийн эрхийг дахин шалгана.
CREATE FUNCTION app.claim_report_mails(p_limit integer)
  RETURNS TABLE (tenant_id uuid, id uuid, attempt integer, email text, name text, schedule_name text, scope_label text,
                 from_date text, to_date text, units integer, done boolean)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  -- Нэг хоногоос хоцорсныг (SMTP тохируулаагүй, байгууллага түдгэлзсэн байсан) хожим бөөнөөр нь илгээхгүй.
  UPDATE public.report_runs r SET mail_state = 'failed', mail_error = 'email_service', mail_due_at = NULL
   WHERE r.mail_state = 'pending' AND r.mail_due_at <= now() AND r.finished_at < now() - interval '1 day';
  UPDATE public.report_runs r SET mail_state = 'failed', mail_error = 'no_access', mail_due_at = NULL
   WHERE r.mail_state = 'pending' AND r.mail_due_at <= now()
     AND NOT EXISTS (SELECT 1 FROM public.users u JOIN public.role_permissions rp
                         ON rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id AND rp.permission = 'reports.view'
                      WHERE u.tenant_id = r.tenant_id AND u.id = r.created_by AND u.status = 'active');
  RETURN QUERY
  WITH due AS (
    SELECT r.tenant_id, r.id FROM public.report_runs r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
     WHERE r.mail_state = 'pending' AND r.mail_due_at <= now()
     ORDER BY r.mail_due_at LIMIT p_limit FOR UPDATE OF r SKIP LOCKED
  ), upd AS (
    UPDATE public.report_runs r SET mail_attempts = r.mail_attempts + 1, mail_due_at = now() + interval '2 minutes'
      FROM due WHERE r.tenant_id = due.tenant_id AND r.id = due.id
    RETURNING r.*
  )
  SELECT r.tenant_id, r.id, r.mail_attempts, u.email, u.display_name, r.schedule_name, r.scope_label, r.from_date::text,
         r.to_date::text, cardinality(r.unit_ids), r.status = 'done'
    FROM upd r JOIN public.users u ON u.tenant_id = r.tenant_id AND u.id = r.created_by;
END $$;

-- Бүтэлгүйтвэл 1, 4, 16, 60, 60 минутын дараа; 6 дахь оролдлого сүүлийнх.
CREATE FUNCTION app.finish_report_mail(p_tenant uuid, p_id uuid, p_attempt integer, p_ok boolean, p_permanent boolean,
                                       p_error text) RETURNS text
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  WITH upd AS (
    UPDATE public.report_runs r
       SET mail_state = CASE WHEN p_ok THEN 'sent' WHEN p_permanent OR r.mail_attempts >= 6 THEN 'failed' ELSE 'pending' END,
           mail_error = left(p_error, 100),
           mail_due_at = CASE WHEN NOT p_ok AND NOT p_permanent AND r.mail_attempts < 6
                              THEN now() + least(interval '1 hour', interval '1 minute' * power(4, r.mail_attempts - 1)) END
     WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.mail_state = 'pending' AND r.mail_attempts = p_attempt
    RETURNING r.mail_state
  ) SELECT coalesce((SELECT CASE mail_state WHEN 'pending' THEN 'retry' ELSE mail_state END FROM upd), 'stale');
$$;
CREATE FUNCTION app.report_mail_backlog() RETURNS TABLE (pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT count(*), coalesce(greatest(extract(epoch FROM now() - min(r.mail_due_at)), 0), 0)::double precision
    FROM public.report_runs r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active' WHERE r.mail_state = 'pending';
$$;

-- Зөвхөн эрэмбэ өөрчлөгдсөн.
CREATE OR REPLACE FUNCTION app.claim_report_run()
  RETURNS TABLE (tenant_id uuid, id uuid, attempt integer, tenant_name text, tables text[], scope_label text,
                 from_date text, to_date text, timezone text, created_at timestamptz, units jsonb, units_hidden integer)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  g       public.report_runs%ROWTYPE;
  v_units jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('app.claim_report_run', 0));
  UPDATE public.report_runs r SET status = 'failed', error = 'crashed', finished_at = now(), lease_until = NULL
   WHERE r.status = 'running' AND r.lease_until <= now() AND r.attempts >= 3;
  FOR i IN 1..20 LOOP
    SELECT r.* INTO g FROM public.report_runs r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
     WHERE r.status IN ('queued', 'running') AND (r.lease_until IS NULL OR r.lease_until <= now())
       AND NOT EXISTS (SELECT 1 FROM public.report_runs b
                        WHERE b.tenant_id = r.tenant_id AND b.status = 'running' AND b.lease_until > now())
     ORDER BY (SELECT max(p.started_at) FROM public.report_runs p WHERE p.tenant_id = r.tenant_id) NULLS FIRST,
              -- Гараар захилсан нь хүлээж байгаа хүнтэй: хуваарийнхаас түрүүлнэ.
              r.schedule_id IS NOT NULL, r.created_at, r.id
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    WITH RECURSIVE u AS (
      SELECT x.id, x.unit_access FROM public.users x
       WHERE x.tenant_id = g.tenant_id AND x.id = g.created_by AND x.status = 'active'
         AND EXISTS (SELECT 1 FROM public.role_permissions rp
                      WHERE rp.tenant_id = x.tenant_id AND rp.role_id = x.role_id AND rp.permission = 'reports.view')
    ), grp AS (
      SELECT ug.group_id AS id FROM public.user_unit_groups ug JOIN u ON ug.user_id = u.id
       WHERE ug.tenant_id = g.tenant_id AND u.unit_access = 'groups'
      UNION
      SELECT c.id FROM public.unit_groups c JOIN grp ON c.parent_id = grp.id WHERE c.tenant_id = g.tenant_id
    )
    SELECT jsonb_agg(jsonb_build_object('id', un.id, 'name', un.name, 'plate', un.plate_number,
                                        'ignition', un.ignition_sensor <> 'none') ORDER BY un.name, un.id)
      INTO v_units
      FROM public.units un
     WHERE un.tenant_id = g.tenant_id AND un.id = ANY (g.unit_ids) AND un.status <> 'deleted'
       AND (EXISTS (SELECT 1 FROM u WHERE u.unit_access = 'all')
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN grp ON grp.id = m.group_id
                        WHERE m.tenant_id = g.tenant_id AND m.unit_id = un.id));
    IF v_units IS NULL THEN
      UPDATE public.report_runs r SET status = 'failed', error = 'no_access', finished_at = now(), lease_until = NULL
       WHERE r.tenant_id = g.tenant_id AND r.id = g.id;
      CONTINUE;
    END IF;
    UPDATE public.report_runs r
       SET status = 'running', attempts = r.attempts + 1, units_done = 0, started_at = now(),
           lease_until = now() + interval '2 minutes'
     WHERE r.tenant_id = g.tenant_id AND r.id = g.id;
    RETURN QUERY SELECT g.tenant_id, g.id, g.attempts + 1, t.name, g.tables, g.scope_label, g.from_date::text,
                        g.to_date::text, g.timezone, g.created_at, v_units,
                        cardinality(g.unit_ids) - jsonb_array_length(v_units)
                   FROM public.tenants t WHERE t.id = g.tenant_id;
    RETURN;
  END LOOP;
END $$;

GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.enqueue_scheduled_report(uuid, uuid, uuid, date, date) OWNER TO gps_reports_writer;
ALTER FUNCTION app.enqueue_due_reports(integer) OWNER TO gps_reports_writer;
ALTER FUNCTION app.report_schedule_lag() OWNER TO gps_reports_writer;
ALTER FUNCTION app.claim_report_mails(integer) OWNER TO gps_reports_writer;
ALTER FUNCTION app.finish_report_mail(uuid, uuid, integer, boolean, boolean, text) OWNER TO gps_reports_writer;
ALTER FUNCTION app.report_mail_backlog() OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION
  app.tg_report_mail(), app.enqueue_scheduled_report(uuid, uuid, uuid, date, date), app.enqueue_due_reports(integer),
  app.report_schedule_lag(), app.claim_report_mails(integer),
  app.finish_report_mail(uuid, uuid, integer, boolean, boolean, text), app.report_mail_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_due_reports(integer), app.report_schedule_lag() TO gps_reports;
GRANT EXECUTE ON FUNCTION app.claim_report_mails(integer),
  app.finish_report_mail(uuid, uuid, integer, boolean, boolean, text), app.report_mail_backlog() TO gps_notify;

-- migrate:down
CREATE OR REPLACE FUNCTION app.claim_report_run()
  RETURNS TABLE (tenant_id uuid, id uuid, attempt integer, tenant_name text, tables text[], scope_label text,
                 from_date text, to_date text, timezone text, created_at timestamptz, units jsonb, units_hidden integer)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  g       public.report_runs%ROWTYPE;
  v_units jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('app.claim_report_run', 0));
  UPDATE public.report_runs r SET status = 'failed', error = 'crashed', finished_at = now(), lease_until = NULL
   WHERE r.status = 'running' AND r.lease_until <= now() AND r.attempts >= 3;
  FOR i IN 1..20 LOOP
    SELECT r.* INTO g FROM public.report_runs r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
     WHERE r.status IN ('queued', 'running') AND (r.lease_until IS NULL OR r.lease_until <= now())
       AND NOT EXISTS (SELECT 1 FROM public.report_runs b
                        WHERE b.tenant_id = r.tenant_id AND b.status = 'running' AND b.lease_until > now())
     ORDER BY (SELECT max(p.started_at) FROM public.report_runs p WHERE p.tenant_id = r.tenant_id) NULLS FIRST,
              r.created_at, r.id
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    WITH RECURSIVE u AS (
      SELECT x.id, x.unit_access FROM public.users x
       WHERE x.tenant_id = g.tenant_id AND x.id = g.created_by AND x.status = 'active'
         AND EXISTS (SELECT 1 FROM public.role_permissions rp
                      WHERE rp.tenant_id = x.tenant_id AND rp.role_id = x.role_id AND rp.permission = 'reports.view')
    ), grp AS (
      SELECT ug.group_id AS id FROM public.user_unit_groups ug JOIN u ON ug.user_id = u.id
       WHERE ug.tenant_id = g.tenant_id AND u.unit_access = 'groups'
      UNION
      SELECT c.id FROM public.unit_groups c JOIN grp ON c.parent_id = grp.id WHERE c.tenant_id = g.tenant_id
    )
    SELECT jsonb_agg(jsonb_build_object('id', un.id, 'name', un.name, 'plate', un.plate_number,
                                        'ignition', un.ignition_sensor <> 'none') ORDER BY un.name, un.id)
      INTO v_units
      FROM public.units un
     WHERE un.tenant_id = g.tenant_id AND un.id = ANY (g.unit_ids) AND un.status <> 'deleted'
       AND (EXISTS (SELECT 1 FROM u WHERE u.unit_access = 'all')
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN grp ON grp.id = m.group_id
                        WHERE m.tenant_id = g.tenant_id AND m.unit_id = un.id));
    IF v_units IS NULL THEN
      UPDATE public.report_runs r SET status = 'failed', error = 'no_access', finished_at = now(), lease_until = NULL
       WHERE r.tenant_id = g.tenant_id AND r.id = g.id;
      CONTINUE;
    END IF;
    UPDATE public.report_runs r
       SET status = 'running', attempts = r.attempts + 1, units_done = 0, started_at = now(),
           lease_until = now() + interval '2 minutes'
     WHERE r.tenant_id = g.tenant_id AND r.id = g.id;
    RETURN QUERY SELECT g.tenant_id, g.id, g.attempts + 1, t.name, g.tables, g.scope_label, g.from_date::text,
                        g.to_date::text, g.timezone, g.created_at, v_units,
                        cardinality(g.unit_ids) - jsonb_array_length(v_units)
                   FROM public.tenants t WHERE t.id = g.tenant_id;
    RETURN;
  END LOOP;
END $$;
DROP FUNCTION app.report_mail_backlog();
DROP FUNCTION app.finish_report_mail(uuid, uuid, integer, boolean, boolean, text);
DROP FUNCTION app.claim_report_mails(integer);
DROP FUNCTION app.report_schedule_lag();
DROP FUNCTION app.enqueue_due_reports(integer);
DROP FUNCTION app.enqueue_scheduled_report(uuid, uuid, uuid, date, date);
REVOKE SELECT (timezone) ON tenants FROM gps_reports_writer;
REVOKE SELECT (email) ON users FROM gps_reports_writer;
REVOKE INSERT ON report_runs FROM gps_reports_writer;
REVOKE SELECT ON report_templates FROM gps_reports_writer;
DROP POLICY reports_writer_read ON report_templates;
DROP TRIGGER report_runs_mail ON report_runs;
DROP FUNCTION app.tg_report_mail();
ALTER TABLE report_runs DROP CONSTRAINT report_runs_schedule_fkey, DROP COLUMN schedule_id, DROP COLUMN schedule_name,
  DROP COLUMN mail_state, DROP COLUMN mail_attempts, DROP COLUMN mail_due_at, DROP COLUMN mail_error;
DROP FUNCTION app.next_report_time(text, integer, integer, integer, text, timestamptz);
DROP TABLE report_schedule_recipients;
DROP TABLE report_schedules;
