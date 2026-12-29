-- M08: машины нэртэй загвар. Нэг машины сонгосон тохиргооны хуулбарыг нэрлэж хадгална; олон машинд хэрэглэнэ, засвал
-- хуучин хувилбартай үлдсэн машинуудад тараана. Дарааллаар: энэ migration → API → вэб.

-- migrate:up
CREATE TABLE unit_templates (
  tenant_id  uuid        NOT NULL REFERENCES tenants (id),
  id         uuid        NOT NULL DEFAULT gen_random_uuid(),
  name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  -- {fields, custom_fields, sensors, sensor_calibration}; бүтцийг API шалгана (unit-settings.ts).
  content    jsonb       NOT NULL CHECK (jsonb_typeof(content) = 'object' AND length(content::text) <= 1000000),
  -- Агуулга өөрчлөгдөх бүрд нэмэгдэнэ; нэр солиход үгүй.
  version    integer     NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX unit_templates_name_uq ON unit_templates (tenant_id, lower(name));
CREATE TRIGGER unit_templates_touch BEFORE UPDATE ON unit_templates FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER unit_templates_audit_ins AFTER INSERT ON unit_templates
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('unit_template', 'id', 'name', '', 'name', '');
CREATE TRIGGER unit_templates_audit_upd AFTER UPDATE OF name, content ON unit_templates
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('unit_template', 'id', 'name', '', 'name', 'content');
CREATE TRIGGER unit_templates_audit_del AFTER DELETE ON unit_templates
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('unit_template', 'id', 'name', '', 'name', '');

-- Машинд хамгийн сүүлд хэрэглэсэн загвар, хувилбар. Машины өөрчлөлт нь өөрийнх нь бүртгэлд бичигдэнэ.
CREATE TABLE unit_template_units (
  tenant_id   uuid        NOT NULL,
  unit_id     uuid        NOT NULL,
  template_id uuid        NOT NULL,
  version     integer     NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, unit_id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, template_id) REFERENCES unit_templates (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX unit_template_units_template_idx ON unit_template_units (tenant_id, template_id);

ALTER TABLE unit_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE unit_template_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_template_units FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON unit_templates TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id())) WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON unit_template_units TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id())) WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, DELETE, UPDATE (name, content, version) ON unit_templates TO gps_app;
GRANT SELECT, INSERT, DELETE, UPDATE (template_id, version, applied_at) ON unit_template_units TO gps_app;
CREATE POLICY purge_writer_read ON unit_templates FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON unit_templates FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
CREATE POLICY purge_writer_read ON unit_template_units FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON unit_template_units FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON unit_templates, unit_template_units TO gps_purge_writer;

DO $do$
DECLARE
  v_def text := pg_get_functiondef('app.tenant_purge_tables()'::regprocedure);
  v_old text := $q$'alert_recomputes', $q$;
BEGIN
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'tenant_purge_tables: солих мөр яг нэг удаа олдсонгүй';
  END IF;
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(v_def, v_old, $q$'unit_template_units', 'unit_templates', $q$ || v_old);
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;

-- migrate:down
DO $do$
BEGIN
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(pg_get_functiondef('app.tenant_purge_tables()'::regprocedure), $q$'unit_template_units', 'unit_templates', $q$, '');
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;
DROP TABLE unit_template_units;
DROP TABLE unit_templates;
