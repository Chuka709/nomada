-- Цэгийн нэмэлт талбар (M01 [P1] «Цэг: … custom field», Шат 1): тодорхойлолт ба утга. Дүрэм нь машины нэмэлт талбартай
-- (20261223000200) ижил: key, type өөрчлөгдөхгүй; утгыг API тодорхойлолттой тулгана; устгахад утгыг API арилгана.

-- migrate:up
CREATE TABLE place_field_defs (
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label      text NOT NULL CHECK (length(label) BETWEEN 1 AND 100),
  type       text NOT NULL CHECK (type IN ('text', 'number', 'boolean', 'date', 'select')),
  options    text[] CHECK (cardinality(options) BETWEEN 1 AND 50 AND array_position(options, NULL) IS NULL),
  position   smallint NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 999),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key),
  CHECK ((type = 'select') = (options IS NOT NULL))
);
CREATE TRIGGER place_field_defs_touch BEFORE UPDATE ON place_field_defs
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE place_field_defs ENABLE ROW LEVEL SECURITY;
ALTER TABLE place_field_defs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON place_field_defs TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, DELETE, UPDATE (label, options, position) ON place_field_defs TO gps_app;

ALTER TABLE places ADD COLUMN custom_fields jsonb NOT NULL DEFAULT '{}'
  CHECK (jsonb_typeof(custom_fields) = 'object');

-- migrate:down
ALTER TABLE places DROP COLUMN custom_fields;
DROP TABLE place_field_defs;
