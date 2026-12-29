-- M02: дүрмийг өнгөрсөн хугацаанд дахин тооцох. API мөр нэмнэ, `reports` процесс зөвхөн доорх функцээр ажиллуулна.
-- Хүн хариу өгсөн, үргэлжилж байгаа анхааруулгыг хөндөхгүй; хасагдсаныг устгахгүй, superseded_at тэмдэглэнэ. Дахин тооцсоны
-- улмаас хэнд ч, webhook-т ч мэдэгдэл явахгүй. Дарааллаар: энэ migration → reports процесс → API → вэб.

-- migrate:up
CREATE TABLE alert_recomputes (
  tenant_id    uuid        NOT NULL REFERENCES tenants (id),
  id           uuid        NOT NULL DEFAULT gen_random_uuid(),
  rule_id      uuid        NOT NULL,
  rule_version integer     NOT NULL,
  from_at      timestamptz NOT NULL,
  to_at        timestamptz NOT NULL,
  created_by   uuid        NOT NULL,
  status       text        NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  units_total  integer     NOT NULL DEFAULT 0,
  units_done   integer     NOT NULL DEFAULT 0,
  -- Анхааруулгыг нь шинэчилсэн сүүлийн машин (id-ийн дарааллаар): дахин оролдоход давхар тоолохгүй, үргэлжлүүлнэ.
  applied_unit uuid,
  added        integer     NOT NULL DEFAULT 0,
  removed      integer     NOT NULL DEFAULT 0,
  changed      integer     NOT NULL DEFAULT 0,
  kept         integer     NOT NULL DEFAULT 0,
  attempts     integer     NOT NULL DEFAULT 0,
  -- running: түрээс; queued: дахин оролдох цаг.
  lease_until  timestamptz,
  error        text        CHECK (length(error) <= 100),
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES alert_rules (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  CHECK (to_at > from_at AND to_at - from_at <= interval '31 days')
);
-- Байгууллагад нэг дор нэг.
CREATE UNIQUE INDEX alert_recomputes_open_key ON alert_recomputes (tenant_id) WHERE status IN ('queued', 'running');
CREATE INDEX alert_recomputes_rule_idx ON alert_recomputes (tenant_id, rule_id, created_at DESC);
CREATE INDEX alert_recomputes_user_idx ON alert_recomputes (tenant_id, created_by);

ALTER TABLE alert_recomputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_recomputes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_recomputes TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT (tenant_id, rule_id, rule_version, from_at, to_at, created_by),
  UPDATE (status, finished_at) ON alert_recomputes TO gps_app;
CREATE POLICY purge_writer_read ON alert_recomputes FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON alert_recomputes FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON alert_recomputes TO gps_purge_writer;

ALTER TABLE alerts ADD COLUMN recompute_id uuid, ADD COLUMN superseded_at timestamptz;
COMMENT ON COLUMN alerts.recompute_id IS 'Дахин тооцоход үүссэн: хэнд ч мэдэгдээгүй';
COMMENT ON COLUMN alerts.superseded_at IS 'Дахин тооцоход хасагдсан: жагсаалт, тоо, тайлан, өгөгдлийн багцад орохгүй';
DROP TRIGGER alerts_deliveries_ins ON alerts;
CREATE TRIGGER alerts_deliveries_ins AFTER INSERT ON alerts
  FOR EACH ROW WHEN (NEW.recompute_id IS NULL) EXECUTE FUNCTION app.tg_alert_deliveries();

CREATE POLICY alert_writer_all ON alert_recomputes TO gps_alert_writer USING (true) WITH CHECK (true);
CREATE POLICY alert_writer_read ON alert_actions FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON unit_sensors FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON geofence_group_members FOR SELECT TO gps_alert_writer USING (true);
GRANT SELECT, UPDATE ON alert_recomputes TO gps_alert_writer;
GRANT SELECT (tenant_id, alert_id) ON alert_actions TO gps_alert_writer;
GRANT SELECT ON unit_sensors, geofence_group_members TO gps_alert_writer;
GRANT SELECT (id, kind) ON geofences TO gps_alert_writer;
GRANT SELECT (ignition_sensor) ON units TO gps_alert_writer;
GRANT SELECT (version, enabled, archived_at) ON alert_rules TO gps_alert_writer;
GRANT SELECT (recompute_id, superseded_at), INSERT (recompute_id),
  UPDATE (fired_at, rule_version, rule_name, severity, latitude, longitude, superseded_at) ON alerts TO gps_alert_writer;
GRANT SELECT (superseded_at) ON alerts TO gps_reports_writer;

-- Дараагийн ажлыг 2 минут түрээслэнэ. Дүрэм өөрчлөгдсөн, унтарсан бол бүтэлгүйтүүлж дараагийнхыг хайна.
-- units: шинэчлэгдээгүй үлдсэн машинууд, id-ийн дарааллаар.
CREATE FUNCTION app.claim_alert_recompute()
  RETURNS TABLE (tenant_id uuid, id uuid, attempt integer, rule_id uuid, rule jsonb, timezone text,
                 from_at timestamptz, to_at timestamptz, zones jsonb, units jsonb)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  g       public.alert_recomputes%ROWTYPE;
  v_rule  jsonb;
  v_zone  jsonb;
  v_zones jsonb;
  v_units jsonb;
  v_total integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('app.claim_alert_recompute', 0));
  UPDATE public.alert_recomputes r SET status = 'failed', error = 'crashed', finished_at = now(), lease_until = NULL
   WHERE r.status = 'running' AND r.lease_until <= now() AND r.attempts >= 3;
  FOR i IN 1..20 LOOP
    SELECT r.* INTO g FROM public.alert_recomputes r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
     WHERE r.status IN ('queued', 'running') AND (r.lease_until IS NULL OR r.lease_until <= now())
     ORDER BY r.created_at, r.id LIMIT 1;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT v.rule INTO v_rule FROM public.alert_rules a
      JOIN public.alert_rule_versions v ON v.tenant_id = a.tenant_id AND v.rule_id = a.id AND v.version = a.version
     WHERE a.tenant_id = g.tenant_id AND a.id = g.rule_id AND a.version = g.rule_version AND a.enabled AND a.archived_at IS NULL;
    IF NOT FOUND THEN
      UPDATE public.alert_recomputes r SET status = 'failed', error = 'rule_changed', finished_at = now(), lease_until = NULL
       WHERE r.tenant_id = g.tenant_id AND r.id = g.id;
      CONTINUE;
    END IF;
    WITH RECURSIVE grp AS (
      SELECT x.id FROM public.unit_groups x
       WHERE x.tenant_id = g.tenant_id AND v_rule -> 'scope' -> 'group_ids' ? x.id::text
      UNION
      SELECT c.id FROM public.unit_groups c JOIN grp ON c.parent_id = grp.id WHERE c.tenant_id = g.tenant_id
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'ignition', u.ignition_sensor <> 'none') ORDER BY u.id)
                      FILTER (WHERE g.applied_unit IS NULL OR u.id > g.applied_unit), '[]'), count(*)::integer
      INTO v_units, v_total
      FROM public.units u
     WHERE u.tenant_id = g.tenant_id AND u.status <> 'deleted'
       AND ((v_rule -> 'scope' ->> 'all')::boolean OR v_rule -> 'scope' -> 'unit_ids' ? u.id::text
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN grp ON grp.id = m.group_id
                        WHERE m.tenant_id = g.tenant_id AND m.unit_id = u.id));
    SELECT c INTO v_zone FROM jsonb_array_elements(v_rule -> 'conditions') c WHERE c ->> 'type' = 'geofence';
    SELECT coalesce(jsonb_agg(z), '[]') INTO v_zones FROM (
      SELECT f.kind, public.ST_AsGeoJSON(f.geometry, 7)::jsonb AS geometry, f.radius_m, f.width_m
        FROM public.geofences f
       WHERE v_zone IS NOT NULL AND f.tenant_id = g.tenant_id AND (v_zone -> 'geofence_ids' ? f.id::text OR EXISTS (
               SELECT 1 FROM public.geofence_group_members m
                WHERE m.tenant_id = g.tenant_id AND m.geofence_id = f.id AND v_zone -> 'geofence_group_ids' ? m.group_id::text))
       LIMIT 1001) z;
    UPDATE public.alert_recomputes r
       SET status = 'running', attempts = r.attempts + 1, units_total = v_total, units_done = 0,
           lease_until = now() + interval '2 minutes'
     WHERE r.tenant_id = g.tenant_id AND r.id = g.id;
    RETURN QUERY SELECT g.tenant_id, g.id, g.attempts + 1, g.rule_id, v_rule, t.timezone, g.from_at, g.to_at, v_zones, v_units
                   FROM public.tenants t WHERE t.id = g.tenant_id;
    RETURN;
  END LOOP;
END $$;

CREATE FUNCTION app.alert_recompute_sensors(p_tenant uuid, p_id uuid, p_attempt integer, p_unit uuid, p_names text[])
  RETURNS TABLE (name text, kind text, unit text, sources jsonb, only_ignition_on boolean, calibrations jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.name, s.kind, s.unit, s.sources, s.only_ignition_on, s.calibrations
    FROM public.alert_recomputes r JOIN public.unit_sensors s ON s.tenant_id = r.tenant_id AND s.unit_id = p_unit
   WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt AND lower(s.name) = ANY (p_names);
$$;

-- Явц ба түрээс сунгах. false: цуцлагдсан эсвэл өөр процесс авсан.
CREATE FUNCTION app.alert_recompute_progress(p_tenant uuid, p_id uuid, p_attempt integer, p_done integer) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.alert_recomputes r SET units_done = least(p_done, r.units_total), lease_until = now() + interval '2 minutes'
     WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt
    RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM upd);
$$;

-- Нэг машины үр дүнг нэг transaction-д тулгана. p_episodes: [{id, start, fired, end, lat, lon, max, sensors}]; end NULL —
-- цонхны төгсгөлд үргэлжилж байсан: оруулахгүй ч давхацсан хуучныг нь хасахгүй. Нэг эхлэлтэй бол нэг үйл явдал.
-- Буцаах: ok | stale (цуцлагдсан, өөр процесс авсан) | rule_changed.
CREATE FUNCTION app.apply_alert_recompute(p_tenant uuid, p_id uuid, p_attempt integer, p_unit uuid, p_episodes jsonb) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  g         public.alert_recomputes%ROWTYPE;
  v_rule    jsonb;
  v_added   integer;
  v_removed integer;
  v_changed integer;
  v_kept    integer;
BEGIN
  SELECT r.* INTO g FROM public.alert_recomputes r
   WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'stale';
  ELSIF g.applied_unit >= p_unit THEN
    RETURN 'ok';
  END IF;
  SELECT v.rule INTO v_rule FROM public.alert_rules a
    JOIN public.alert_rule_versions v ON v.tenant_id = a.tenant_id AND v.rule_id = a.id AND v.version = a.version
   WHERE a.tenant_id = p_tenant AND a.id = g.rule_id AND a.version = g.rule_version AND a.enabled AND a.archived_at IS NULL;
  IF NOT FOUND THEN
    RETURN 'rule_changed';
  END IF;
  -- Яг энэ үед «Хүлээн авах» дарсан бол дуустал нь хүлээж, хариу өгсөнд тооцно.
  PERFORM 1 FROM public.alerts a
    WHERE a.tenant_id = p_tenant AND a.unit_id = p_unit AND a.rule_id = g.rule_id
      AND a.started_at >= g.from_at AND a.started_at < g.to_at FOR UPDATE;

  WITH ep AS (
    SELECT DISTINCT ON (e.start) e.* FROM jsonb_to_recordset(p_episodes) AS e (
      id uuid, start timestamptz, fired timestamptz, "end" timestamptz, lat double precision, lon double precision,
      max real, sensors jsonb)
     WHERE e.start >= g.from_at AND e.start < g.to_at ORDER BY e.start
  ), old AS (
    SELECT a.id, a.started_at, a.fired_at, a.ended_at, a.superseded_at,
           a.superseded_at IS NULL AND (a.started_at < g.from_at OR a.ended_at IS NULL OR a.acknowledged_at IS NOT NULL
             OR a.assignee_id IS NOT NULL
             OR EXISTS (SELECT 1 FROM public.alert_actions x WHERE x.tenant_id = a.tenant_id AND x.alert_id = a.id)) AS held
      FROM public.alerts a
     WHERE a.tenant_id = p_tenant AND a.unit_id = p_unit AND a.rule_id = g.rule_id
       AND a.started_at >= g.from_at - interval '31 days' AND a.started_at < g.to_at
  ), fresh AS (
    SELECT e.*, app.render_alert_message(v_rule ->> 'message', p_tenant, p_unit, v_rule ->> 'name', e.start, e.fired,
                                         e.lat, e.lon, e.max, e.sensors) AS message
      FROM ep e
     WHERE e."end" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM old h WHERE h.held AND (h.started_at = e.start
         OR (h.started_at < e."end" AND coalesce(h.ended_at, 'infinity') > e.start)))
  ), same AS (
    SELECT DISTINCT ON (o.started_at) o.*, f.id AS new_id FROM old o JOIN fresh f ON f.start = o.started_at
     ORDER BY o.started_at, o.superseded_at NULLS FIRST, o.id
  ), upd AS (
    UPDATE public.alerts a
       SET fired_at = f.fired, ended_at = f."end", max_speed_kmh = f.max, sensors = f.sensors, message = f.message,
           latitude = f.lat, longitude = f.lon, rule_version = g.rule_version, rule_name = v_rule ->> 'name',
           severity = v_rule ->> 'severity', superseded_at = NULL
      FROM same s JOIN fresh f ON f.id = s.new_id
     WHERE a.tenant_id = p_tenant AND a.id = s.id AND a.started_at = s.started_at
       AND (s.superseded_at IS NOT NULL OR s.fired_at IS DISTINCT FROM f.fired OR s.ended_at IS DISTINCT FROM f."end")
    RETURNING s.superseded_at IS NOT NULL AS revived
  ), ins AS (
    INSERT INTO public.alerts (tenant_id, id, started_at, fired_at, ended_at, rule_id, rule_version, rule_name, severity, unit_id,
                               latitude, longitude, max_speed_kmh, late, sensors, message, recompute_id)
    SELECT p_tenant, f.id, f.start, f.fired, f."end", g.rule_id, g.rule_version, v_rule ->> 'name', v_rule ->> 'severity', p_unit,
           f.lat, f.lon, f.max, true, f.sensors, f.message, p_id
      FROM fresh f WHERE NOT EXISTS (SELECT 1 FROM same s WHERE s.new_id = f.id)
    ON CONFLICT DO NOTHING RETURNING 1
  ), del AS (
    UPDATE public.alerts a SET superseded_at = now() FROM old o
     WHERE a.tenant_id = p_tenant AND a.id = o.id AND a.started_at = o.started_at
       AND NOT o.held AND o.superseded_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM fresh f WHERE f.start = o.started_at)
       AND NOT EXISTS (SELECT 1 FROM ep e WHERE e."end" IS NULL AND o.ended_at >= e.start)
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM ins) + (SELECT count(*) FROM upd WHERE revived), (SELECT count(*) FROM del),
         (SELECT count(*) FROM upd WHERE NOT revived),
         (SELECT count(*) FROM old WHERE superseded_at IS NULL AND started_at >= g.from_at)
    INTO v_added, v_removed, v_changed, v_kept;
  UPDATE public.alert_recomputes r
     SET applied_unit = p_unit, added = r.added + v_added, removed = r.removed + v_removed, changed = r.changed + v_changed,
         kept = r.kept + v_kept - v_removed - v_changed, lease_until = now() + interval '2 minutes'
   WHERE r.tenant_id = p_tenant AND r.id = p_id;
  RETURN 'ok';
END $$;

-- p_error NULL бол амжилттай. p_retry: түр саатал — 3 оролдлого хүртэл дараалалд буцна.
CREATE FUNCTION app.finish_alert_recompute(p_tenant uuid, p_id uuid, p_attempt integer, p_error text, p_retry boolean) RETURNS text
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.alert_recomputes r
       SET status = CASE WHEN p_error IS NULL THEN 'done' WHEN p_retry AND r.attempts < 3 THEN 'queued' ELSE 'failed' END,
           units_done = CASE WHEN p_error IS NULL THEN r.units_total ELSE r.units_done END,
           error = left(p_error, 100),
           lease_until = CASE WHEN p_error IS NOT NULL AND p_retry AND r.attempts < 3
                              THEN now() + interval '30 seconds' * r.attempts END,
           finished_at = CASE WHEN p_error IS NOT NULL AND p_retry AND r.attempts < 3 THEN NULL ELSE now() END
     WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt
    RETURNING r.status
  ) SELECT coalesce((SELECT status FROM upd), 'stale');
$$;
CREATE FUNCTION app.alert_recompute_backlog() RETURNS TABLE (pending integer, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*)::integer, coalesce(extract(epoch FROM now() - min(r.created_at)), 0)::double precision
    FROM public.alert_recomputes r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
   WHERE r.status IN ('queued', 'running');
$$;

GRANT CREATE ON SCHEMA app TO gps_alert_writer;
DO $do$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app.claim_alert_recompute()', 'app.alert_recompute_sensors(uuid, uuid, integer, uuid, text[])',
    'app.alert_recompute_progress(uuid, uuid, integer, integer)', 'app.apply_alert_recompute(uuid, uuid, integer, uuid, jsonb)',
    'app.finish_alert_recompute(uuid, uuid, integer, text, boolean)', 'app.alert_recompute_backlog()'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO gps_reports', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_alert_writer', f);
  END LOOP;
END $do$;
REVOKE CREATE ON SCHEMA app FROM gps_alert_writer;

-- Байгаа функцүүдийн нэг мөрийг өөрчилнө: тайлан, өгөгдлийн багцад хасагдсан анхааруулга орохгүй; байгууллага устгахад шинэ хүснэгт.
DO $do$
DECLARE
  x     record;
  v_def text;
BEGIN
  FOR x IN SELECT * FROM (VALUES
    ('app.report_alerts(uuid, uuid, integer, uuid, timestamptz, timestamptz, integer)', 'gps_reports_writer',
     'a.unit_id = p_unit', 'a.unit_id = p_unit AND a.superseded_at IS NULL'),
    ('app.data_export_rows(uuid, uuid, integer, text, uuid, integer)', 'gps_export_writer',
     'FROM public.alerts a LEFT', 'FROM (SELECT * FROM public.alerts WHERE superseded_at IS NULL) a LEFT'),
    ('app.tenant_purge_tables()', 'gps_purge_writer', $q$'alert_actions', $q$, $q$'alert_recomputes', 'alert_actions', $q$)
  ) v (fn, owner, old, new) LOOP
    v_def := pg_get_functiondef(x.fn::regprocedure);
    IF length(v_def) - length(replace(v_def, x.old, '')) <> length(x.old) THEN
      RAISE EXCEPTION '%: солих мөр яг нэг удаа олдсонгүй', x.fn;
    END IF;
    EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET TRUE', x.owner, current_user);
    EXECUTE replace(v_def, x.old, x.new);
    EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', x.owner, current_user);
  END LOOP;
END $do$;

-- migrate:down
DO $do$
DECLARE
  x record;
BEGIN
  FOR x IN SELECT * FROM (VALUES
    ('app.report_alerts(uuid, uuid, integer, uuid, timestamptz, timestamptz, integer)', 'gps_reports_writer',
     'a.unit_id = p_unit AND a.superseded_at IS NULL', 'a.unit_id = p_unit'),
    ('app.data_export_rows(uuid, uuid, integer, text, uuid, integer)', 'gps_export_writer',
     'FROM (SELECT * FROM public.alerts WHERE superseded_at IS NULL) a LEFT', 'FROM public.alerts a LEFT'),
    ('app.tenant_purge_tables()', 'gps_purge_writer', $q$'alert_recomputes', $q$, '')
  ) v (fn, owner, old, new) LOOP
    EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET TRUE', x.owner, current_user);
    EXECUTE replace(pg_get_functiondef(x.fn::regprocedure), x.old, x.new);
    EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', x.owner, current_user);
  END LOOP;
END $do$;
DROP FUNCTION app.alert_recompute_backlog();
DROP FUNCTION app.finish_alert_recompute(uuid, uuid, integer, text, boolean);
DROP FUNCTION app.apply_alert_recompute(uuid, uuid, integer, uuid, jsonb);
DROP FUNCTION app.alert_recompute_progress(uuid, uuid, integer, integer);
DROP FUNCTION app.alert_recompute_sensors(uuid, uuid, integer, uuid, text[]);
DROP FUNCTION app.claim_alert_recompute();
-- Хасагдсан анхааруулга буцаж харагдана, дахин тооцсон нь үлдэнэ.
REVOKE UPDATE (fired_at, rule_version, rule_name, severity, latitude, longitude) ON alerts FROM gps_alert_writer;
REVOKE SELECT (version, enabled, archived_at) ON alert_rules FROM gps_alert_writer;
REVOKE SELECT (ignition_sensor) ON units FROM gps_alert_writer;
REVOKE SELECT (id, kind) ON geofences FROM gps_alert_writer;
REVOKE SELECT ON unit_sensors, geofence_group_members FROM gps_alert_writer;
REVOKE SELECT (tenant_id, alert_id) ON alert_actions FROM gps_alert_writer;
DROP POLICY alert_writer_read ON geofence_group_members;
DROP POLICY alert_writer_read ON unit_sensors;
DROP POLICY alert_writer_read ON alert_actions;
DROP TRIGGER alerts_deliveries_ins ON alerts;
CREATE TRIGGER alerts_deliveries_ins AFTER INSERT ON alerts
  FOR EACH ROW EXECUTE FUNCTION app.tg_alert_deliveries();
ALTER TABLE alerts DROP COLUMN superseded_at, DROP COLUMN recompute_id;
DROP TABLE alert_recomputes;
