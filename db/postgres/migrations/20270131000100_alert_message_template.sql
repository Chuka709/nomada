-- M02: дүрэм бүрийн өөрийн мэдэгдлийн текст: «{unit} машин {place} орчимд {speed} км/ц явж байна».
-- Анхааруулга үүсэх мөчид нэг удаа бөглөж alerts.message-д хадгална: цонх, и-мэйл, Telegram, webhook, төв ижил текст авна.
-- Дарааллаар: энэ migration → stream → API, notify, вэб.

-- migrate:up
-- NULL — ердийн текст. Хувьсагчийн нэрийг API шалгана (schemas/alert-rules/message-variables.json).
ALTER TABLE alert_rules ADD COLUMN message text CHECK (length(message) BETWEEN 1 AND 300 AND message !~ '[[:cntrl:]]');
ALTER TABLE alerts ADD COLUMN message text CHECK (length(message) BETWEEN 1 AND 1000);
GRANT UPDATE (message) ON alerts TO gps_alert_writer;

CREATE POLICY alert_writer_read ON alert_rules FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON geofences FOR SELECT TO gps_alert_writer USING (true);
GRANT SELECT (tenant_id, id, message) ON alert_rules TO gps_alert_writer;
GRANT SELECT (tenant_id, name, geometry, radius_m, width_m) ON geofences TO gps_alert_writer;

-- Байгууллагын геозоноор нэрлэсэн газар. Гадаад сувагт яг координат гаргахгүй (ADR-0019 §7).
-- Хамгийн ойрын 50 геозоноос сонгоно; давхацсан бол хамгийн жижиг нь.
CREATE FUNCTION app.geofence_place(p_tenant uuid, p_lat double precision, p_lon double precision) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_point public.geometry;
  v_name  text;
  v_away  double precision;
BEGIN
  IF p_lat IS NULL OR p_lon IS NULL THEN
    RETURN 'байршил тодорхойгүй';
  END IF;
  v_point := public.ST_SetSRID(public.ST_MakePoint(p_lon, p_lat), 4326);
  SELECT x.name, x.away INTO v_name, v_away
    FROM (SELECT g.name, coalesce(g.radius_m, g.width_m / 2, sqrt(public.ST_Area(g.geometry::public.geography))) AS size,
                 greatest(0, public.ST_Distance(g.geometry::public.geography, v_point::public.geography)
                             - coalesce(g.radius_m, g.width_m / 2, 0)) AS away
            FROM (SELECT f.name, f.geometry, f.radius_m, f.width_m FROM public.geofences f
                   WHERE f.tenant_id = p_tenant ORDER BY f.geometry OPERATOR(public.<->) v_point LIMIT 50) g) x
   ORDER BY x.away, x.size, x.name LIMIT 1;
  RETURN CASE
    WHEN v_name IS NULL OR v_away > 50000 THEN 'тэмдэглээгүй газар'
    WHEN v_away = 0 THEN v_name
    WHEN v_away < 950 THEN format('%s (%s м зайд)', v_name, greatest(100, round(v_away / 100) * 100))
    ELSE format('%s (%s км зайд)', v_name, trim_scale(round(v_away::numeric / 1000, 1)))
  END;
END $$;

-- «Тэжээл: 21.4 В». Хязгаартайгаа ижил болтол тоймлохгүй (api/src/notify/messages.ts-ийн reading()-тэй ижил).
CREATE FUNCTION app.alert_sensor_text(p_sensor jsonb) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_value  numeric := (p_sensor ->> 'value')::numeric;
  v_limit  numeric := (p_sensor ->> 'limit')::numeric;
  v_digits integer := 2;
BEGIN
  IF p_sensor ->> 'kind' = 'digital' THEN
    RETURN format('%s: %s', p_sensor ->> 'name', CASE WHEN v_value = 0 THEN 'үгүй' ELSE 'тийм' END);
  END IF;
  WHILE v_digits < 6 AND round(v_value, v_digits) = round(v_limit, v_digits) LOOP
    v_digits := v_digits + 1;
  END LOOP;
  RETURN format('%s: %s', p_sensor ->> 'name',
    concat_ws(' ', replace(trim_scale(round(v_value, v_digits))::text, '-', '−'), nullif(p_sensor ->> 'unit', '')));
END $$;

-- Нэг дамжилт: утга дотор «{rule}» гэж бичсэн байсан ч дахин орлуулахгүй. Танихгүй хувьсагч бичсэнээрээ үлдэнэ.
CREATE FUNCTION app.render_alert_message(
  p_template text, p_tenant uuid, p_unit uuid, p_rule_name text, p_started timestamptz, p_fired timestamptz,
  p_lat double precision, p_lon double precision, p_max_speed real, p_sensors jsonb) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_seconds integer := greatest(0, round(extract(epoch FROM p_fired - p_started)));
  v_values  jsonb;
  v_text    text;
BEGIN
  SELECT jsonb_build_object(
           'unit', u.name,
           'plate', coalesce(u.plate_number, u.name),
           'rule', p_rule_name,
           'time', to_char(p_fired AT TIME ZONE t.timezone, 'HH24:MI'),
           'speed', round(p_max_speed)::integer,
           'duration', CASE WHEN v_seconds < 60 THEN format('%s сек', v_seconds)
                            ELSE concat_ws(' ', format('%s цаг', nullif(v_seconds / 3600, 0)), format('%s мин', nullif(v_seconds % 3600 / 60, 0))) END,
           'sensor', (SELECT string_agg(app.alert_sensor_text(s.v), ', ' ORDER BY s.n)
                        FROM jsonb_array_elements(p_sensors) WITH ORDINALITY s (v, n)),
           'place', CASE WHEN position('{place}' IN p_template) > 0 THEN app.geofence_place(p_tenant, p_lat, p_lon) END)
    INTO v_values
    FROM public.units u JOIN public.tenants t ON t.id = u.tenant_id
   WHERE u.tenant_id = p_tenant AND u.id = p_unit;
  SELECT string_agg(CASE WHEN v_values ? btrim(m.part[1], '{}') AND m.part[1] LIKE '{%}'
                         THEN coalesce(v_values ->> btrim(m.part[1], '{}'), '—') ELSE m.part[1] END, '' ORDER BY m.n)
    INTO v_text
    FROM regexp_matches(p_template, '\{[a-z]+\}|[^{]+|\{', 'g') WITH ORDINALITY m (part, n);
  RETURN nullif(btrim(left(regexp_replace(v_text, '[[:cntrl:]]+', ' ', 'g'), 1000)), '');
END $$;

-- Цонхонд: sink нь alerts-ийг шууд уншдаггүй.
CREATE FUNCTION app.alert_message(p_tenant uuid, p_id uuid, p_started timestamptz) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$ SELECT a.message FROM public.alerts a WHERE a.tenant_id = p_tenant AND a.id = p_id AND a.started_at = p_started $$;

REVOKE EXECUTE ON FUNCTION app.geofence_place(uuid, double precision, double precision), app.alert_sensor_text(jsonb),
  app.render_alert_message(text, uuid, uuid, text, timestamptz, timestamptz, double precision, double precision, real, jsonb),
  app.alert_message(uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.geofence_place(uuid, double precision, double precision), app.alert_sensor_text(jsonb),
  app.render_alert_message(text, uuid, uuid, text, timestamptz, timestamptz, double precision, double precision, real, jsonb)
  TO gps_alert_writer;
GRANT EXECUTE ON FUNCTION app.alert_message(uuid, uuid, timestamptz) TO gps_alert_sink;
GRANT CREATE ON SCHEMA app TO gps_alert_writer;
ALTER FUNCTION app.alert_message(uuid, uuid, timestamptz) OWNER TO gps_alert_writer;
REVOKE CREATE ON SCHEMA app FROM gps_alert_writer;

DO $do$ BEGIN
  EXECUTE format('GRANT gps_alert_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
END $do$;
CREATE OR REPLACE FUNCTION app.apply_alert_event(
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
  IF v_result = 'created' THEN
    -- Текст бөглөхөд гарсан алдаа анхааруулгыг хэзээ ч алдуулахгүй: ердийн текстээр явна.
    BEGIN
      UPDATE public.alerts a
         SET message = app.render_alert_message(r.message, p_tenant, p_unit, p_rule_name, p_started, p_fired, p_lat, p_lon,
                                                p_max_speed, p_sensors)
        FROM public.alert_rules r
       WHERE r.tenant_id = p_tenant AND r.id = p_rule AND r.message IS NOT NULL
         AND a.tenant_id = p_tenant AND a.id = p_id AND a.started_at = p_started;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'apply_alert_event: мэдэгдлийн текст бөглөгдсөнгүй (% %)', SQLSTATE, SQLERRM;
    END;
  END IF;
  -- Эхэлсэн мессеж дууссаныхаа дараа давтагдвал ('stale') эцсийн утгыг хуучнаар солихгүй.
  IF p_sensors IS NULL OR (p_ended IS NULL AND v_result <> 'created') THEN
    RETURN v_result;
  END IF;
  UPDATE public.alerts SET sensors = p_sensors
   WHERE tenant_id = p_tenant AND id = p_id AND started_at = p_started AND sensors IS DISTINCT FROM p_sensors;
  RETURN CASE WHEN FOUND AND v_result = 'stale' THEN 'ended' ELSE v_result END;
END $$;
DO $do$ BEGIN
  EXECUTE format('GRANT gps_alert_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;

-- Мэдэгдлийн агуулгад нэмнэ. Функцийн бусад хэсэг хэвээр.
DO $do$
DECLARE
  v_def text := pg_get_functiondef('app.claim_notifications(text, integer)'::regprocedure);
  v_old CONSTANT text := $q$'sensors', a.sensors, 'late', a.late,$q$;
  v_new CONSTANT text := $q$'sensors', a.sensors, 'message', a.message, 'late', a.late,$q$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'claim_notifications: солих мөр яг нэг удаа олдсонгүй';
  END IF;
  EXECUTE format('GRANT gps_notify_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(v_def, v_old, v_new);
  EXECUTE format('GRANT gps_notify_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;

-- Үйлдлийн бүртгэлд текстийн өөрчлөлтийг нэмнэ.
DROP TRIGGER alert_rules_audit_ins ON alert_rules;
DROP TRIGGER alert_rules_audit_upd ON alert_rules;
DROP TRIGGER alert_rules_audit_del ON alert_rules;
CREATE TRIGGER alert_rules_audit_ins AFTER INSERT ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units,message', '');
CREATE TRIGGER alert_rules_audit_upd AFTER UPDATE OF name, severity, enabled, match, conditions, schedule, min_duration_s, cooldown_s, all_units, message, archived_at ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units,message', '');
CREATE TRIGGER alert_rules_audit_del AFTER DELETE ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units,message', '');

-- migrate:down
DROP TRIGGER alert_rules_audit_ins ON alert_rules;
DROP TRIGGER alert_rules_audit_upd ON alert_rules;
DROP TRIGGER alert_rules_audit_del ON alert_rules;
CREATE TRIGGER alert_rules_audit_ins AFTER INSERT ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units', '');
CREATE TRIGGER alert_rules_audit_upd AFTER UPDATE OF name, severity, enabled, match, conditions, schedule, min_duration_s, cooldown_s, all_units, archived_at ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units', '');
CREATE TRIGGER alert_rules_audit_del AFTER DELETE ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units', '');
DO $do$
DECLARE
  v_def text := pg_get_functiondef('app.claim_notifications(text, integer)'::regprocedure);
  v_old CONSTANT text := $q$'sensors', a.sensors, 'message', a.message, 'late', a.late,$q$;
  v_new CONSTANT text := $q$'sensors', a.sensors, 'late', a.late,$q$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'claim_notifications: солих мөр яг нэг удаа олдсонгүй';
  END IF;
  EXECUTE format('GRANT gps_notify_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(v_def, v_old, v_new);
  EXECUTE format('GRANT gps_notify_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;
DO $do$ BEGIN
  EXECUTE format('GRANT gps_alert_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
END $do$;
CREATE OR REPLACE FUNCTION app.apply_alert_event(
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
DO $do$ BEGIN
  EXECUTE format('GRANT gps_alert_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;
SET LOCAL ROLE gps_alert_writer;
DROP FUNCTION app.alert_message(uuid, uuid, timestamptz);
RESET ROLE;
DROP FUNCTION app.render_alert_message(text, uuid, uuid, text, timestamptz, timestamptz, double precision, double precision, real, jsonb);
DROP FUNCTION app.alert_sensor_text(jsonb);
DROP FUNCTION app.geofence_place(uuid, double precision, double precision);
REVOKE SELECT (tenant_id, name, geometry, radius_m, width_m) ON geofences FROM gps_alert_writer;
REVOKE SELECT (tenant_id, id, message) ON alert_rules FROM gps_alert_writer;
DROP POLICY alert_writer_read ON geofences;
DROP POLICY alert_writer_read ON alert_rules;
ALTER TABLE alerts DROP COLUMN message;
ALTER TABLE alert_rules DROP COLUMN message;
