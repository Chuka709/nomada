-- Админ вэб: төхөөрөмжийг бүх байгууллагаас IMEI, SIM-ээр хайх; загварын сан (M09, ADR-0045).
--
-- platform.find_devices(staff, query): support/super_admin. Дугаарын төгсгөлөөр (4+ тэмдэгт), 51 хүртэл мөр (50 + «цааш бий»).
--   Байршил, төлөв буцаахгүй. Хайлт бүр аудитад: юу хайсан, аль байгууллагын мөр гарсан.
-- platform.device_models(staff): загварын сан, хэдэн төхөөрөмж ашиглаж байгаа. Нийтийн лавлах тул аудитгүй.

-- migrate:up
GRANT SELECT (model, model_id, sim_phone, sim_iccid, sim_operator, installed_at) ON devices TO gps_platform_owner;

CREATE FUNCTION platform.find_devices(p_staff uuid, p_query text)
  RETURNS TABLE (id uuid, tenant_id uuid, tenant_name text, tenant_status text, unit_id uuid, unit_name text,
                 plate_number text, unit_status text, device_identifier text, protocol text, model text,
                 sim_phone text, sim_iccid text, sim_operator text, installed_at timestamptz, removed_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  -- Хаягийн цаас, утасны бичлэгт зай, зураас, хаалт, «+» байдаг.
  v_q text := lower(regexp_replace(coalesce(p_query, ''), '[\s()+-]', '', 'g'));
  v_ids uuid[];
BEGIN
  PERFORM platform.need_support(p_staff);
  IF v_q !~ '^[0-9a-z_]{4,32}$' THEN
    RAISE EXCEPTION 'find_devices: дугаарын сүүлийн 4-өөс 32 тэмдэгт' USING ERRCODE = '22023';
  END IF;
  -- Ашиглаж байгаа нь эхэнд, дараа нь сүүлд салгасан нь.
  SELECT array_agg(x.id) INTO v_ids FROM (
    SELECT d.id FROM public.devices d
     WHERE right(lower(replace(d.device_identifier, '-', '')), length(v_q)) = v_q
        OR right(lower(d.sim_iccid), length(v_q)) = v_q
        OR right(replace(d.sim_phone, '+', ''), length(v_q)) = v_q
     ORDER BY d.removed_at DESC NULLS FIRST, d.installed_at DESC, d.id
     LIMIT 51) x;
  PERFORM platform.audit(p_staff, 'devices.search', NULL, 'device', NULL, NULL, NULL,
    jsonb_build_object('query', v_q, 'rows', coalesce(cardinality(v_ids), 0),
      'tenants', (SELECT coalesce(jsonb_agg(DISTINCT d.tenant_id), '[]') FROM public.devices d WHERE d.id = ANY (v_ids))));
  RETURN QUERY
  SELECT d.id, t.id, t.name, t.status::text, u.id, u.name, u.plate_number, u.status::text, d.device_identifier, d.protocol,
         coalesce(m.vendor || ' ' || m.name, d.model), d.sim_phone, d.sim_iccid, d.sim_operator, d.installed_at, d.removed_at
    FROM public.devices d
    JOIN public.tenants t ON t.id = d.tenant_id
    JOIN public.units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
    LEFT JOIN app.device_models m ON m.id = d.model_id
   WHERE d.id = ANY (v_ids)
   ORDER BY d.removed_at DESC NULLS FIRST, d.installed_at DESC, d.id;
END $$;

CREATE FUNCTION platform.device_models(p_staff uuid)
  RETURNS TABLE (id text, vendor text, name text, protocol text, port integer, status text, param_names jsonb,
                 commands jsonb, sensor_presets jsonb, config_profile jsonb, devices integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support', 'installer']) THEN
    RAISE EXCEPTION 'device_models: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT m.id, m.vendor, m.name, m.protocol, m.port, m.status::text, m.param_names, m.commands, m.sensor_presets,
         m.config_profile, coalesce(n.devices, 0)
    FROM app.device_models m
    LEFT JOIN (SELECT d.model_id, count(*)::integer AS devices FROM public.devices d
                WHERE d.removed_at IS NULL AND d.model_id IS NOT NULL GROUP BY d.model_id) n ON n.model_id = m.id
   ORDER BY m.vendor, m.name, m.id;
END $$;

GRANT CREATE ON SCHEMA platform TO gps_platform_owner;
ALTER FUNCTION platform.find_devices(uuid, text) OWNER TO gps_platform_owner;
ALTER FUNCTION platform.device_models(uuid) OWNER TO gps_platform_owner;
REVOKE CREATE ON SCHEMA platform FROM gps_platform_owner;
REVOKE EXECUTE ON FUNCTION platform.find_devices(uuid, text), platform.device_models(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.find_devices(uuid, text), platform.device_models(uuid) TO gps_platform;

-- migrate:down
DROP FUNCTION platform.find_devices(uuid, text);
DROP FUNCTION platform.device_models(uuid);
REVOKE SELECT (model, model_id, sim_phone, sim_iccid, sim_operator, installed_at) ON devices FROM gps_platform_owner;
