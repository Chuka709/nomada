-- M09 [P1]: байгууллага бүрийн хэрэглээ (мессеж, тайлан, API, анхааруулгын мэдэгдэл) өдрөөр. Зөвхөн манай ажилтан харна.
-- `reports` процесс цаг тутам сүүлийн өдрүүдийг дахин тооцно (api/src/usage). Нэхэмжлэлд хэрэглэхгүй: төлбөр машин, модулиар.
-- Дарааллаар: энэ migration, ClickHouse-ийн gps_reports-д raw_packets-ийн эрх → reports процесс, админ API → админ вэб.

-- migrate:up
CREATE TABLE tenant_usage_days (
  tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  -- Улаанбаатарын өдөр: бүх байгууллагыг ижил өдрөөр харьцуулна.
  day             date        NOT NULL,
  -- Төхөөрөмжөөс ирсэн багц (raw_packets). Нэг багцад хэд хэдэн байршил байж болно.
  messages        bigint      NOT NULL DEFAULT 0 CHECK (messages >= 0),
  -- Тэр өдөр мессеж илгээсэн машин.
  units           integer     NOT NULL DEFAULT 0 CHECK (units >= 0),
  reports         integer     NOT NULL DEFAULT 0 CHECK (reports >= 0),
  api_requests    bigint      NOT NULL DEFAULT 0 CHECK (api_requests >= 0),
  alert_emails    integer     NOT NULL DEFAULT 0 CHECK (alert_emails >= 0),
  alert_telegrams integer     NOT NULL DEFAULT 0 CHECK (alert_telegrams >= 0),
  alert_pushes    integer     NOT NULL DEFAULT 0 CHECK (alert_pushes >= 0),
  webhooks        integer     NOT NULL DEFAULT 0 CHECK (webhooks >= 0),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, day)
);
CREATE INDEX tenant_usage_days_day_idx ON tenant_usage_days (day);
ALTER TABLE tenant_usage_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_usage_days FORCE ROW LEVEL SECURITY;
-- gps_app-д эрх олгоогүй: харилцагчийн API энэ хүснэгтийг уншихгүй.
CREATE POLICY tenant_isolation ON tenant_usage_days TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id())) WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY reports_writer_all ON tenant_usage_days TO gps_reports_writer USING (true) WITH CHECK (true);
CREATE POLICY platform_owner_read ON tenant_usage_days FOR SELECT TO gps_platform_owner USING (true);
CREATE POLICY purge_writer_read ON tenant_usage_days FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON tenant_usage_days FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
REVOKE ALL ON tenant_usage_days FROM PUBLIC, gps_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_usage_days TO gps_reports_writer;
GRANT SELECT ON tenant_usage_days TO gps_platform_owner;
GRANT SELECT, DELETE ON tenant_usage_days TO gps_purge_writer;

CREATE POLICY reports_writer_read ON api_key_usage FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON alert_deliveries FOR SELECT TO gps_reports_writer USING (true);
GRANT SELECT (tenant_id, day, requests) ON api_key_usage TO gps_reports_writer;
GRANT SELECT (tenant_id, alert_started_at, channel, status, finished_at) ON alert_deliveries TO gps_reports_writer;

-- Дахин тооцох өдрүүд: сүүлд бичсэнээс өмнөх өдрөөс өнөөдрийг хүртэл (процесс зогссон хугацааг нөхнө). raw_packets 30 хоног
-- хадгалагддаг тул 28 хоногоос хойш очихгүй.
CREATE FUNCTION app.usage_days() RETURNS TABLE (day date, from_at timestamptz, to_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT d::date, d AT TIME ZONE 'Asia/Ulaanbaatar', (d + interval '1 day') AT TIME ZONE 'Asia/Ulaanbaatar'
    FROM (SELECT (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date AS today) t,
         generate_series(greatest(t.today - 28, (SELECT max(u.day) - 1 FROM public.tenant_usage_days u))::timestamp,
                         t.today::timestamp, interval '1 day') d
   ORDER BY d
$$;

-- p_messages: [{tenant_id, messages, units}] — ClickHouse-ийн тухайн өдрийн дүн. Давтан дуудахад нэмэхгүй, дахин бичнэ.
-- Эх мөр нь дараа нь устаж болдог (түлхүүр, хэрэглэгч, тайлан) тоог бууруулахгүй. Буцаах: хэрэглээтэй байгууллагын тоо.
CREATE FUNCTION app.save_tenant_usage(p_day date, p_messages jsonb) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_from timestamptz := p_day::timestamp AT TIME ZONE 'Asia/Ulaanbaatar';
  v_to   timestamptz := (p_day + 1)::timestamp AT TIME ZONE 'Asia/Ulaanbaatar';
  n integer;
BEGIN
  INSERT INTO public.tenant_usage_days AS u
         (tenant_id, day, messages, units, reports, api_requests, alert_emails, alert_telegrams, alert_pushes, webhooks)
  SELECT t.id, p_day, coalesce(m.messages, 0), coalesce(m.units, 0), coalesce(r.n, 0), coalesce(k.n, 0),
         coalesce(a.emails, 0), coalesce(a.telegrams, 0), coalesce(a.pushes, 0), coalesce(a.webhooks, 0)
    FROM public.tenants t
    LEFT JOIN jsonb_to_recordset(p_messages) AS m (tenant_id uuid, messages bigint, units integer) ON m.tenant_id = t.id
    LEFT JOIN (SELECT x.tenant_id, count(*) AS n FROM public.report_runs x
                WHERE x.created_at >= v_from AND x.created_at < v_to GROUP BY 1) r ON r.tenant_id = t.id
    -- Энэ нь байгууллагын өөрийн цагаар тоологдсон өдөр (20270208000100).
    LEFT JOIN (SELECT x.tenant_id, sum(x.requests) AS n FROM public.api_key_usage x WHERE x.day = p_day GROUP BY 1) k
           ON k.tenant_id = t.id
    LEFT JOIN (SELECT x.tenant_id, count(*) FILTER (WHERE x.channel = 'email') AS emails,
                      count(*) FILTER (WHERE x.channel = 'telegram') AS telegrams,
                      count(*) FILTER (WHERE x.channel = 'push') AS pushes,
                      count(*) FILTER (WHERE x.channel = 'webhook') AS webhooks
                 FROM public.alert_deliveries x
                -- alert_started_at: зөвхөн хэрэгтэй partition. Мэдэгдэл хэдэн хоногоос илүү хүлээгддэггүй.
                WHERE x.status = 'sent' AND x.finished_at >= v_from AND x.finished_at < v_to
                  AND x.alert_started_at >= v_from - interval '31 days'
                GROUP BY 1) a ON a.tenant_id = t.id
   WHERE (m.messages > 0 OR r.n > 0 OR k.n > 0 OR a.tenant_id IS NOT NULL) AND NOT app.tenant_purging(t.id)
  ON CONFLICT (tenant_id, day) DO UPDATE
    SET messages = excluded.messages, units = excluded.units, reports = greatest(u.reports, excluded.reports),
        api_requests = greatest(u.api_requests, excluded.api_requests), alert_emails = greatest(u.alert_emails, excluded.alert_emails),
        alert_telegrams = greatest(u.alert_telegrams, excluded.alert_telegrams),
        alert_pushes = greatest(u.alert_pushes, excluded.alert_pushes), webhooks = greatest(u.webhooks, excluded.webhooks),
        updated_at = now();
  GET DIAGNOSTICS n = ROW_COUNT;
  -- 13 сар: өмнөх жилийн мөн сартай харьцуулахад хүрнэ.
  DELETE FROM public.tenant_usage_days u WHERE u.day < p_day - 400;
  RETURN n;
END $$;

REVOKE EXECUTE ON FUNCTION app.usage_days(), app.save_tenant_usage(date, jsonb) FROM PUBLIC;
GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.usage_days() OWNER TO gps_reports_writer;
ALTER FUNCTION app.save_tenant_usage(date, jsonb) OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
GRANT EXECUTE ON FUNCTION app.tenant_purging(uuid) TO gps_reports_writer;
SET LOCAL ROLE gps_reports_writer;
GRANT EXECUTE ON FUNCTION app.usage_days(), app.save_tenant_usage(date, jsonb) TO gps_reports;
RESET ROLE;

-- ---------- Манай ажилтан ----------
CREATE FUNCTION platform.need_usage_staff(p_staff uuid, p_days integer) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support', 'finance']) THEN
    RAISE EXCEPTION 'usage: эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 400 THEN
    RAISE EXCEPTION 'usage: хоног 1–400' USING ERRCODE = '22023';
  END IF;
END $$;

-- Нэг байгууллагын өдөр бүр, хэрэглээгүй өдөр 0-тэй. Сүүлийнх нь өнөөдөр.
CREATE FUNCTION platform.tenant_usage(p_staff uuid, p_tenant uuid, p_days integer)
  RETURNS TABLE (day date, messages bigint, units integer, reports integer, api_requests bigint, alert_emails integer,
                 alert_telegrams integer, alert_pushes integer, webhooks integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM platform.need_usage_staff(p_staff, p_days);
  PERFORM 1 FROM public.tenants t WHERE t.id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'usage: харилцагч олдсонгүй' USING ERRCODE = 'P0002'; END IF;
  RETURN QUERY
  SELECT d::date, coalesce(u.messages, 0), coalesce(u.units, 0), coalesce(u.reports, 0), coalesce(u.api_requests, 0),
         coalesce(u.alert_emails, 0), coalesce(u.alert_telegrams, 0), coalesce(u.alert_pushes, 0), coalesce(u.webhooks, 0)
    FROM (SELECT (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date AS today) t
    CROSS JOIN LATERAL generate_series((t.today - p_days + 1)::timestamp, t.today::timestamp, interval '1 day') d
    LEFT JOIN public.tenant_usage_days u ON u.tenant_id = p_tenant AND u.day = d::date
   ORDER BY d;
END $$;

-- Бүх байгууллагын нийлбэр. unit_days: мессеж илгээсэн машин-өдөр (нэг машины өдрийн ачааллыг харьцуулахад).
CREATE FUNCTION platform.usage_overview(p_staff uuid, p_days integer)
  RETURNS TABLE (tenant_id uuid, name text, status text, messages bigint, unit_days bigint, reports bigint, api_requests bigint,
                 alert_emails bigint, alert_telegrams bigint, alert_pushes bigint, webhooks bigint, updated_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM platform.need_usage_staff(p_staff, p_days);
  RETURN QUERY
  SELECT t.id, t.name, t.status, coalesce(sum(u.messages), 0)::bigint, coalesce(sum(u.units), 0)::bigint, coalesce(sum(u.reports), 0)::bigint,
         coalesce(sum(u.api_requests), 0)::bigint, coalesce(sum(u.alert_emails), 0)::bigint, coalesce(sum(u.alert_telegrams), 0)::bigint,
         coalesce(sum(u.alert_pushes), 0)::bigint, coalesce(sum(u.webhooks), 0)::bigint, max(u.updated_at)
    FROM public.tenants t
    LEFT JOIN public.tenant_usage_days u
           ON u.tenant_id = t.id AND u.day > (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date - p_days
   -- Өгөгдлийг нь устгасан байгууллага.
   WHERE NOT EXISTS (SELECT 1 FROM platform.tenant_closings c WHERE c.tenant_id = t.id AND c.state = 'done')
   GROUP BY t.id, t.name, t.status
   ORDER BY 4 DESC, t.name, t.id
   LIMIT 1000;
END $$;

GRANT SELECT (tenant_id, state) ON platform.tenant_closings TO gps_platform_owner;
GRANT CREATE ON SCHEMA platform TO gps_platform_owner;
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['platform.need_usage_staff(uuid, integer)', 'platform.tenant_usage(uuid, uuid, integer)',
    'platform.usage_overview(uuid, integer)'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_platform_owner', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA platform FROM gps_platform_owner;
SET LOCAL ROLE gps_platform_owner;
GRANT EXECUTE ON FUNCTION platform.tenant_usage(uuid, uuid, integer), platform.usage_overview(uuid, integer) TO gps_platform;
RESET ROLE;

-- Гэрээ дуусахад хамт устана.
DO $do$
DECLARE
  v_def text := pg_get_functiondef('app.tenant_purge_tables()'::regprocedure);
  v_old text := $q$'support_mails', $q$;
BEGIN
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'tenant_purge_tables: солих мөр яг нэг удаа олдсонгүй';
  END IF;
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(v_def, v_old, v_old || $q$'tenant_usage_days', $q$);
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;

-- migrate:down
DO $do$
BEGIN
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(pg_get_functiondef('app.tenant_purge_tables()'::regprocedure), $q$'tenant_usage_days', $q$, '');
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;
DROP FUNCTION platform.usage_overview(uuid, integer), platform.tenant_usage(uuid, uuid, integer),
  platform.need_usage_staff(uuid, integer), app.save_tenant_usage(date, jsonb), app.usage_days();
REVOKE SELECT (tenant_id, state) ON platform.tenant_closings FROM gps_platform_owner;
REVOKE EXECUTE ON FUNCTION app.tenant_purging(uuid) FROM gps_reports_writer;
REVOKE SELECT (tenant_id, alert_started_at, channel, status, finished_at) ON alert_deliveries FROM gps_reports_writer;
REVOKE SELECT (tenant_id, day, requests) ON api_key_usage FROM gps_reports_writer;
DROP POLICY reports_writer_read ON alert_deliveries;
DROP POLICY reports_writer_read ON api_key_usage;
DROP TABLE tenant_usage_days;
