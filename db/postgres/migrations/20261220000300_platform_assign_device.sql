-- Танигдаагүй төхөөрөмжийг tenant-ийн машинд оноох (ADR-0016 3/4).
--
-- platform.assign_device(staff, tenant, unit, identifier, protocol, model_id, reason) → devices-ийн шинэ мөрийн id.
--   * Ажилтан идэвхтэй, үүрэг нь support/super_admin байх ёстой (installer нь харна, оноохгүй — docs/07).
--   * Машин тухайн tenant-ийнх, устгагдаагүй; идэвхтэй төхөөрөмжгүй (солих нь tenant-ийн API-ийн ажил).
--   * Загвар өгвөл идэвхтэй, протокол нь таарна (өгөөгүй бол загвараас).
--   * Танигч бүх tenant даяар давтагдашгүй (devices_identifier_active_key) → 23505.
--   * Аудит (platform.audit) нэг transaction-д. devices-ийн INSERT trigger нь `device.registry` outbox бичнэ →
--     gateway секундэд хүлээж авна (tenant-ийн API-тай ижил зам).
--
-- Эзэн gps_platform_owner-т ЗӨВХӨН энэ замд хэрэгтэй эрх (FORCE RLS-тэй хүснэгтэд тусдаа policy):
--   devices: INSERT (+ trigger-ийн унших багана); units: SELECT, мөрийн түгжээ (UPDATE policy WITH CHECK false —
--   түгжинэ, өөрчлөхгүй); outbox: зөвхөн `device.registry`-д INSERT; device_models: SELECT;
--   trigger-ийн дуудах app.* функцууд.

-- migrate:up
GRANT SELECT (id, tenant_id, unit_id, device_identifier, protocol, removed_at) ON devices TO gps_platform_owner;
GRANT INSERT (tenant_id, unit_id, device_identifier, protocol, model, model_id) ON devices TO gps_platform_owner;
CREATE POLICY platform_owner_insert ON devices FOR INSERT TO gps_platform_owner WITH CHECK (true);

-- FOR NO KEY UPDATE-д UPDATE эрх (нэг багана) хэрэгтэй; WITH CHECK (false) тул бодит UPDATE бүтэлгүйтнэ.
GRANT SELECT (tenant_id, id, status), UPDATE (updated_at) ON units TO gps_platform_owner;
CREATE POLICY platform_owner_read ON units FOR SELECT TO gps_platform_owner USING (true);
CREATE POLICY platform_owner_lock ON units FOR UPDATE TO gps_platform_owner USING (true) WITH CHECK (false);

GRANT INSERT ON outbox TO gps_platform_owner;
CREATE POLICY platform_owner_registry ON outbox FOR INSERT TO gps_platform_owner
  WITH CHECK (topic = 'device.registry');

GRANT USAGE ON SCHEMA app TO gps_platform_owner;
GRANT SELECT ON app.device_models TO gps_platform_owner;
GRANT EXECUTE ON FUNCTION
  app.emit_device_registry(uuid, uuid[]),
  app.device_registry_payload(text, uuid, uuid, text, boolean, timestamptz),
  app.pb_varint(integer, bigint), app.pb_message(integer, bytea), app.pb_string(integer, text)
  TO gps_platform_owner;

CREATE FUNCTION platform.assign_device(p_staff uuid, p_tenant uuid, p_unit uuid, p_identifier text,
                                       p_protocol text, p_model_id text, p_reason text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_role text;
  v_status text;
  v_protocol text := nullif(p_protocol, '');
  v_model_name text;
  v_model_protocol text;
  v_model_status text;
  v_id uuid;
BEGIN
  SELECT s.role::text INTO v_role FROM platform.staff s WHERE s.id = p_staff AND s.status = 'active';
  IF v_role IS NULL OR v_role NOT IN ('support', 'super_admin') THEN
    RAISE EXCEPTION 'assign_device: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'assign_device: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;

  -- Машиныг түгжинэ (зэрэгцээ оноолт, статусын өөрчлөлттэй дараалуулна).
  SELECT u.status INTO v_status FROM public.units u
   WHERE u.tenant_id = p_tenant AND u.id = p_unit
     FOR NO KEY UPDATE;
  IF v_status IS NULL OR v_status = 'deleted' THEN
    RAISE EXCEPTION 'assign_device: машин олдсонгүй' USING ERRCODE = 'P0002';
  END IF;

  IF p_model_id IS NOT NULL THEN
    SELECT m.name, m.protocol, m.status INTO v_model_name, v_model_protocol, v_model_status
      FROM app.device_models m WHERE m.id = p_model_id;
    IF v_model_status IS NULL OR v_model_status <> 'active' THEN
      RAISE EXCEPTION 'assign_device: загвар алга эсвэл хуучирсан' USING ERRCODE = '22023';
    END IF;
    IF v_protocol IS NOT NULL AND v_protocol <> v_model_protocol THEN
      RAISE EXCEPTION 'assign_device: загварын протокол %', v_model_protocol USING ERRCODE = '22023';
    END IF;
    v_protocol := v_model_protocol;
  END IF;
  IF v_protocol IS NULL THEN
    RAISE EXCEPTION 'assign_device: протокол эсвэл загвар' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.devices (tenant_id, unit_id, device_identifier, protocol, model, model_id)
  VALUES (p_tenant, p_unit, p_identifier, v_protocol, v_model_name, p_model_id)
  RETURNING id INTO v_id;

  PERFORM platform.audit(p_staff, 'unknown_device.assign', p_tenant, 'device', p_identifier, btrim(p_reason), NULL,
                         jsonb_build_object('device_id', v_id, 'unit_id', p_unit, 'protocol', v_protocol,
                                            'model_id', p_model_id));
  RETURN v_id;
END
$$;

ALTER FUNCTION platform.assign_device(uuid, uuid, uuid, text, text, text, text) OWNER TO gps_platform_owner;
REVOKE EXECUTE ON FUNCTION platform.assign_device(uuid, uuid, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.assign_device(uuid, uuid, uuid, text, text, text, text) TO gps_platform;

-- migrate:down
DROP FUNCTION platform.assign_device(uuid, uuid, uuid, text, text, text, text);
REVOKE EXECUTE ON FUNCTION
  app.emit_device_registry(uuid, uuid[]),
  app.device_registry_payload(text, uuid, uuid, text, boolean, timestamptz),
  app.pb_varint(integer, bigint), app.pb_message(integer, bytea), app.pb_string(integer, text)
  FROM gps_platform_owner;
REVOKE SELECT ON app.device_models FROM gps_platform_owner;
REVOKE USAGE ON SCHEMA app FROM gps_platform_owner;
DROP POLICY platform_owner_registry ON outbox;
REVOKE INSERT ON outbox FROM gps_platform_owner;
DROP POLICY platform_owner_lock ON units;
DROP POLICY platform_owner_read ON units;
REVOKE SELECT (tenant_id, id, status), UPDATE (updated_at) ON units FROM gps_platform_owner;
DROP POLICY platform_owner_insert ON devices;
REVOKE INSERT (tenant_id, unit_id, device_identifier, protocol, model, model_id) ON devices FROM gps_platform_owner;
REVOKE SELECT (id, tenant_id, unit_id, protocol) ON devices FROM gps_platform_owner;
