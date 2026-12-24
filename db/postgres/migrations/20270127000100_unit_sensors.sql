-- Машины мэдрэгч (M05, ADR-0025): түүхий параметрийг нэр, нэгж, тохируулгын хүснэгттэй холбоно.
--
-- Тооцоолсон утга хаана ч хадгалагдахгүй: уншихдаа тооцно. Тиймээс тохируулга засахад түүх, график шууд засагдана.
-- calibrations: [{valid_from, valid_min, valid_max, table: [{x, y}]}], valid_from-оор өсөхөөр, эхнийх нь null (эхнээс нь).
-- Мэдрэгч, сав солигдоход шинэ мөр нэмнэ. Бүтцийг API (zod) шалгана; энд төрөл, хэмжээг нь.

-- migrate:up
CREATE TABLE unit_sensors (
  tenant_id        uuid        NOT NULL,
  id               uuid        NOT NULL DEFAULT gen_random_uuid(),
  unit_id          uuid        NOT NULL,
  name             text        NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  kind             text        NOT NULL CHECK (kind IN ('voltage', 'battery', 'odometer', 'engine_hours', 'fuel_level',
                                                        'temperature', 'humidity', 'digital', 'custom')),
  -- Дэлгэцэд харуулах нэгж; хоосон байж болно.
  unit             text        NOT NULL DEFAULT '' CHECK (length(unit) <= 16),
  -- [{param, factor}]: бичлэгт байгаа эхнийх нь.
  sources          jsonb       NOT NULL CHECK (jsonb_typeof(sources) = 'array' AND jsonb_array_length(sources) BETWEEN 1 AND 5),
  only_ignition_on boolean     NOT NULL DEFAULT false,
  calibrations     jsonb       NOT NULL CHECK (jsonb_typeof(calibrations) = 'array'
                                 AND jsonb_array_length(calibrations) BETWEEN 1 AND 20 AND length(calibrations::text) <= 200000),
  -- Машины самбарт харуулах.
  show             boolean     NOT NULL DEFAULT true,
  position         smallint    NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 999),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX unit_sensors_name_uq ON unit_sensors (tenant_id, unit_id, lower(name));
CREATE TRIGGER unit_sensors_touch BEFORE UPDATE ON unit_sensors
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE unit_sensors ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_sensors FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON unit_sensors TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, DELETE, UPDATE (name, kind, unit, sources, only_ignition_on, calibrations, show, position)
  ON unit_sensors TO gps_app;

-- Нэр нь «машин · мэдрэгч»: «Түлш» гэдэг нэр аль машиных болохыг хэлэхгүй.
CREATE FUNCTION app.tg_audit_unit_sensor() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_old     jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) ELSE '{}' END;
  v_new     jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) ELSE '{}' END;
  v_row     jsonb := CASE WHEN TG_OP = 'DELETE' THEN v_old ELSE v_new END;
  v_tenant  uuid := v_row ->> 'tenant_id';
  v_changes jsonb := '{}';
  c         text;
BEGIN
  FOREACH c IN ARRAY ARRAY['name', 'kind', 'unit', 'sources', 'only_ignition_on', 'calibrations', 'show'] LOOP
    CONTINUE WHEN v_old -> c IS NOT DISTINCT FROM v_new -> c;
    v_changes := v_changes || jsonb_build_object(c, jsonb_strip_nulls(jsonb_build_object(
      'old', app.audit_value(v_tenant, c, v_old -> c), 'new', app.audit_value(v_tenant, c, v_new -> c))));
  END LOOP;
  PERFORM app.audit_write(v_tenant, 'unit_sensor', v_row ->> 'id',
    concat_ws(' · ', app.audit_name(v_tenant, 'unit', (v_row ->> 'unit_id')::uuid), v_row ->> 'name'),
    CASE TG_OP WHEN 'INSERT' THEN 'create' WHEN 'DELETE' THEN 'delete' ELSE 'update' END, v_changes);
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION app.tg_audit_unit_sensor() FROM PUBLIC;
CREATE TRIGGER unit_sensors_audit_ins AFTER INSERT ON unit_sensors FOR EACH ROW EXECUTE FUNCTION app.tg_audit_unit_sensor();
CREATE TRIGGER unit_sensors_audit_upd AFTER UPDATE OF name, kind, unit, sources, only_ignition_on, calibrations, show ON unit_sensors
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_unit_sensor();
CREATE TRIGGER unit_sensors_audit_del AFTER DELETE ON unit_sensors FOR EACH ROW EXECUTE FUNCTION app.tg_audit_unit_sensor();

-- migrate:down
DROP TABLE unit_sensors;
DROP FUNCTION app.tg_audit_unit_sensor();
