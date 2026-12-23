-- Тайлангийн тохиргоо, геозон ба анхааруулгын эх өгөгдөл (M03, ADR-0020, 2-р PR).
-- `reports` процесс зөвхөн өөрийн ажиллуулж буй тайлангийн байгууллага, машины өгөгдлийг эдгээр функцээр авна.

-- migrate:up
-- {speed_limit_kmh, geofence_ids}: зөвхөн сонгосон хүснэгтэд хамаатай нь.
ALTER TABLE report_runs ADD COLUMN options jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(options) = 'object');
GRANT INSERT (options) ON report_runs TO gps_app;

CREATE POLICY reports_writer_read ON geofences FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON alerts FOR SELECT TO gps_reports_writer USING (true);
GRANT SELECT (tenant_id, id, name, kind, geometry, radius_m, width_m) ON geofences TO gps_reports_writer;
GRANT SELECT (tenant_id, id, unit_id, started_at, ended_at, rule_name, severity, max_speed_kmh, latitude, longitude,
              acknowledged_at, acknowledged_by) ON alerts TO gps_reports_writer;
GRANT SELECT (display_name) ON users TO gps_reports_writer;

CREATE FUNCTION app.report_options(p_tenant uuid, p_id uuid, p_attempt integer) RETURNS jsonb
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT r.options FROM public.report_runs r
   WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt;
$$;

-- Захиалгад сонгосон геозонууд; сонгоогүй бол байгууллагын бүгд.
CREATE FUNCTION app.report_geofences(p_tenant uuid, p_id uuid, p_attempt integer)
  RETURNS TABLE (name text, kind text, geometry json, radius_m double precision, width_m double precision)
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT f.name, f.kind, public.ST_AsGeoJSON(f.geometry, 7)::json, f.radius_m, f.width_m
    FROM public.report_runs r JOIN public.geofences f ON f.tenant_id = r.tenant_id
   WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt
     AND (coalesce(jsonb_array_length(r.options -> 'geofence_ids'), 0) = 0 OR r.options -> 'geofence_ids' ? f.id::text)
   ORDER BY f.name, f.id;
$$;

CREATE FUNCTION app.report_alerts(p_tenant uuid, p_id uuid, p_attempt integer, p_unit uuid, p_from timestamptz,
                                  p_to timestamptz, p_limit integer)
  RETURNS TABLE (rule_name text, severity text, started_at timestamptz, ended_at timestamptz, max_speed_kmh real,
                 latitude double precision, longitude double precision, acknowledged_at timestamptz, acknowledged_by text)
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT a.rule_name, a.severity, a.started_at, a.ended_at, a.max_speed_kmh, a.latitude, a.longitude, a.acknowledged_at,
         u.display_name
    FROM public.report_runs r
    JOIN public.alerts a ON a.tenant_id = r.tenant_id AND a.unit_id = p_unit
    LEFT JOIN public.users u ON u.tenant_id = a.tenant_id AND u.id = a.acknowledged_by
   WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt
     AND p_unit = ANY (r.unit_ids) AND a.started_at >= p_from AND a.started_at < p_to
   ORDER BY a.started_at, a.id LIMIT p_limit;
$$;

GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.report_options(uuid, uuid, integer) OWNER TO gps_reports_writer;
ALTER FUNCTION app.report_geofences(uuid, uuid, integer) OWNER TO gps_reports_writer;
ALTER FUNCTION app.report_alerts(uuid, uuid, integer, uuid, timestamptz, timestamptz, integer) OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION app.report_options(uuid, uuid, integer), app.report_geofences(uuid, uuid, integer),
  app.report_alerts(uuid, uuid, integer, uuid, timestamptz, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_options(uuid, uuid, integer), app.report_geofences(uuid, uuid, integer),
  app.report_alerts(uuid, uuid, integer, uuid, timestamptz, timestamptz, integer) TO gps_reports;

-- migrate:down
DROP FUNCTION app.report_alerts(uuid, uuid, integer, uuid, timestamptz, timestamptz, integer);
DROP FUNCTION app.report_geofences(uuid, uuid, integer);
DROP FUNCTION app.report_options(uuid, uuid, integer);
REVOKE SELECT (display_name) ON users FROM gps_reports_writer;
REVOKE SELECT (tenant_id, id, unit_id, started_at, ended_at, rule_name, severity, max_speed_kmh, latitude, longitude,
               acknowledged_at, acknowledged_by) ON alerts FROM gps_reports_writer;
REVOKE SELECT (tenant_id, id, name, kind, geometry, radius_m, width_m) ON geofences FROM gps_reports_writer;
DROP POLICY reports_writer_read ON alerts;
DROP POLICY reports_writer_read ON geofences;
ALTER TABLE report_runs DROP COLUMN options;
