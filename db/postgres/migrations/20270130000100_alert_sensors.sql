-- ADR-0025, M02: анхааруулга гарахад мэдрэгч ямар утгатай байсныг хадгалж, мэдэгдэлд харуулна.
-- Дарааллаар: энэ migration → stream → API, notify, вэб, дараа нь байгууллага бүрд app.resync_unit_sensors() (нэгж, төрөл).

-- migrate:up
-- [{name, kind, unit, op, limit, value}]: тухайн мөчийн нэр, нэгж, хязгаар; value нь анхааруулгын турш хязгаараас хамгийн их
-- хазайсан утга. NULL бол мэдрэгчийн нөхцөлгүй.
ALTER TABLE alerts ADD COLUMN sensors jsonb CHECK (jsonb_typeof(sensors) = 'array');
GRANT UPDATE (sensors) ON alerts TO gps_alert_writer;

-- 14 аргументтай хуучин хэлбэр хэвээр: stream шинэчлэгдэх хүртэл ажиллана.
CREATE FUNCTION app.apply_alert_event(
  p_tenant uuid, p_id uuid, p_rule uuid, p_version integer, p_rule_name text, p_severity text, p_unit uuid,
  p_started timestamptz, p_fired timestamptz, p_ended timestamptz, p_lat double precision, p_lon double precision,
  p_max_speed real, p_late boolean, p_sensors jsonb) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_result text := app.apply_alert_event(p_tenant, p_id, p_rule, p_version, p_rule_name, p_severity, p_unit, p_started,
                                         p_fired, p_ended, p_lat, p_lon, p_max_speed, p_late);
BEGIN
  -- Эхэлсэн мессеж дууссаныхаа дараа давтагдвал ('stale') эцсийн утгыг хуучнаар солихгүй.
  IF p_sensors IS NULL OR (p_ended IS NULL AND v_result <> 'created') THEN
    RETURN v_result;
  END IF;
  UPDATE public.alerts SET sensors = p_sensors
   WHERE tenant_id = p_tenant AND id = p_id AND started_at = p_started AND sensors IS DISTINCT FROM p_sensors;
  RETURN CASE WHEN FOUND AND v_result = 'stale' THEN 'ended' ELSE v_result END;
END $$;

GRANT CREATE ON SCHEMA app TO gps_alert_writer;
ALTER FUNCTION app.apply_alert_event(uuid, uuid, uuid, integer, text, text, uuid, timestamptz, timestamptz, timestamptz,
  double precision, double precision, real, boolean, jsonb) OWNER TO gps_alert_writer;
REVOKE CREATE ON SCHEMA app FROM gps_alert_writer;
SET LOCAL ROLE gps_alert_writer;
REVOKE EXECUTE ON FUNCTION app.apply_alert_event(uuid, uuid, uuid, integer, text, text, uuid, timestamptz, timestamptz, timestamptz,
  double precision, double precision, real, boolean, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_alert_event(uuid, uuid, uuid, integer, text, text, uuid, timestamptz, timestamptz, timestamptz,
  double precision, double precision, real, boolean, jsonb) TO gps_alert_sink;
RESET ROLE;

-- Мэдэгдлийн агуулгад нэмнэ. Функцийн бусад хэсэг хэвээр тул зөвхөн энэ мөрийг солино.
DO $do$
DECLARE
  v_def text := pg_get_functiondef('app.claim_notifications(text, integer)'::regprocedure);
  v_old CONSTANT text := $q$'max_speed_kmh', a.max_speed_kmh, 'late', a.late,$q$;
  v_new CONSTANT text := $q$'max_speed_kmh', a.max_speed_kmh, 'sensors', a.sensors, 'late', a.late,$q$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'claim_notifications: солих мөр яг нэг удаа олдсонгүй';
  END IF;
  EXECUTE format('GRANT gps_notify_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(v_def, v_old, v_new);
  EXECUTE format('GRANT gps_notify_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;

-- unit.sensors: нэгж, төрлийг ч дамжуулна.
CREATE OR REPLACE FUNCTION app.emit_unit_sensors(p_tenant uuid, p_ids uuid[]) RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  WITH ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'unit.sensors', x.id::text,
           CASE WHEN u.id IS NULL THEN NULL ELSE
                app.pb_string(1, p_tenant::text)
             || app.pb_string(2, s.unit_id::text)
             || app.pb_string(3, s.id::text)
             || app.pb_text(4, s.name)
             || app.pb_text(5, jsonb_build_object('sources', s.sources, 'only_ignition_on', s.only_ignition_on,
                                                  'calibrations', s.calibrations)::text)
             || app.pb_text(6, s.unit)
             || app.pb_text(7, s.kind)
           END
      FROM (SELECT DISTINCT unnest(p_ids) AS id) x
      LEFT JOIN public.unit_sensors s ON s.tenant_id = p_tenant AND s.id = x.id
      LEFT JOIN public.units u ON u.tenant_id = p_tenant AND u.id = s.unit_id AND u.status <> 'deleted'
     ORDER BY x.id
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;

-- migrate:down
CREATE OR REPLACE FUNCTION app.emit_unit_sensors(p_tenant uuid, p_ids uuid[]) RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  WITH ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'unit.sensors', x.id::text,
           CASE WHEN u.id IS NULL THEN NULL ELSE
                app.pb_string(1, p_tenant::text)
             || app.pb_string(2, s.unit_id::text)
             || app.pb_string(3, s.id::text)
             || app.pb_text(4, s.name)
             || app.pb_text(5, jsonb_build_object('sources', s.sources, 'only_ignition_on', s.only_ignition_on,
                                                  'calibrations', s.calibrations)::text)
           END
      FROM (SELECT DISTINCT unnest(p_ids) AS id) x
      LEFT JOIN public.unit_sensors s ON s.tenant_id = p_tenant AND s.id = x.id
      LEFT JOIN public.units u ON u.tenant_id = p_tenant AND u.id = s.unit_id AND u.status <> 'deleted'
     ORDER BY x.id
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;
DO $do$
DECLARE
  v_def text := pg_get_functiondef('app.claim_notifications(text, integer)'::regprocedure);
  v_old CONSTANT text := $q$'max_speed_kmh', a.max_speed_kmh, 'sensors', a.sensors, 'late', a.late,$q$;
  v_new CONSTANT text := $q$'max_speed_kmh', a.max_speed_kmh, 'late', a.late,$q$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'claim_notifications: солих мөр яг нэг удаа олдсонгүй';
  END IF;
  EXECUTE format('GRANT gps_notify_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(v_def, v_old, v_new);
  EXECUTE format('GRANT gps_notify_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;

SET LOCAL ROLE gps_alert_writer;
DROP FUNCTION app.apply_alert_event(uuid, uuid, uuid, integer, text, text, uuid, timestamptz, timestamptz, timestamptz,
  double precision, double precision, real, boolean, jsonb);
RESET ROLE;
ALTER TABLE alerts DROP COLUMN sensors;
