-- Тайлангийн дараалал (M03, ADR-0020 §3–4). API мөр нэмнэ, `reports` процесс зөвхөн доорх функцээр авч ажиллуулна.
-- Үр дүн S3-д; энд зөвхөн төлөв, хүснэгтийн товчоо, объектын түлхүүр.

-- migrate:up
CREATE TABLE report_runs (
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  created_by    uuid NOT NULL,
  tables        text[] NOT NULL CHECK (cardinality(tables) BETWEEN 1 AND 20),
  -- Захиалах үед харагдаж байсан машинууд. Ажиллахдаа эрхийг дахин шалгана.
  unit_ids      uuid[] NOT NULL CHECK (cardinality(unit_ids) BETWEEN 1 AND 500),
  -- Дэлгэцэд: «Бүх машин», бүлгийн нэр гэх мэт.
  scope_label   text NOT NULL CHECK (length(scope_label) BETWEEN 1 AND 200),
  from_date     date NOT NULL,
  to_date       date NOT NULL,
  timezone      text NOT NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  units_done    integer NOT NULL DEFAULT 0,
  attempts      integer NOT NULL DEFAULT 0,
  -- running: түрээс; queued: дахин оролдох цаг.
  lease_until   timestamptz,
  error         text CHECK (length(error) <= 100),
  -- [{key, rows, parts, total}] ба гарсан файлын түлхүүрүүд.
  result        jsonb,
  object_keys   text[] NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  expires_at    timestamptz NOT NULL DEFAULT now() + interval '30 days',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  CHECK (to_date >= from_date AND to_date - from_date < 93),
  CHECK ((status = 'done') = (result IS NOT NULL))
);
CREATE INDEX report_runs_open_idx ON report_runs (tenant_id, created_at) WHERE status IN ('queued', 'running');
CREATE INDEX report_runs_user_idx ON report_runs (tenant_id, created_by, created_at DESC);
CREATE INDEX report_runs_expiry_idx ON report_runs (expires_at);
-- Байгууллагуудыг ээлжлүүлэхэд: сүүлд хэзээ ажилласан.
CREATE INDEX report_runs_started_idx ON report_runs (tenant_id, started_at DESC) WHERE started_at IS NOT NULL;

ALTER TABLE report_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_runs TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone),
  UPDATE (status, finished_at) ON report_runs TO gps_app;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['gps_reports', 'gps_reports_writer'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE', r);
    END IF;
  END LOOP;
  IF NOT pg_has_role(current_user, 'gps_reports_writer', 'SET') THEN
    EXECUTE format('GRANT gps_reports_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  END IF;
END
$$;
GRANT USAGE ON SCHEMA app TO gps_reports, gps_reports_writer;

CREATE POLICY reports_writer_all ON report_runs TO gps_reports_writer USING (true) WITH CHECK (true);
CREATE POLICY reports_writer_read ON tenants FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON users FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON units FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON role_permissions FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON unit_groups FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON unit_group_members FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON user_unit_groups FOR SELECT TO gps_reports_writer USING (true);
GRANT SELECT, UPDATE, DELETE ON report_runs TO gps_reports_writer;
GRANT SELECT (id, name, status) ON tenants TO gps_reports_writer;
GRANT SELECT (tenant_id, id, role_id, status, unit_access) ON users TO gps_reports_writer;
GRANT SELECT (tenant_id, id, name, plate_number, status, ignition_sensor) ON units TO gps_reports_writer;
GRANT SELECT ON role_permissions, unit_groups, unit_group_members, user_unit_groups TO gps_reports_writer;

-- Дараагийн тайланг авч 2 минут түрээслэнэ (процесс унавал дахин авагдана, 3 удаа хүртэл). Байгууллага бүрд зэрэг 1;
-- хамгийн удаан хүлээсэн байгууллага биш, хамгийн удаан АЖИЛЛААГҮЙ байгууллага эхэлнэ: олон захиалга бусдыг хаахгүй.
-- units: захиалсан хүний одоогийн эрхээр шүүсэн. Эрх, идэвхгүй бол тайлан бүтэлгүйтэж, дараагийнхыг хайна.
CREATE FUNCTION app.claim_report_run()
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

-- Явц ба түрээс сунгах. false: цуцлагдсан эсвэл өөр процесс авсан — ажлаа зогсооно.
CREATE FUNCTION app.report_progress(p_tenant uuid, p_id uuid, p_attempt integer, p_done integer) RETURNS boolean
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  WITH upd AS (
    UPDATE public.report_runs r SET units_done = p_done, lease_until = now() + interval '2 minutes'
     WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt
    RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM upd);
$$;

-- p_error NULL бол амжилттай. p_retry: түр саатал (ClickHouse, S3) — 3 оролдлого хүртэл дараалалд буцна.
CREATE FUNCTION app.finish_report_run(p_tenant uuid, p_id uuid, p_attempt integer, p_result jsonb, p_keys text[],
                                      p_error text, p_retry boolean) RETURNS text
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  WITH upd AS (
    UPDATE public.report_runs r
       SET status = CASE WHEN p_error IS NULL THEN 'done' WHEN p_retry AND r.attempts < 3 THEN 'queued' ELSE 'failed' END,
           result = CASE WHEN p_error IS NULL THEN p_result END, object_keys = coalesce(p_keys, '{}'),
           units_done = CASE WHEN p_error IS NULL THEN cardinality(r.unit_ids) ELSE 0 END,
           error = left(p_error, 100),
           -- Дараалалд буцсан бол энэ хүртэл хүлээнэ: 30, 60 секунд.
           lease_until = CASE WHEN p_error IS NOT NULL AND p_retry AND r.attempts < 3
                              THEN now() + interval '30 seconds' * r.attempts END,
           finished_at = CASE WHEN p_error IS NOT NULL AND p_retry AND r.attempts < 3 THEN NULL ELSE now() END,
           expires_at = now() + interval '30 days'
     WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt
    RETURNING r.status
  ) SELECT coalesce((SELECT status FROM upd), 'stale');
$$;

-- Хугацаа дууссан: эхлээд объектыг, дараа нь мөрийг устгана.
CREATE FUNCTION app.expired_report_runs(p_limit integer) RETURNS TABLE (tenant_id uuid, id uuid, object_keys text[])
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT r.tenant_id, r.id, r.object_keys FROM public.report_runs r
   WHERE r.expires_at <= now() AND r.status IN ('done', 'failed', 'cancelled') ORDER BY r.expires_at LIMIT p_limit;
$$;
CREATE FUNCTION app.delete_report_run(p_tenant uuid, p_id uuid) RETURNS boolean
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  WITH del AS (
    DELETE FROM public.report_runs r WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.expires_at <= now() RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM del);
$$;
CREATE FUNCTION app.report_backlog() RETURNS TABLE (queued bigint, running bigint, oldest_s double precision)
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT count(*) FILTER (WHERE r.status = 'queued'), count(*) FILTER (WHERE r.status = 'running'),
         coalesce(extract(epoch FROM now() - min(r.created_at) FILTER (WHERE r.status = 'queued')), 0)::double precision
    FROM public.report_runs r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
   WHERE r.status IN ('queued', 'running');
$$;

GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.claim_report_run() OWNER TO gps_reports_writer;
ALTER FUNCTION app.report_progress(uuid, uuid, integer, integer) OWNER TO gps_reports_writer;
ALTER FUNCTION app.finish_report_run(uuid, uuid, integer, jsonb, text[], text, boolean) OWNER TO gps_reports_writer;
ALTER FUNCTION app.expired_report_runs(integer) OWNER TO gps_reports_writer;
ALTER FUNCTION app.delete_report_run(uuid, uuid) OWNER TO gps_reports_writer;
ALTER FUNCTION app.report_backlog() OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION
  app.claim_report_run(), app.report_progress(uuid, uuid, integer, integer),
  app.finish_report_run(uuid, uuid, integer, jsonb, text[], text, boolean), app.expired_report_runs(integer),
  app.delete_report_run(uuid, uuid), app.report_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.claim_report_run(), app.report_progress(uuid, uuid, integer, integer),
  app.finish_report_run(uuid, uuid, integer, jsonb, text[], text, boolean), app.expired_report_runs(integer),
  app.delete_report_run(uuid, uuid), app.report_backlog() TO gps_reports;

-- migrate:down
DROP FUNCTION app.report_backlog();
DROP FUNCTION app.delete_report_run(uuid, uuid);
DROP FUNCTION app.expired_report_runs(integer);
DROP FUNCTION app.finish_report_run(uuid, uuid, integer, jsonb, text[], text, boolean);
DROP FUNCTION app.report_progress(uuid, uuid, integer, integer);
DROP FUNCTION app.claim_report_run();
DROP POLICY reports_writer_read ON user_unit_groups;
DROP POLICY reports_writer_read ON unit_group_members;
DROP POLICY reports_writer_read ON unit_groups;
DROP POLICY reports_writer_read ON role_permissions;
DROP POLICY reports_writer_read ON units;
DROP POLICY reports_writer_read ON users;
DROP POLICY reports_writer_read ON tenants;
REVOKE SELECT ON role_permissions, unit_groups, unit_group_members, user_unit_groups FROM gps_reports_writer;
REVOKE SELECT (id, name, status) ON tenants FROM gps_reports_writer;
REVOKE SELECT (tenant_id, id, role_id, status, unit_access) ON users FROM gps_reports_writer;
REVOKE SELECT (tenant_id, id, name, plate_number, status, ignition_sensor) ON units FROM gps_reports_writer;
REVOKE USAGE ON SCHEMA app FROM gps_reports, gps_reports_writer;
DROP TABLE report_runs;
