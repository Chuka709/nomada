-- Төхөөрөмжийн бүртгэл → outbox (topic device.registry) → relay → Kafka → gateway-ийн бүртгэлийн кэш (docs/02, M08).
--
-- Түлхүүр нь device_identifier (IMEI). Утга нь nomada.device.v1.DeviceRegistryEntry
-- (schemas/proto/nomada/device/v1/registry_entry.proto); tombstone (payload NULL) бол gateway таньхаа больно.
--   - Идэвхтэй суурилуулалт (removed_at IS NULL) → бичлэг; active = unit.status = 'active'.
--     Түр зогсоосон/архив/устгасан unit-ийн пакетыг gateway raw.undecoded руу (INACTIVE_DEVICE) хадгална.
--   - Салгасан (removed_at тавигдсан), устгасан мөр, танигч солигдсон → хуучин танигчид tombstone.
-- Зөвхөн шилжилтэд бичнэ (статус, танигч, unit, протокол өөрчлөгдөхөд). Салгасан мөрийг дахин засахад tombstone
-- бичихгүй — тэр танигч аль хэдийн өөр unit/tenant-д суурилагдсан байж болно.
-- version = clock_timestamp() микросекундээр. Нэг төхөөрөмжийн өөрчлөлтийг мөрийн түгжээ (devices эсвэл units)
-- дараалуулдаг тул сүүлд commit хийсэн нь илүү том. Gateway хуучин хувилбарыг шинийг дарахыг зөвшөөрөхгүй.
-- Trigger дуудагчийн (gps_app — withTenant) эрхээр ажиллана: RLS нь outbox-д зөвхөн өөрийн tenant-д бичүүлнэ.

-- migrate:up

-- Protobuf: varint талбар (wire type 0), сөрөг бус утга. Талбарын дугаар 1–15.
CREATE FUNCTION app.pb_varint(p_field integer, p_value bigint) RETURNS bytea
  LANGUAGE plpgsql IMMUTABLE STRICT
  AS $$
DECLARE
  out bytea;
  v bigint := p_value;
BEGIN
  IF p_field NOT BETWEEN 1 AND 15 OR p_value < 0 THEN
    RAISE EXCEPTION 'app.pb_varint: талбар % / утга % хязгаараас гадуур', p_field, p_value
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  out := set_byte('\x00'::bytea, 0, p_field * 8);
  LOOP
    IF v < 128 THEN
      RETURN out || set_byte('\x00'::bytea, 0, v::integer);
    END IF;
    out := out || set_byte('\x00'::bytea, 0, ((v & 127) | 128)::integer);
    v := v >> 7;
  END LOOP;
END $$;

-- Protobuf: дотоод message (wire type 2), урт < 128.
CREATE FUNCTION app.pb_message(p_field integer, p_body bytea) RETURNS bytea
  LANGUAGE plpgsql IMMUTABLE STRICT
  AS $$
BEGIN
  IF p_field NOT BETWEEN 1 AND 15 OR length(p_body) >= 128 THEN
    RAISE EXCEPTION 'app.pb_message: талбар % / урт % хязгаараас гадуур', p_field, length(p_body)
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN set_byte('\x00'::bytea, 0, p_field * 8 + 2) || set_byte('\x00'::bytea, 0, length(p_body)) || p_body;
END $$;

-- nomada.device.v1.DeviceRegistryEntry. Proto3-ийн анхдагч утгыг (хоосон протокол, active=false) бичихгүй.
CREATE FUNCTION app.device_registry_payload(
    p_identifier text, p_tenant uuid, p_unit uuid, p_protocol text, p_active boolean, p_at timestamptz)
  RETURNS bytea
  LANGUAGE sql IMMUTABLE STRICT
  AS $$
  SELECT app.pb_string(1, p_identifier)
      || app.pb_string(2, p_tenant::text)
      || app.pb_string(3, p_unit::text)
      || CASE WHEN p_protocol <> '' THEN app.pb_string(4, p_protocol) ELSE ''::bytea END
      || CASE WHEN p_active THEN app.pb_varint(5, 1) ELSE ''::bytea END
      || app.pb_varint(6, us)
      || app.pb_message(7, app.pb_varint(1, us / 1000000)
                           || CASE WHEN us % 1000000 <> 0 THEN app.pb_varint(2, (us % 1000000) * 1000)
                                   ELSE ''::bytea END)
    FROM (SELECT (extract(epoch FROM p_at) * 1000000)::bigint AS us) t
$$;

-- Идэвхтэй суурилуулалтуудын одоогийн бичлэгийг outbox-д. Буцаах утга: бичсэн мөрийн тоо.
-- Зэрэгцээ: unit-ийн статус ба төхөөрөмжийн өөрчлөлтийг хоёр transaction зэрэг хийвэл аль аль нь хуучин
-- snapshot-оор тооцож болзошгүй. Тиймээс эхлээд холбогдох unit-уудыг эрэмбээр түгжинэ (emit_unit_groups-тэй адил):
-- хоёр дахь нь эхнийх commit хийтэл хүлээж, дараагийн statement шинэ snapshot-оор тооцно.
CREATE FUNCTION app.emit_device_registry(p_tenant uuid, p_devices uuid[]) RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  SELECT 1 FROM public.units
   WHERE tenant_id = p_tenant
     AND id IN (SELECT unit_id FROM public.devices WHERE tenant_id = p_tenant AND id = ANY (p_devices))
   ORDER BY id
     FOR NO KEY UPDATE;
  WITH ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'device.registry', d.device_identifier,
           app.device_registry_payload(d.device_identifier, p_tenant, d.unit_id, d.protocol,
                                       u.status = 'active', clock_timestamp())
      FROM public.devices d
      JOIN public.units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
     WHERE d.tenant_id = p_tenant AND d.id = ANY (p_devices) AND d.removed_at IS NULL
     ORDER BY d.id
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;

-- Танигчуудад tombstone. p_units: тэдгээрийн (хуучин) unit-ууд — emit_device_registry-тэй ижил түгжээг авна.
-- Түгжээгүй бол: T1 unit-ийн статусыг солиод (бичлэг, outbox id 10) commit хийгээгүй байхад T2 төхөөрөмжийг
-- салгаж (tombstone, id 11) түрүүлж commit хийвэл relay эхлээд tombstone, дараа нь T1-ийн хуучирсан бичлэгийг
-- нийтэлнэ → салгасан төхөөрөмж бүртгэлд «амилна». Түгжээтэй бол хоёр нь дараалж, id commit-ийн дарааллаар.
CREATE FUNCTION app.emit_device_tombstones(p_tenant uuid, p_units uuid[], p_identifiers text[]) RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  SELECT 1 FROM public.units
   WHERE tenant_id = p_tenant AND id = ANY (p_units)
   ORDER BY id
     FOR NO KEY UPDATE;
  WITH ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'device.registry', i, NULL
      FROM (SELECT DISTINCT unnest(p_identifiers) AS i) t
     ORDER BY i
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;

-- Одоогийн tenant-ийн бүх идэвхтэй суурилуулалтыг дахин бичнэ (анхны ачаалал, topic сэргээх). withTenant()-ийн дор.
CREATE FUNCTION app.resync_device_registry() RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  SELECT app.emit_device_registry((SELECT app.current_tenant_id()), coalesce(array_agg(id), '{}'))
    FROM public.devices
   WHERE tenant_id = (SELECT app.current_tenant_id()) AND removed_at IS NULL
$$;

CREATE FUNCTION app.tg_devices_inserted() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_device_registry(n.tenant_id, array_agg(n.id))
     FROM new_rows n WHERE n.removed_at IS NULL GROUP BY n.tenant_id;
  RETURN NULL;
END $$;

CREATE FUNCTION app.tg_devices_deleted() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_device_tombstones(o.tenant_id, array_agg(o.unit_id), array_agg(o.device_identifier))
     FROM old_rows o WHERE o.removed_at IS NULL GROUP BY o.tenant_id;
  RETURN NULL;
END $$;

-- UPDATE: эхлээд хуучин танигчийн tombstone, дараа нь шинэ бичлэг (ижил танигчид outbox-ийн id дараалал зөв).
CREATE FUNCTION app.tg_devices_updated() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  -- Хуучин ба шинэ unit-уудыг нэг дор, эрэмбээр түгжинэ: хоёр үе шаттай түгжвэл (эхлээд хуучин, дараа нь шинэ)
  -- unit_id солих зэрэгцээ хоёр transaction бие биенээ хүлээж deadlock болж болно.
  PERFORM 1 FROM public.units u
    WHERE (u.tenant_id, u.id) IN (SELECT tenant_id, unit_id FROM old_rows UNION SELECT tenant_id, unit_id FROM new_rows)
    ORDER BY u.id
      FOR NO KEY UPDATE;
  PERFORM app.emit_device_tombstones(o.tenant_id, array_agg(o.unit_id), array_agg(o.device_identifier))
     FROM old_rows o JOIN new_rows n ON n.id = o.id
    WHERE o.removed_at IS NULL
      AND (n.removed_at IS NOT NULL OR n.device_identifier <> o.device_identifier)
    GROUP BY o.tenant_id;
  PERFORM app.emit_device_registry(n.tenant_id, array_agg(n.id))
     FROM old_rows o JOIN new_rows n ON n.id = o.id
    WHERE n.removed_at IS NULL
      AND (o.removed_at IS NOT NULL
           OR n.device_identifier <> o.device_identifier
           OR n.unit_id <> o.unit_id
           OR n.protocol <> o.protocol)
    GROUP BY n.tenant_id;
  RETURN NULL;
END $$;

-- units: идэвхтэй ↔ идэвхгүй (түр зогсоосон, архив, устгасан) болоход тухайн unit-ийн төхөөрөмж.
CREATE FUNCTION app.tg_units_active_changed() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_device_registry(d.tenant_id, array_agg(d.id))
     FROM new_rows n
     JOIN old_rows o ON o.id = n.id
     JOIN public.devices d ON d.tenant_id = n.tenant_id AND d.unit_id = n.id AND d.removed_at IS NULL
    WHERE (n.status = 'active') IS DISTINCT FROM (o.status = 'active')
    GROUP BY d.tenant_id;
  RETURN NULL;
END $$;

CREATE TRIGGER devices_registry_ins AFTER INSERT ON devices
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.tg_devices_inserted();
CREATE TRIGGER devices_registry_del AFTER DELETE ON devices
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.tg_devices_deleted();
CREATE TRIGGER devices_registry_upd AFTER UPDATE ON devices
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_devices_updated();
CREATE TRIGGER units_registry_active AFTER UPDATE ON units
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_units_active_changed();

REVOKE EXECUTE ON FUNCTION
  app.pb_varint(integer, bigint), app.pb_message(integer, bytea),
  app.device_registry_payload(text, uuid, uuid, text, boolean, timestamptz),
  app.emit_device_registry(uuid, uuid[]), app.emit_device_tombstones(uuid, uuid[], text[]), app.resync_device_registry(),
  app.tg_devices_inserted(), app.tg_devices_deleted(), app.tg_devices_updated(), app.tg_units_active_changed()
  FROM PUBLIC;
-- Trigger-ийн функцийг гүйцэтгэхэд EXECUTE шалгагдахгүй, харин доторх дуудлагад gps_app-д хэрэгтэй.
GRANT EXECUTE ON FUNCTION
  app.pb_varint(integer, bigint), app.pb_message(integer, bytea),
  app.device_registry_payload(text, uuid, uuid, text, boolean, timestamptz),
  app.emit_device_registry(uuid, uuid[]), app.emit_device_tombstones(uuid, uuid[], text[]), app.resync_device_registry()
  TO gps_app;

-- migrate:down
DROP TRIGGER units_registry_active ON units;
DROP TRIGGER devices_registry_upd ON devices;
DROP TRIGGER devices_registry_del ON devices;
DROP TRIGGER devices_registry_ins ON devices;
DROP FUNCTION app.tg_units_active_changed();
DROP FUNCTION app.tg_devices_updated();
DROP FUNCTION app.tg_devices_deleted();
DROP FUNCTION app.tg_devices_inserted();
DROP FUNCTION app.resync_device_registry();
DROP FUNCTION app.emit_device_tombstones(uuid, uuid[], text[]);
DROP FUNCTION app.emit_device_registry(uuid, uuid[]);
DROP FUNCTION app.device_registry_payload(text, uuid, uuid, text, boolean, timestamptz);
DROP FUNCTION app.pb_message(integer, bytea);
DROP FUNCTION app.pb_varint(integer, bigint);
