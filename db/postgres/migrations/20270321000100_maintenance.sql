-- migrate:up
-- Засвар үйлчилгээний сануулга (M06, ADR-0053): машин бүрийн төлөвлөгөө, хийсэн түүх, өдрийн гүйлт ба мото цаг, и-мэйл.

CREATE TABLE maintenance_plans (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  unit_id      uuid        NOT NULL,
  name         text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  every_km     integer     CHECK (every_km BETWEEN 1 AND 1000000),
  every_hours  integer     CHECK (every_hours BETWEEN 1 AND 100000),
  every_months integer     CHECK (every_months BETWEEN 1 AND 120),
  -- Сүүлд хийсэн өдөр: тооцоо маргаашаас нь.
  done_on      date        NOT NULL CHECK (done_on BETWEEN '1990-01-01' AND '2200-01-01'),
  -- Түүнээс хойш явсан, Nomada-д бүртгэгдээгүй хэсэг.
  extra_km     integer     NOT NULL DEFAULT 0 CHECK (extra_km BETWEEN 0 AND 1000000),
  extra_hours  integer     NOT NULL DEFAULT 0 CHECK (extra_hours BETWEEN 0 AND 100000),
  note         text        CHECK (length(note) BETWEEN 1 AND 1000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT maintenance_plans_interval_check CHECK (num_nonnulls(every_km, every_hours, every_months) > 0)
);
CREATE UNIQUE INDEX maintenance_plans_name_key ON maintenance_plans (tenant_id, unit_id, lower(name));
CREATE TRIGGER maintenance_plans_touch BEFORE UPDATE ON maintenance_plans FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE maintenance_records (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  unit_id          uuid        NOT NULL,
  plan_id          uuid, -- төлөвлөгөөг устгасан ч түүх үлдэнэ
  name             text        NOT NULL,
  done_on          date        NOT NULL,
  -- Өмнөх засвараас хойш явсан; тооцоогүй бол NULL.
  used_km          integer,
  used_hours       integer,
  cost             integer     CHECK (cost BETWEEN 0 AND 2000000000),
  note             text        CHECK (length(note) BETWEEN 1 AND 1000),
  -- Тэмдэглэлийг буцаахад сэргээх утга.
  prev_done_on     date        NOT NULL,
  prev_extra_km    integer     NOT NULL,
  prev_extra_hours integer     NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, plan_id) REFERENCES maintenance_plans (tenant_id, id) ON DELETE SET NULL (plan_id)
);
CREATE INDEX maintenance_records_unit_idx ON maintenance_records (tenant_id, unit_id, done_on DESC, id DESC);
CREATE INDEX maintenance_records_plan_idx ON maintenance_records (tenant_id, plan_id, created_at DESC);

CREATE TABLE unit_usage_days (
  tenant_id uuid   NOT NULL,
  unit_id   uuid   NOT NULL,
  day       date   NOT NULL, -- байгууллагын цагаар
  km        real   NOT NULL CHECK (km >= 0),
  engine_ms bigint CHECK (engine_ms >= 0), -- NULL: асаалтын мэдрэгч нь ашиглагдахгүй
  PRIMARY KEY (tenant_id, unit_id, day),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE
);
-- Тасралтгүй тооцсон хүрээ.
CREATE TABLE unit_usage_state (
  tenant_id uuid NOT NULL,
  unit_id   uuid NOT NULL,
  from_day  date NOT NULL,
  to_day    date NOT NULL,
  PRIMARY KEY (tenant_id, unit_id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE,
  CHECK (from_day <= to_day)
);

CREATE TABLE maintenance_reminders (
  tenant_id uuid NOT NULL,
  plan_id   uuid NOT NULL,
  -- Давтамж, хийсэн өдөр: аль нэг нь өөрчлөгдвөл дахин сануулна.
  cycle     text NOT NULL,
  stage     text NOT NULL CHECK (stage IN ('soon', 'overdue')),
  day       date NOT NULL,
  PRIMARY KEY (tenant_id, plan_id, cycle, stage),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES maintenance_plans (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX maintenance_reminders_day_idx ON maintenance_reminders (tenant_id, day);

CREATE TABLE maintenance_mails (
  tenant_id  uuid        NOT NULL,
  user_id    uuid        NOT NULL,
  day        date        NOT NULL,
  state      text        NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed', 'skipped')),
  attempts   integer     NOT NULL DEFAULT 0,
  due_at     timestamptz DEFAULT now(),
  error      text        CHECK (length(error) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  PRIMARY KEY (tenant_id, user_id, day),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX maintenance_mails_due_idx ON maintenance_mails (due_at) WHERE state = 'pending';

ALTER TABLE maintenance_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE maintenance_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON maintenance_plans TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY purge_writer_read ON maintenance_plans FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON maintenance_plans FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON maintenance_plans TO gps_purge_writer;
ALTER TABLE maintenance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE maintenance_records FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON maintenance_records TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY purge_writer_read ON maintenance_records FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON maintenance_records FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON maintenance_records TO gps_purge_writer;
ALTER TABLE unit_usage_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_usage_days FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON unit_usage_days TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY purge_writer_read ON unit_usage_days FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON unit_usage_days FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON unit_usage_days TO gps_purge_writer;
ALTER TABLE unit_usage_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_usage_state FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON unit_usage_state TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY purge_writer_read ON unit_usage_state FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON unit_usage_state FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON unit_usage_state TO gps_purge_writer;
ALTER TABLE maintenance_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE maintenance_reminders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON maintenance_reminders TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY purge_writer_read ON maintenance_reminders FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON maintenance_reminders FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON maintenance_reminders TO gps_purge_writer;
ALTER TABLE maintenance_mails ENABLE ROW LEVEL SECURITY;
ALTER TABLE maintenance_mails FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON maintenance_mails TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY purge_writer_read ON maintenance_mails FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON maintenance_mails FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON maintenance_mails TO gps_purge_writer;
CREATE POLICY reports_writer_all ON unit_usage_days TO gps_reports_writer USING (true) WITH CHECK (true);
CREATE POLICY reports_writer_all ON unit_usage_state TO gps_reports_writer USING (true) WITH CHECK (true);
CREATE POLICY reports_writer_all ON maintenance_reminders TO gps_reports_writer USING (true) WITH CHECK (true);
CREATE POLICY reports_writer_all ON maintenance_mails TO gps_reports_writer USING (true) WITH CHECK (true);
CREATE POLICY reports_writer_read ON maintenance_plans FOR SELECT TO gps_reports_writer USING (true);
GRANT SELECT, INSERT, DELETE, UPDATE (name, every_km, every_hours, every_months, done_on, extra_km, extra_hours, note) ON maintenance_plans TO gps_app;
GRANT SELECT, INSERT, DELETE ON maintenance_records TO gps_app;
GRANT SELECT ON unit_usage_days, unit_usage_state TO gps_app;
GRANT SELECT ON maintenance_plans TO gps_reports_writer;
GRANT SELECT, INSERT, UPDATE ON unit_usage_days, unit_usage_state, maintenance_mails TO gps_reports_writer;
GRANT SELECT, INSERT ON maintenance_reminders TO gps_reports_writer;

CREATE TRIGGER maintenance_plans_audit_ins AFTER INSERT ON maintenance_plans FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('maintenance_plan', 'id', 'unit:unit_id', '', 'name,every_km,every_hours,every_months,done_on,extra_km,extra_hours,note', '');
CREATE TRIGGER maintenance_plans_audit_upd AFTER UPDATE ON maintenance_plans FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('maintenance_plan', 'id', 'unit:unit_id', '', 'name,every_km,every_hours,every_months,done_on,extra_km,extra_hours,note', '');
CREATE TRIGGER maintenance_plans_audit_del AFTER DELETE ON maintenance_plans FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('maintenance_plan', 'id', 'unit:unit_id', '', 'name,every_km,every_hours,every_months,done_on,extra_km,extra_hours,note', '');
CREATE TRIGGER maintenance_records_audit_ins AFTER INSERT ON maintenance_records FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('maintenance_record', 'id', 'unit:unit_id', '', 'name,done_on,cost,note', '');
CREATE TRIGGER maintenance_records_audit_upd AFTER UPDATE ON maintenance_records FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('maintenance_record', 'id', 'unit:unit_id', '', 'name,done_on,cost,note', '');
CREATE TRIGGER maintenance_records_audit_del AFTER DELETE ON maintenance_records FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('maintenance_record', 'id', 'unit:unit_id', '', 'name,done_on,cost,note', '');

CREATE FUNCTION app.maintenance_cycle(p maintenance_plans) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT format('%s/%s/%s/%s', p.every_km, p.every_hours, p.every_months, p.done_on - date '1990-01-01')
$$;

-- Төлөвлөгөө бүрийн явц. Дуудагчийн эрхээр (апп: RLS; сануулга: gps_reports_writer).
CREATE FUNCTION app.maintenance_status(p_tenant uuid, p_today date)
  RETURNS TABLE (plan_id uuid, used_km integer, used_hours integer, unknown_days integer, due_on date, days_left integer, progress numeric, state text, pending boolean)
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT x.id, x.km::integer, x.hours::integer, x.unknown, x.due, x.due - p_today, round(x.progress, 4),
         CASE WHEN x.km >= x.every_km OR x.hours >= x.every_hours OR x.due < p_today THEN 'overdue'
              WHEN x.km >= x.every_km * 0.9 OR x.hours >= x.every_hours * 0.9 OR x.due <= p_today + 14 THEN 'soon'
              ELSE 'ok' END,
         x.usage AND x.done_on < p_today - 1 AND (x.to_day IS NULL OR x.from_day > x.done_on + 1 OR x.to_day < p_today - 2)
    FROM (
      SELECT p.id, p.every_km, p.every_hours, p.done_on, t.usage, s.from_day, s.to_day, d.unknown, t.due,
             CASE WHEN t.usage THEN floor(p.extra_km + d.km) END AS km,
             CASE WHEN t.usage THEN floor(p.extra_hours + d.ms / 3600000.0) END AS hours,
             greatest((p.extra_km + d.km) / p.every_km, (p.extra_hours + d.ms / 3600000.0) / p.every_hours,
                      (p_today - p.done_on)::numeric / nullif(t.due - p.done_on, 0)) AS progress
        FROM public.maintenance_plans p
        CROSS JOIN LATERAL (SELECT p.every_km IS NOT NULL OR p.every_hours IS NOT NULL AS usage,
                                   (p.done_on + make_interval(months => p.every_months))::date AS due) t
        LEFT JOIN public.unit_usage_state s ON s.tenant_id = p.tenant_id AND s.unit_id = p.unit_id
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(z.km::numeric), 0) AS km, coalesce(sum(z.engine_ms), 0)::numeric AS ms,
                 (count(*) FILTER (WHERE z.engine_ms IS NULL AND z.km >= 1))::integer AS unknown
            FROM public.unit_usage_days z
           WHERE t.usage AND z.tenant_id = p.tenant_id AND z.unit_id = p.unit_id AND z.day > p.done_on AND z.day <= p_today) d
       WHERE p.tenant_id = p_tenant) x
$$;

-- Дараагийн тооцох машин, өдрүүд (≤ 14). Шинэ төлөвлөгөөнд сүүлийн өдрүүдээс нь эхэлж хойш нөхнө.
CREATE FUNCTION app.unit_usage_due(p_skip uuid[])
  RETURNS TABLE (tenant_id uuid, unit_id uuid, timezone text, ignition boolean, stop_min integer, stop_speed integer, from_day text, to_day text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH want AS (
    SELECT p.tenant_id, p.unit_id, min(p.done_on) + 1 AS first FROM public.maintenance_plans p
     WHERE (p.every_km IS NOT NULL OR p.every_hours IS NOT NULL) AND p.unit_id <> ALL (p_skip) GROUP BY 1, 2
  ), due AS (
    SELECT w.*, t.timezone, (now() AT TIME ZONE t.timezone)::date - 1 AS last, s.from_day, s.to_day
      FROM want w JOIN public.tenants t ON t.id = w.tenant_id AND t.status = 'active'
      LEFT JOIN public.unit_usage_state s ON s.tenant_id = w.tenant_id AND s.unit_id = w.unit_id
  ), job AS (
    SELECT d.*, CASE WHEN d.to_day IS NULL THEN greatest(d.first, d.last - 13)
                     WHEN d.to_day < d.last THEN greatest(d.from_day, d.to_day - 6)
                     ELSE greatest(d.first, d.from_day - 14) END AS a,
                CASE WHEN d.to_day IS NULL THEN d.last
                     WHEN d.to_day < d.last THEN least(d.last, d.to_day + 7)
                     ELSE d.from_day - 1 END AS b
      FROM due d WHERE d.first <= d.last AND (d.to_day IS NULL OR d.to_day < d.last OR d.first < d.from_day)
  )
  SELECT j.tenant_id, j.unit_id, j.timezone, u.ignition_sensor <> 'none', u.stop_min_minutes, u.stop_speed_kmh::integer, j.a::text, j.b::text
    FROM job j JOIN public.units u ON u.tenant_id = j.tenant_id AND u.id = j.unit_id AND u.status <> 'deleted'
   ORDER BY j.b DESC, j.unit_id LIMIT 1
$$;

-- p_days: [{"day", "km", "engine_ms"}], хүрээний өдөр бүр.
CREATE FUNCTION app.save_unit_usage(p_tenant uuid, p_unit uuid, p_from date, p_to date, p_days jsonb) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO public.unit_usage_days (tenant_id, unit_id, day, km, engine_ms)
  SELECT p_tenant, p_unit, d.day, d.km, d.engine_ms FROM jsonb_to_recordset(p_days) AS d (day date, km real, engine_ms bigint)
   WHERE d.day BETWEEN p_from AND p_to
  ON CONFLICT (tenant_id, unit_id, day) DO UPDATE SET km = excluded.km, engine_ms = excluded.engine_ms;
  -- Залгаагүй хүрээ (зэрэг ажилласан процесс) бол өргөтгөхгүй: завсар үлдэж болохгүй.
  INSERT INTO public.unit_usage_state AS s (tenant_id, unit_id, from_day, to_day) VALUES (p_tenant, p_unit, p_from, p_to)
  ON CONFLICT (tenant_id, unit_id) DO UPDATE SET from_day = least(s.from_day, excluded.from_day), to_day = greatest(s.to_day, excluded.to_day)
   WHERE excluded.from_day <= s.to_day + 1 AND excluded.to_day >= s.from_day - 1;
$$;

-- Тухайн өдөр сануулах төлөвлөгөөнөөс энэ хүнд хамаатай, одоо ч хийгдээгүй нь.
CREATE FUNCTION app.maintenance_digest(p_tenant uuid, p_user uuid, p_day date)
  RETURNS TABLE (unit_name text, plate_number text, name text, state text, due_on date, progress numeric)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH RECURSIVE u AS (
    SELECT x.id, x.unit_access FROM public.users x
     WHERE x.tenant_id = p_tenant AND x.id = p_user AND x.status = 'active' AND x.email IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.role_permissions rp
                    WHERE rp.tenant_id = x.tenant_id AND rp.role_id = x.role_id AND rp.permission::text = 'units.configure')
  ), grp AS (
    SELECT ug.group_id AS id FROM public.user_unit_groups ug JOIN u ON ug.user_id = u.id
     WHERE ug.tenant_id = p_tenant AND u.unit_access = 'groups'
    UNION
    SELECT c.id FROM public.unit_groups c JOIN grp ON c.parent_id = grp.id WHERE c.tenant_id = p_tenant
  )
  SELECT un.name, un.plate_number, p.name, s.state, s.due_on, s.progress
    FROM public.maintenance_reminders r
    JOIN public.maintenance_plans p ON p.tenant_id = r.tenant_id AND p.id = r.plan_id AND app.maintenance_cycle(p) = r.cycle
    -- Одоогийн төлөв: илгээхээс өмнө хийсэн гэж тэмдэглэсэн бол орохгүй.
    JOIN app.maintenance_status(p_tenant, p_day) s ON s.plan_id = p.id AND s.state <> 'ok'
    JOIN public.units un ON un.tenant_id = p.tenant_id AND un.id = p.unit_id AND un.status <> 'deleted'
   WHERE r.tenant_id = p_tenant AND r.day = p_day
     AND (EXISTS (SELECT 1 FROM u WHERE u.unit_access = 'all')
          OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN grp ON grp.id = m.group_id
                      WHERE m.tenant_id = p_tenant AND m.unit_id = un.id))
$$;

-- Өдөрт нэг удаа, байгууллагын цагаар 08:00-оос.
CREATE FUNCTION app.queue_maintenance_reminders() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t record;
  n integer;
  total integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('app.queue_maintenance_reminders', 0));
  FOR t IN
    SELECT x.id, (now() AT TIME ZONE x.timezone)::date AS today FROM public.tenants x
     WHERE x.status = 'active' AND extract(hour FROM now() AT TIME ZONE x.timezone) >= 8
       AND EXISTS (SELECT 1 FROM public.maintenance_plans p WHERE p.tenant_id = x.id)
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.maintenance_reminders r WHERE r.tenant_id = t.id AND r.day = t.today)
               OR EXISTS (SELECT 1 FROM public.maintenance_mails m WHERE m.tenant_id = t.id AND m.day = t.today);
    INSERT INTO public.maintenance_reminders (tenant_id, plan_id, cycle, stage, day)
    SELECT p.tenant_id, p.id, app.maintenance_cycle(p), s.state, t.today
      FROM public.maintenance_plans p JOIN app.maintenance_status(t.id, t.today) s ON s.plan_id = p.id AND s.state <> 'ok'
      JOIN public.units un ON un.tenant_id = p.tenant_id AND un.id = p.unit_id AND un.status <> 'deleted'
     WHERE p.tenant_id = t.id
    ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO public.maintenance_mails (tenant_id, user_id, day)
    SELECT u.tenant_id, u.id, t.today FROM public.users u
     WHERE u.tenant_id = t.id AND EXISTS (SELECT 1 FROM app.maintenance_digest(u.tenant_id, u.id, t.today))
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;
  END LOOP;
  RETURN total;
END $$;

CREATE FUNCTION app.claim_maintenance_mails(p_limit integer)
  RETURNS TABLE (tenant_id uuid, user_id uuid, day text, attempt integer, email text, name text, today text, total integer, items jsonb)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  UPDATE public.maintenance_mails m SET state = 'skipped', due_at = NULL
   WHERE m.state = 'pending' AND m.due_at <= now()
     AND NOT EXISTS (SELECT 1 FROM app.maintenance_digest(m.tenant_id, m.user_id, m.day));
  UPDATE public.maintenance_mails m SET state = 'failed', error = 'email_service', due_at = NULL
   WHERE m.state = 'pending' AND m.due_at <= now() AND m.created_at < now() - interval '3 days';
  RETURN QUERY
  WITH due AS (
    SELECT m.tenant_id, m.user_id, m.day FROM public.maintenance_mails m
     WHERE m.state = 'pending' AND m.due_at <= now() ORDER BY m.due_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.maintenance_mails m SET attempts = m.attempts + 1, due_at = now() + interval '2 minutes'
      FROM due d WHERE m.tenant_id = d.tenant_id AND m.user_id = d.user_id AND m.day = d.day
    RETURNING m.tenant_id, m.user_id, m.day, m.attempts
  )
  SELECT m.tenant_id, m.user_id, m.day::text, m.attempts, u.email, u.display_name, (now() AT TIME ZONE t.timezone)::date::text, x.total, x.items
    FROM upd m
    JOIN public.tenants t ON t.id = m.tenant_id
    JOIN public.users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
    CROSS JOIN LATERAL (
      SELECT count(*)::integer AS total,
             jsonb_agg(jsonb_build_object('unit_name', g.unit_name, 'plate_number', g.plate_number, 'name', g.name, 'state', g.state,
                                          'due_on', g.due_on) ORDER BY g.progress DESC, g.unit_name) FILTER (WHERE g.n <= 20) AS items
        FROM (SELECT z.*, row_number() OVER (ORDER BY z.progress DESC, z.unit_name) AS n
                FROM app.maintenance_digest(m.tenant_id, m.user_id, m.day) z) g) x
   WHERE x.total > 0;
END $$;

-- Бүтэлгүйтвэл 1, 4, 16, 60, 60 минутын дараа (finish_document_mail-тай ижил).
CREATE FUNCTION app.finish_maintenance_mail(p_tenant uuid, p_user uuid, p_day date, p_attempt integer, p_ok boolean,
                                         p_permanent boolean, p_error text) RETURNS text
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.maintenance_mails m
       SET state = CASE WHEN p_ok THEN 'sent' WHEN p_permanent OR m.attempts >= 6 THEN 'failed' ELSE 'pending' END,
           error = left(p_error, 100), sent_at = CASE WHEN p_ok THEN now() END,
           due_at = CASE WHEN NOT p_ok AND NOT p_permanent AND m.attempts < 6
                         THEN now() + least(interval '1 hour', interval '1 minute' * power(4, m.attempts - 1)) END
     WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.day = p_day AND m.state = 'pending' AND m.attempts = p_attempt
    RETURNING m.state
  ) SELECT coalesce((SELECT CASE state WHEN 'pending' THEN 'retry' ELSE state END FROM upd), 'stale')
$$;
CREATE FUNCTION app.maintenance_mail_backlog() RETURNS TABLE (pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*), coalesce(greatest(extract(epoch FROM now() - min(m.due_at)), 0), 0)::double precision
    FROM public.maintenance_mails m WHERE m.state = 'pending'
$$;

GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.maintenance_digest(uuid, uuid, date) OWNER TO gps_reports_writer;
ALTER FUNCTION app.queue_maintenance_reminders() OWNER TO gps_reports_writer;
ALTER FUNCTION app.claim_maintenance_mails(integer) OWNER TO gps_reports_writer;
ALTER FUNCTION app.finish_maintenance_mail(uuid, uuid, date, integer, boolean, boolean, text) OWNER TO gps_reports_writer;
ALTER FUNCTION app.maintenance_mail_backlog() OWNER TO gps_reports_writer;
ALTER FUNCTION app.unit_usage_due(uuid[]) OWNER TO gps_reports_writer;
ALTER FUNCTION app.save_unit_usage(uuid, uuid, date, date, jsonb) OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION app.maintenance_digest(uuid, uuid, date),
  app.queue_maintenance_reminders(),
  app.claim_maintenance_mails(integer),
  app.finish_maintenance_mail(uuid, uuid, date, integer, boolean, boolean, text),
  app.maintenance_mail_backlog(),
  app.unit_usage_due(uuid[]),
  app.save_unit_usage(uuid, uuid, date, date, jsonb),
  app.maintenance_status(uuid, date), app.maintenance_cycle(maintenance_plans) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.maintenance_status(uuid, date) TO gps_app, gps_reports_writer;
GRANT EXECUTE ON FUNCTION app.maintenance_cycle(maintenance_plans) TO gps_reports_writer;
GRANT EXECUTE ON FUNCTION app.queue_maintenance_reminders(), app.unit_usage_due(uuid[]), app.save_unit_usage(uuid, uuid, date, date, jsonb) TO gps_reports;
GRANT EXECUTE ON FUNCTION app.claim_maintenance_mails(integer), app.finish_maintenance_mail(uuid, uuid, date, integer, boolean, boolean, text), app.maintenance_mail_backlog() TO gps_notify;

-- Өглөөний товч мэдээнд хэтэрсэн засвар нэмэгдэнэ; бусад нь 20270319000100-тай ижил.
CREATE OR REPLACE FUNCTION app.morning_brief_content(p_tenant uuid, p_user uuid, p_silent uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_access text;
  v_role   uuid;
  v_today  date;
  v_units  uuid[];
  v_perms  text[];
  v_out    jsonb := '{}';
  v_part   jsonb;
BEGIN
  SELECT u.unit_access, u.role_id, (now() AT TIME ZONE t.timezone)::date INTO v_access, v_role, v_today
    FROM public.users u JOIN public.tenants t ON t.id = u.tenant_id AND t.status = 'active'
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.status = 'active';
  IF NOT FOUND THEN RETURN v_out; END IF;
  SELECT coalesce(array_agg(rp.permission::text), '{}') INTO v_perms FROM public.role_permissions rp
   WHERE rp.tenant_id = p_tenant AND rp.role_id = v_role;
  -- app.visible_unit_ids-тэй ижил дүрэм: энд байгууллагын session алга.
  WITH RECURSIVE grp AS (
    SELECT g.group_id AS id FROM public.user_unit_groups g WHERE g.tenant_id = p_tenant AND g.user_id = p_user
    UNION
    SELECT c.id FROM public.unit_groups c JOIN grp ON c.parent_id = grp.id WHERE c.tenant_id = p_tenant
  )
  SELECT coalesce(array_agg(un.id), '{}') INTO v_units FROM public.units un
   WHERE un.tenant_id = p_tenant AND un.status <> 'deleted'
     AND (v_access = 'all' OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN grp ON grp.id = m.group_id
                                       WHERE m.tenant_id = p_tenant AND m.unit_id = un.id));

  IF 'positions.view' = ANY (v_perms) AND app.module_active(p_tenant, 'alerts') THEN
    WITH a AS (
      SELECT x.severity, x.assignee_id FROM public.alerts x
       WHERE x.tenant_id = p_tenant AND x.fired_at > now() - interval '1 day' AND x.acknowledged_at IS NULL
         AND x.superseded_at IS NULL AND x.recompute_id IS NULL AND x.unit_id = ANY (v_units)
    ), o AS (
      SELECT u.display_name AS name, count(*)::integer AS n FROM a JOIN public.users u ON u.tenant_id = p_tenant AND u.id = a.assignee_id
       GROUP BY u.id, u.display_name
    )
    SELECT jsonb_build_object('total', count(*), 'critical', count(*) FILTER (WHERE a.severity = 'critical'),
             'unassigned', count(*) FILTER (WHERE a.assignee_id IS NULL),
             'owners', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'n', o.n) ORDER BY o.n DESC, o.name), '[]') FROM o))
      INTO v_part FROM a HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('alerts', v_part); END IF;
  END IF;

  IF 'orders.manage' = ANY (v_perms) AND app.module_active(p_tenant, 'delivery') THEN
    v_part := NULL;
    WITH late AS (
      SELECT un.id, un.name FROM public.orders o
        LEFT JOIN public.routes r ON r.tenant_id = o.tenant_id AND r.id = o.route_id
        LEFT JOIN public.units un ON un.tenant_id = r.tenant_id AND un.id = r.unit_id
       WHERE o.tenant_id = p_tenant AND o.status IN ('new', 'assigned', 'accepted', 'in_progress') AND o.dropoff_to < now()
         AND (o.route_id IS NULL OR un.id = ANY (v_units) OR (v_access = 'all' AND un.status = 'deleted'))
    )
    SELECT jsonb_build_object('total', count(*), 'machines', count(DISTINCT l.id),
             'units', (SELECT coalesce(jsonb_agg(z.name ORDER BY z.name), '[]') FROM (SELECT DISTINCT y.id, y.name FROM late y WHERE y.id IS NOT NULL ORDER BY y.name LIMIT 3) z))
      INTO v_part FROM late l HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('orders', v_part); END IF;
  END IF;

  IF 'positions.view' = ANY (v_perms) AND cardinality(v_units) > 0 THEN
    v_part := NULL;
    IF p_silent IS NULL THEN
      v_part := '{"unknown": true}';
    ELSE
      SELECT jsonb_build_object('total', count(*), 'machines', count(*), 'units', jsonb_agg(z.name ORDER BY z.name) FILTER (WHERE z.k <= 3)) INTO v_part
        FROM (SELECT un.name, row_number() OVER (ORDER BY un.name, un.id) AS k FROM public.units un
               WHERE un.tenant_id = p_tenant AND un.status = 'active' AND un.id = ANY (p_silent) AND un.id = ANY (v_units)) z HAVING count(*) > 0;
    END IF;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('silent', v_part); END IF;
  END IF;

  IF 'drivers.view' = ANY (v_perms) THEN
    v_part := NULL;
    SELECT jsonb_build_object('total', count(DISTINCT z.driver_id), 'machines', count(*), 'units', jsonb_agg(z.name ORDER BY z.name) FILTER (WHERE z.k <= 3)) INTO v_part
      FROM (SELECT a.driver_id, un.name, row_number() OVER (ORDER BY un.name, un.id) AS k
              FROM public.driver_assignments a
              JOIN public.drivers d ON d.tenant_id = a.tenant_id AND d.id = a.driver_id AND d.licence_expires_on < v_today
              JOIN public.units un ON un.tenant_id = a.tenant_id AND un.id = a.unit_id
             WHERE a.tenant_id = p_tenant AND a.ended_at IS NULL AND a.unit_id = ANY (v_units)) z HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('licences', v_part); END IF;
  END IF;

  IF 'units.configure' = ANY (v_perms) THEN
    v_part := NULL;
    WITH doc AS (
      SELECT un.id, un.name FROM public.unit_documents d JOIN public.units un ON un.tenant_id = d.tenant_id AND un.id = d.unit_id
       WHERE d.tenant_id = p_tenant AND d.unit_id = ANY (v_units) AND d.expires_on < v_today
         AND NOT EXISTS (SELECT 1 FROM public.unit_documents n
                          WHERE n.tenant_id = d.tenant_id AND n.unit_id = d.unit_id AND n.kind = d.kind
                            AND lower(coalesce(n.title, '')) = lower(coalesce(d.title, '')) AND (n.expires_on, n.id) > (d.expires_on, d.id))
    )
    SELECT jsonb_build_object('total', count(*), 'machines', count(DISTINCT c.id),
             'units', (SELECT jsonb_agg(z.name ORDER BY z.name) FROM (SELECT DISTINCT y.id, y.name FROM doc y ORDER BY y.name LIMIT 3) z))
      INTO v_part FROM doc c HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('documents', v_part); END IF;
    v_part := NULL;
    WITH due AS (
      SELECT un.id, un.name FROM public.maintenance_plans p JOIN app.maintenance_status(p_tenant, v_today) s ON s.plan_id = p.id AND s.state = 'overdue'
        JOIN public.units un ON un.tenant_id = p.tenant_id AND un.id = p.unit_id
       WHERE p.tenant_id = p_tenant AND p.unit_id = ANY (v_units)
    )
    SELECT jsonb_build_object('total', count(*), 'machines', count(DISTINCT c.id),
             'units', (SELECT jsonb_agg(z.name ORDER BY z.name) FROM (SELECT DISTINCT y.id, y.name FROM due y ORDER BY y.name LIMIT 3) z))
      INTO v_part FROM due c HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('maintenance', v_part); END IF;
  END IF;
  RETURN v_out;
END $$;

CREATE OR REPLACE FUNCTION app.tenant_purge_tables()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT ARRAY[
    'announcement_reads', 'support_mails', 'tenant_flags', 'support_views', 'tenant_usage_days', 'support_messages', 'support_tickets', 'unit_template_units', 'unit_templates', 'alert_recomputes', 'alert_actions', 'alert_deliveries', 'alert_rule_geofence_groups', 'alert_rule_geofences', 'alert_rule_unit_groups', 'alert_rule_units',
    'alerts', 'api_key_groups', 'api_key_usage', 'api_key_reads', 'chat_messages', 'data_export_files', 'data_export_links', 'delivery_proof_files',
    'device_commands', 'driver_actions', 'driver_app_invites', 'driver_assignment_log', 'driver_assignments', 'driver_field_defs',
    'driver_pushes', 'driver_units', 'geofence_group_members', 'installation_devices', 'installation_events', 'installation_invites', 'installation_photos',
    'invoice_mails', 'login_events', 'module_requests', 'order_counters', 'place_field_defs', 'place_photos', 'report_runs',
    'report_schedule_recipients', 'role_permissions', 'route_stop_orders', 'unit_document_files', 'unit_document_mails',
    'unit_document_reminders', 'maintenance_mails', 'maintenance_reminders', 'maintenance_records', 'maintenance_plans',
    'unit_usage_days', 'unit_usage_state', 'unit_drive_factors', 'unit_field_defs', 'unit_group_members', 'unit_photos', 'unit_sensors', 'user_devices',
    'user_login_mails', 'morning_briefs', 'user_notification_settings', 'user_push_devices', 'user_unit_groups', 'alert_rule_versions', 'chat_threads',
    'data_exports', 'delivery_proofs', 'devices', 'driver_push_devices', 'geofence_groups', 'geofences', 'installation_job_units',
    'order_files', 'report_schedules', 'route_stops', 'unit_documents', 'user_sessions', 'webhooks', 'alert_rules', 'drivers',
    'installation_jobs', 'order_events', 'report_templates', 'api_keys', 'orders', 'unit_groups', 'places', 'routes', 'units', 'users', 'roles',
    -- Дээрх устгал бүр мөр нэмдэг тул хамгийн сүүлд.
    'audit_log']
$function$;

-- Гэрээ дуусахад татах багц.
CREATE POLICY export_read ON maintenance_plans FOR SELECT TO gps_export_writer USING (true);
CREATE POLICY export_read ON maintenance_records FOR SELECT TO gps_export_writer USING (true);
GRANT SELECT ON maintenance_plans, maintenance_records TO gps_export_writer;
CREATE OR REPLACE FUNCTION app.data_export_rows(p_tenant uuid, p_id uuid, p_attempt integer, p_set text, p_after uuid, p_limit integer)
 RETURNS TABLE(id uuid, data jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_after uuid := coalesce(p_after, '00000000-0000-0000-0000-000000000000');
BEGIN
  PERFORM app.data_export_live(p_tenant, p_id, p_attempt);
  CASE p_set
  WHEN 'units' THEN RETURN QUERY
    SELECT u.id, to_jsonb(u) || jsonb_build_object('groups',
             (SELECT string_agg(g.name, ', ' ORDER BY g.name) FROM public.unit_group_members m
                JOIN public.unit_groups g ON g.tenant_id = m.tenant_id AND g.id = m.group_id WHERE m.tenant_id = u.tenant_id AND m.unit_id = u.id))
      FROM public.units u WHERE u.tenant_id = p_tenant AND u.id > v_after ORDER BY u.id LIMIT p_limit;
  WHEN 'devices' THEN RETURN QUERY
    SELECT d.id, to_jsonb(d) || jsonb_build_object('unit', u.name)
      FROM public.devices d LEFT JOIN public.units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
     WHERE d.tenant_id = p_tenant AND d.id > v_after ORDER BY d.id LIMIT p_limit;
  WHEN 'unit_documents' THEN RETURN QUERY
    SELECT d.id, to_jsonb(d) || jsonb_build_object('unit', u.name)
      FROM public.unit_documents d JOIN public.units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
     WHERE d.tenant_id = p_tenant AND d.id > v_after ORDER BY d.id LIMIT p_limit;
  WHEN 'maintenance' THEN RETURN QUERY
    SELECT p.id, to_jsonb(p) || jsonb_build_object('unit', u.name)
      FROM public.maintenance_plans p JOIN public.units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id
     WHERE p.tenant_id = p_tenant AND p.id > v_after ORDER BY p.id LIMIT p_limit;
  WHEN 'maintenance_records' THEN RETURN QUERY
    SELECT r.id, to_jsonb(r) || jsonb_build_object('unit', u.name)
      FROM public.maintenance_records r JOIN public.units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
     WHERE r.tenant_id = p_tenant AND r.id > v_after ORDER BY r.id LIMIT p_limit;
  WHEN 'drivers' THEN RETURN QUERY
    SELECT d.id, jsonb_build_object('name', d.name, 'phone', d.phone, 'licence_number', d.licence_number, 'licence_classes', array_to_string(d.licence_classes, ', '),
             'licence_expires_on', d.licence_expires_on, 'external_id', d.external_id, 'note', d.note, 'custom_fields', d.custom_fields,
             'status', d.status, 'created_at', d.created_at)
      FROM public.drivers d WHERE d.tenant_id = p_tenant AND d.id > v_after ORDER BY d.id LIMIT p_limit;
  WHEN 'driver_assignments' THEN RETURN QUERY
    SELECT a.id, to_jsonb(a) || jsonb_build_object('unit', u.name, 'driver', d.name)
      FROM public.driver_assignments a JOIN public.units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
      JOIN public.drivers d ON d.tenant_id = a.tenant_id AND d.id = a.driver_id
     WHERE a.tenant_id = p_tenant AND a.id > v_after ORDER BY a.id LIMIT p_limit;
  WHEN 'places' THEN RETURN QUERY
    SELECT p.id, (to_jsonb(p) - 'location') || jsonb_build_object('lat', public.ST_Y(p.location), 'lon', public.ST_X(p.location))
      FROM public.places p WHERE p.tenant_id = p_tenant AND p.id > v_after ORDER BY p.id LIMIT p_limit;
  WHEN 'geofences' THEN RETURN QUERY
    -- KML-д тойрог байхгүй: олон өнцөгт болгоно. Замын өргөнийг тайлбарт.
    SELECT g.id, (to_jsonb(g) - 'geometry') || jsonb_build_object('kml', public.ST_AsKML(CASE WHEN g.kind = 'circle'
             THEN public.ST_Buffer(g.geometry::public.geography, g.radius_m)::public.geometry ELSE g.geometry END, 6))
      FROM public.geofences g WHERE g.tenant_id = p_tenant AND g.id > v_after ORDER BY g.id LIMIT p_limit;
  WHEN 'orders' THEN RETURN QUERY
    SELECT o.id, (to_jsonb(o) - 'pickup_location' - 'dropoff_location')
             || jsonb_build_object('pickup_lat', public.ST_Y(o.pickup_location), 'pickup_lon', public.ST_X(o.pickup_location),
                                   'dropoff_lat', public.ST_Y(o.dropoff_location), 'dropoff_lon', public.ST_X(o.dropoff_location),
                                   'service_date', r.service_date, 'unit', u.name)
      FROM public.orders o LEFT JOIN public.routes r ON r.tenant_id = o.tenant_id AND r.id = o.route_id
      LEFT JOIN public.units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
     WHERE o.tenant_id = p_tenant AND o.id > v_after ORDER BY o.id LIMIT p_limit;
  WHEN 'route_stops' THEN RETURN QUERY
    SELECT s.id, (to_jsonb(s) - 'location') || jsonb_build_object('lat', public.ST_Y(s.location), 'lon', public.ST_X(s.location),
             'service_date', r.service_date, 'unit', u.name)
      FROM public.route_stops s JOIN public.routes r ON r.tenant_id = s.tenant_id AND r.id = s.route_id
      LEFT JOIN public.units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
     WHERE s.tenant_id = p_tenant AND s.id > v_after ORDER BY s.id LIMIT p_limit;
  WHEN 'alerts' THEN RETURN QUERY
    SELECT a.id, to_jsonb(a) || jsonb_build_object('unit', u.name)
      FROM (SELECT * FROM public.alerts WHERE superseded_at IS NULL) a LEFT JOIN public.units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
     WHERE a.tenant_id = p_tenant AND a.id > v_after ORDER BY a.id LIMIT p_limit;
  ELSE RAISE EXCEPTION 'data_export: % гэсэн хүснэгт алга', p_set USING ERRCODE = '22023';
  END CASE;
END $function$
;

-- migrate:down
CREATE OR REPLACE FUNCTION app.data_export_rows(p_tenant uuid, p_id uuid, p_attempt integer, p_set text, p_after uuid, p_limit integer)
 RETURNS TABLE(id uuid, data jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_after uuid := coalesce(p_after, '00000000-0000-0000-0000-000000000000');
BEGIN
  PERFORM app.data_export_live(p_tenant, p_id, p_attempt);
  CASE p_set
  WHEN 'units' THEN RETURN QUERY
    SELECT u.id, to_jsonb(u) || jsonb_build_object('groups',
             (SELECT string_agg(g.name, ', ' ORDER BY g.name) FROM public.unit_group_members m
                JOIN public.unit_groups g ON g.tenant_id = m.tenant_id AND g.id = m.group_id WHERE m.tenant_id = u.tenant_id AND m.unit_id = u.id))
      FROM public.units u WHERE u.tenant_id = p_tenant AND u.id > v_after ORDER BY u.id LIMIT p_limit;
  WHEN 'devices' THEN RETURN QUERY
    SELECT d.id, to_jsonb(d) || jsonb_build_object('unit', u.name)
      FROM public.devices d LEFT JOIN public.units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
     WHERE d.tenant_id = p_tenant AND d.id > v_after ORDER BY d.id LIMIT p_limit;
  WHEN 'unit_documents' THEN RETURN QUERY
    SELECT d.id, to_jsonb(d) || jsonb_build_object('unit', u.name)
      FROM public.unit_documents d JOIN public.units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
     WHERE d.tenant_id = p_tenant AND d.id > v_after ORDER BY d.id LIMIT p_limit;
  WHEN 'drivers' THEN RETURN QUERY
    SELECT d.id, jsonb_build_object('name', d.name, 'phone', d.phone, 'licence_number', d.licence_number, 'licence_classes', array_to_string(d.licence_classes, ', '),
             'licence_expires_on', d.licence_expires_on, 'external_id', d.external_id, 'note', d.note, 'custom_fields', d.custom_fields,
             'status', d.status, 'created_at', d.created_at)
      FROM public.drivers d WHERE d.tenant_id = p_tenant AND d.id > v_after ORDER BY d.id LIMIT p_limit;
  WHEN 'driver_assignments' THEN RETURN QUERY
    SELECT a.id, to_jsonb(a) || jsonb_build_object('unit', u.name, 'driver', d.name)
      FROM public.driver_assignments a JOIN public.units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
      JOIN public.drivers d ON d.tenant_id = a.tenant_id AND d.id = a.driver_id
     WHERE a.tenant_id = p_tenant AND a.id > v_after ORDER BY a.id LIMIT p_limit;
  WHEN 'places' THEN RETURN QUERY
    SELECT p.id, (to_jsonb(p) - 'location') || jsonb_build_object('lat', public.ST_Y(p.location), 'lon', public.ST_X(p.location))
      FROM public.places p WHERE p.tenant_id = p_tenant AND p.id > v_after ORDER BY p.id LIMIT p_limit;
  WHEN 'geofences' THEN RETURN QUERY
    -- KML-д тойрог байхгүй: олон өнцөгт болгоно. Замын өргөнийг тайлбарт.
    SELECT g.id, (to_jsonb(g) - 'geometry') || jsonb_build_object('kml', public.ST_AsKML(CASE WHEN g.kind = 'circle'
             THEN public.ST_Buffer(g.geometry::public.geography, g.radius_m)::public.geometry ELSE g.geometry END, 6))
      FROM public.geofences g WHERE g.tenant_id = p_tenant AND g.id > v_after ORDER BY g.id LIMIT p_limit;
  WHEN 'orders' THEN RETURN QUERY
    SELECT o.id, (to_jsonb(o) - 'pickup_location' - 'dropoff_location')
             || jsonb_build_object('pickup_lat', public.ST_Y(o.pickup_location), 'pickup_lon', public.ST_X(o.pickup_location),
                                   'dropoff_lat', public.ST_Y(o.dropoff_location), 'dropoff_lon', public.ST_X(o.dropoff_location),
                                   'service_date', r.service_date, 'unit', u.name)
      FROM public.orders o LEFT JOIN public.routes r ON r.tenant_id = o.tenant_id AND r.id = o.route_id
      LEFT JOIN public.units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
     WHERE o.tenant_id = p_tenant AND o.id > v_after ORDER BY o.id LIMIT p_limit;
  WHEN 'route_stops' THEN RETURN QUERY
    SELECT s.id, (to_jsonb(s) - 'location') || jsonb_build_object('lat', public.ST_Y(s.location), 'lon', public.ST_X(s.location),
             'service_date', r.service_date, 'unit', u.name)
      FROM public.route_stops s JOIN public.routes r ON r.tenant_id = s.tenant_id AND r.id = s.route_id
      LEFT JOIN public.units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
     WHERE s.tenant_id = p_tenant AND s.id > v_after ORDER BY s.id LIMIT p_limit;
  WHEN 'alerts' THEN RETURN QUERY
    SELECT a.id, to_jsonb(a) || jsonb_build_object('unit', u.name)
      FROM (SELECT * FROM public.alerts WHERE superseded_at IS NULL) a LEFT JOIN public.units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
     WHERE a.tenant_id = p_tenant AND a.id > v_after ORDER BY a.id LIMIT p_limit;
  ELSE RAISE EXCEPTION 'data_export: % гэсэн хүснэгт алга', p_set USING ERRCODE = '22023';
  END CASE;
END $function$
;
CREATE OR REPLACE FUNCTION app.tenant_purge_tables()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT ARRAY[
    'announcement_reads', 'support_mails', 'tenant_flags', 'support_views', 'tenant_usage_days', 'support_messages', 'support_tickets', 'unit_template_units', 'unit_templates', 'alert_recomputes', 'alert_actions', 'alert_deliveries', 'alert_rule_geofence_groups', 'alert_rule_geofences', 'alert_rule_unit_groups', 'alert_rule_units',
    'alerts', 'api_key_groups', 'api_key_usage', 'api_key_reads', 'chat_messages', 'data_export_files', 'data_export_links', 'delivery_proof_files',
    'device_commands', 'driver_actions', 'driver_app_invites', 'driver_assignment_log', 'driver_assignments', 'driver_field_defs',
    'driver_pushes', 'driver_units', 'geofence_group_members', 'installation_devices', 'installation_events', 'installation_invites', 'installation_photos',
    'invoice_mails', 'login_events', 'module_requests', 'order_counters', 'place_field_defs', 'place_photos', 'report_runs',
    'report_schedule_recipients', 'role_permissions', 'route_stop_orders', 'unit_document_files', 'unit_document_mails',
    'unit_document_reminders', 'unit_drive_factors', 'unit_field_defs', 'unit_group_members', 'unit_photos', 'unit_sensors', 'user_devices',
    'user_login_mails', 'morning_briefs', 'user_notification_settings', 'user_push_devices', 'user_unit_groups', 'alert_rule_versions', 'chat_threads',
    'data_exports', 'delivery_proofs', 'devices', 'driver_push_devices', 'geofence_groups', 'geofences', 'installation_job_units',
    'order_files', 'report_schedules', 'route_stops', 'unit_documents', 'user_sessions', 'webhooks', 'alert_rules', 'drivers',
    'installation_jobs', 'order_events', 'report_templates', 'api_keys', 'orders', 'unit_groups', 'places', 'routes', 'units', 'users', 'roles',
    -- Дээрх устгал бүр мөр нэмдэг тул хамгийн сүүлд.
    'audit_log']
$function$;
CREATE OR REPLACE FUNCTION app.morning_brief_content(p_tenant uuid, p_user uuid, p_silent uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_access text;
  v_role   uuid;
  v_today  date;
  v_units  uuid[];
  v_perms  text[];
  v_out    jsonb := '{}';
  v_part   jsonb;
BEGIN
  SELECT u.unit_access, u.role_id, (now() AT TIME ZONE t.timezone)::date INTO v_access, v_role, v_today
    FROM public.users u JOIN public.tenants t ON t.id = u.tenant_id AND t.status = 'active'
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.status = 'active';
  IF NOT FOUND THEN RETURN v_out; END IF;
  SELECT coalesce(array_agg(rp.permission::text), '{}') INTO v_perms FROM public.role_permissions rp
   WHERE rp.tenant_id = p_tenant AND rp.role_id = v_role;
  -- app.visible_unit_ids-тэй ижил дүрэм: энд байгууллагын session алга.
  WITH RECURSIVE grp AS (
    SELECT g.group_id AS id FROM public.user_unit_groups g WHERE g.tenant_id = p_tenant AND g.user_id = p_user
    UNION
    SELECT c.id FROM public.unit_groups c JOIN grp ON c.parent_id = grp.id WHERE c.tenant_id = p_tenant
  )
  SELECT coalesce(array_agg(un.id), '{}') INTO v_units FROM public.units un
   WHERE un.tenant_id = p_tenant AND un.status <> 'deleted'
     AND (v_access = 'all' OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN grp ON grp.id = m.group_id
                                       WHERE m.tenant_id = p_tenant AND m.unit_id = un.id));

  IF 'positions.view' = ANY (v_perms) AND app.module_active(p_tenant, 'alerts') THEN
    WITH a AS (
      SELECT x.severity, x.assignee_id FROM public.alerts x
       WHERE x.tenant_id = p_tenant AND x.fired_at > now() - interval '1 day' AND x.acknowledged_at IS NULL
         AND x.superseded_at IS NULL AND x.recompute_id IS NULL AND x.unit_id = ANY (v_units)
    ), o AS (
      SELECT u.display_name AS name, count(*)::integer AS n FROM a JOIN public.users u ON u.tenant_id = p_tenant AND u.id = a.assignee_id
       GROUP BY u.id, u.display_name
    )
    SELECT jsonb_build_object('total', count(*), 'critical', count(*) FILTER (WHERE a.severity = 'critical'),
             'unassigned', count(*) FILTER (WHERE a.assignee_id IS NULL),
             'owners', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'n', o.n) ORDER BY o.n DESC, o.name), '[]') FROM o))
      INTO v_part FROM a HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('alerts', v_part); END IF;
  END IF;

  IF 'orders.manage' = ANY (v_perms) AND app.module_active(p_tenant, 'delivery') THEN
    v_part := NULL;
    WITH late AS (
      SELECT un.id, un.name FROM public.orders o
        LEFT JOIN public.routes r ON r.tenant_id = o.tenant_id AND r.id = o.route_id
        LEFT JOIN public.units un ON un.tenant_id = r.tenant_id AND un.id = r.unit_id
       WHERE o.tenant_id = p_tenant AND o.status IN ('new', 'assigned', 'accepted', 'in_progress') AND o.dropoff_to < now()
         AND (o.route_id IS NULL OR un.id = ANY (v_units) OR (v_access = 'all' AND un.status = 'deleted'))
    )
    SELECT jsonb_build_object('total', count(*), 'machines', count(DISTINCT l.id),
             'units', (SELECT coalesce(jsonb_agg(z.name ORDER BY z.name), '[]') FROM (SELECT DISTINCT y.id, y.name FROM late y WHERE y.id IS NOT NULL ORDER BY y.name LIMIT 3) z))
      INTO v_part FROM late l HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('orders', v_part); END IF;
  END IF;

  IF 'positions.view' = ANY (v_perms) AND cardinality(v_units) > 0 THEN
    v_part := NULL;
    IF p_silent IS NULL THEN
      v_part := '{"unknown": true}';
    ELSE
      SELECT jsonb_build_object('total', count(*), 'machines', count(*), 'units', jsonb_agg(z.name ORDER BY z.name) FILTER (WHERE z.k <= 3)) INTO v_part
        FROM (SELECT un.name, row_number() OVER (ORDER BY un.name, un.id) AS k FROM public.units un
               WHERE un.tenant_id = p_tenant AND un.status = 'active' AND un.id = ANY (p_silent) AND un.id = ANY (v_units)) z HAVING count(*) > 0;
    END IF;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('silent', v_part); END IF;
  END IF;

  IF 'drivers.view' = ANY (v_perms) THEN
    v_part := NULL;
    SELECT jsonb_build_object('total', count(DISTINCT z.driver_id), 'machines', count(*), 'units', jsonb_agg(z.name ORDER BY z.name) FILTER (WHERE z.k <= 3)) INTO v_part
      FROM (SELECT a.driver_id, un.name, row_number() OVER (ORDER BY un.name, un.id) AS k
              FROM public.driver_assignments a
              JOIN public.drivers d ON d.tenant_id = a.tenant_id AND d.id = a.driver_id AND d.licence_expires_on < v_today
              JOIN public.units un ON un.tenant_id = a.tenant_id AND un.id = a.unit_id
             WHERE a.tenant_id = p_tenant AND a.ended_at IS NULL AND a.unit_id = ANY (v_units)) z HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('licences', v_part); END IF;
  END IF;

  IF 'units.configure' = ANY (v_perms) THEN
    v_part := NULL;
    WITH doc AS (
      SELECT un.id, un.name FROM public.unit_documents d JOIN public.units un ON un.tenant_id = d.tenant_id AND un.id = d.unit_id
       WHERE d.tenant_id = p_tenant AND d.unit_id = ANY (v_units) AND d.expires_on < v_today
         AND NOT EXISTS (SELECT 1 FROM public.unit_documents n
                          WHERE n.tenant_id = d.tenant_id AND n.unit_id = d.unit_id AND n.kind = d.kind
                            AND lower(coalesce(n.title, '')) = lower(coalesce(d.title, '')) AND (n.expires_on, n.id) > (d.expires_on, d.id))
    )
    SELECT jsonb_build_object('total', count(*), 'machines', count(DISTINCT c.id),
             'units', (SELECT jsonb_agg(z.name ORDER BY z.name) FROM (SELECT DISTINCT y.id, y.name FROM doc y ORDER BY y.name LIMIT 3) z))
      INTO v_part FROM doc c HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('documents', v_part); END IF;
  END IF;
  RETURN v_out;
END $$;
DROP FUNCTION app.save_unit_usage(uuid, uuid, date, date, jsonb);
DROP FUNCTION app.unit_usage_due(uuid[]);
DROP FUNCTION app.maintenance_mail_backlog();
DROP FUNCTION app.finish_maintenance_mail(uuid, uuid, date, integer, boolean, boolean, text);
DROP FUNCTION app.claim_maintenance_mails(integer);
DROP FUNCTION app.queue_maintenance_reminders();
DROP FUNCTION app.maintenance_digest(uuid, uuid, date);
DROP FUNCTION app.maintenance_status(uuid, date);
DROP FUNCTION app.maintenance_cycle(maintenance_plans);
DROP TABLE maintenance_mails, maintenance_reminders, unit_usage_state, unit_usage_days, maintenance_records, maintenance_plans;
