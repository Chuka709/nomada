-- migrate:up
-- ADR-0019, 3-р PR: SOS, тэжээл, чирэх, холболтын анхааруулга.

-- GPS барихаас өмнө ч SOS дарж болно: байршил мэдэгдэхгүй байж болно.
ALTER TABLE alerts ALTER COLUMN latitude DROP NOT NULL, ALTER COLUMN longitude DROP NOT NULL,
  ADD CONSTRAINT alerts_location_check CHECK ((latitude IS NULL) = (longitude IS NULL));

-- Устгасан машин мэдээ илгээхгүй нь хэвийн: «холболт тасарсан» анхааруулга үүсгэхгүй. Функцийн эзэн
-- (gps_alert_writer) хэвээр: солиход л эрхийг нь түр өвлөнө.
DO $$ BEGIN
  EXECUTE format('GRANT gps_alert_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
END $$;
CREATE OR REPLACE FUNCTION app.apply_alert_event(
  p_tenant uuid, p_id uuid, p_rule uuid, p_version integer, p_rule_name text, p_severity text, p_unit uuid,
  p_started timestamptz, p_fired timestamptz, p_ended timestamptz, p_lat double precision, p_lon double precision,
  p_max_speed real, p_late boolean) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  INSERT INTO public.alerts (tenant_id, id, rule_id, rule_version, rule_name, severity, unit_id, started_at, fired_at,
                             ended_at, latitude, longitude, max_speed_kmh, late)
  SELECT p_tenant, p_id, p_rule, p_version, p_rule_name, p_severity, p_unit, p_started, p_fired,
         p_ended, p_lat, p_lon, p_max_speed, p_late
   WHERE NOT EXISTS (SELECT FROM public.units u
                      WHERE u.tenant_id = p_tenant AND u.id = p_unit AND u.status = 'deleted')
  ON CONFLICT (tenant_id, id, started_at) DO NOTHING;
  IF FOUND THEN
    RETURN 'created';
  END IF;
  IF p_ended IS NULL THEN
    RETURN 'stale';
  END IF;
  -- Дүрмийг унтраахад сан өөрөө хаасан байж болно: stream-ийн (бодит) цаг түүнээс өмнө бол түүнийг авна.
  UPDATE public.alerts
     SET ended_at = least(ended_at, p_ended), max_speed_kmh = greatest(max_speed_kmh, p_max_speed)
   WHERE tenant_id = p_tenant AND id = p_id AND started_at = p_started
     AND (ended_at IS NULL OR ended_at > p_ended OR max_speed_kmh < p_max_speed);
  RETURN CASE WHEN FOUND THEN 'ended' ELSE 'stale' END;
END $$;
DO $$ BEGIN
  EXECUTE format('GRANT gps_alert_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $$;

-- migrate:down
DO $$ BEGIN
  EXECUTE format('GRANT gps_alert_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
END $$;
CREATE OR REPLACE FUNCTION app.apply_alert_event(
  p_tenant uuid, p_id uuid, p_rule uuid, p_version integer, p_rule_name text, p_severity text, p_unit uuid,
  p_started timestamptz, p_fired timestamptz, p_ended timestamptz, p_lat double precision, p_lon double precision,
  p_max_speed real, p_late boolean) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  INSERT INTO public.alerts (tenant_id, id, rule_id, rule_version, rule_name, severity, unit_id, started_at, fired_at,
                             ended_at, latitude, longitude, max_speed_kmh, late)
  VALUES (p_tenant, p_id, p_rule, p_version, p_rule_name, p_severity, p_unit, p_started, p_fired,
          p_ended, p_lat, p_lon, p_max_speed, p_late)
  ON CONFLICT (tenant_id, id, started_at) DO NOTHING;
  IF FOUND THEN
    RETURN 'created';
  END IF;
  IF p_ended IS NULL THEN
    RETURN 'stale';
  END IF;
  -- Дүрмийг унтраахад сан өөрөө хаасан байж болно: stream-ийн (бодит) цаг түүнээс өмнө бол түүнийг авна.
  UPDATE public.alerts
     SET ended_at = least(ended_at, p_ended), max_speed_kmh = greatest(max_speed_kmh, p_max_speed)
   WHERE tenant_id = p_tenant AND id = p_id AND started_at = p_started
     AND (ended_at IS NULL OR ended_at > p_ended OR max_speed_kmh < p_max_speed);
  RETURN CASE WHEN FOUND THEN 'ended' ELSE 'stale' END;
END $$;
DO $$ BEGIN
  EXECUTE format('GRANT gps_alert_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $$;

ALTER TABLE alerts DROP CONSTRAINT alerts_location_check;
UPDATE alerts SET latitude = 0, longitude = 0 WHERE latitude IS NULL;
ALTER TABLE alerts ALTER COLUMN latitude SET NOT NULL, ALTER COLUMN longitude SET NOT NULL;
