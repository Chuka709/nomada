-- ADR-0025, 4-р PR: мэдрэгчийн тохиргоо → stream (unit.sensors), «Мэдрэгчийн хязгаар» дүрэм (M02).
-- Дарааллаар: topic үүсгэх → stream → энэ migration → API, вэб. Одоо байгаа мэдрэгчийг app.resync_unit_sensors()-оор.

-- migrate:up
ALTER TABLE outbox DROP CONSTRAINT outbox_topic_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_topic_check
  CHECK (topic IN ('device.registry', 'integration.events', 'unit.groups', 'device.commands', 'alert.rules', 'geofences',
                   'route.stops', 'unit.sensors'));

-- nomada.unit.v1.UnitSensor. Устгасан мэдрэгч, устгасан машин → tombstone.
CREATE FUNCTION app.emit_unit_sensors(p_tenant uuid, p_ids uuid[]) RETURNS integer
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

-- Одоогийн tenant-ийн бүх мэдрэгчийг дахин бичнэ (анхны ачаалал, topic сэргээх). withTenant()-ийн дор.
CREATE FUNCTION app.resync_unit_sensors() RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  SELECT app.emit_unit_sensors((SELECT app.current_tenant_id()), coalesce(array_agg(id), '{}'))
    FROM public.unit_sensors
   WHERE tenant_id = (SELECT app.current_tenant_id())
$$;

CREATE FUNCTION app.tg_unit_sensors_outbox() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_unit_sensors(c.tenant_id, array_agg(c.id)) FROM changed c GROUP BY c.tenant_id;
  RETURN NULL;
END $$;
CREATE TRIGGER unit_sensors_outbox_ins AFTER INSERT ON unit_sensors
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_unit_sensors_outbox();
CREATE TRIGGER unit_sensors_outbox_upd AFTER UPDATE ON unit_sensors
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_unit_sensors_outbox();
CREATE TRIGGER unit_sensors_outbox_del AFTER DELETE ON unit_sensors
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_unit_sensors_outbox();

-- units: устгасан ↔ устгаагүй болоход.
CREATE FUNCTION app.tg_units_deleted_sensors() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_unit_sensors(s.tenant_id, array_agg(s.id))
     FROM new_rows n JOIN old_rows o ON o.id = n.id
     JOIN public.unit_sensors s ON s.tenant_id = n.tenant_id AND s.unit_id = n.id
    WHERE (n.status = 'deleted') IS DISTINCT FROM (o.status = 'deleted')
    GROUP BY s.tenant_id;
  RETURN NULL;
END $$;
CREATE TRIGGER units_outbox_sensors AFTER UPDATE ON units
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_units_deleted_sensors();

REVOKE EXECUTE ON FUNCTION app.emit_unit_sensors(uuid, uuid[]), app.resync_unit_sensors(), app.tg_unit_sensors_outbox(),
  app.tg_units_deleted_sensors() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.emit_unit_sensors(uuid, uuid[]), app.resync_unit_sensors() TO gps_app;

-- migrate:down
DROP TRIGGER units_outbox_sensors ON units;
DROP FUNCTION app.tg_units_deleted_sensors();
DROP TRIGGER unit_sensors_outbox_del ON unit_sensors;
DROP TRIGGER unit_sensors_outbox_upd ON unit_sensors;
DROP TRIGGER unit_sensors_outbox_ins ON unit_sensors;
DROP FUNCTION app.tg_unit_sensors_outbox();
DROP FUNCTION app.resync_unit_sensors();
DROP FUNCTION app.emit_unit_sensors(uuid, uuid[]);
DELETE FROM outbox WHERE topic = 'unit.sensors' AND published_at IS NULL;
ALTER TABLE outbox DROP CONSTRAINT outbox_topic_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_topic_check
  CHECK (topic IN ('device.registry', 'integration.events', 'unit.groups', 'device.commands', 'alert.rules', 'geofences',
                   'route.stops')) NOT VALID;
