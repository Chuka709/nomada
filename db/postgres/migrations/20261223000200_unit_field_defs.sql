-- Машины нэмэлт талбарын тодорхойлолт (M06 [P1] «custom field», Шат 1).
--
-- Байгууллага өөрийн талбарыг тодорхойлно (жолоочийн утас, даатгалын дугаар, компани...). Утга нь units.custom_fields
-- (jsonb, анхнаасаа бий) — API бичихдээ энэ тодорхойлолттой тулгаж шалгана (төрөл, сонголт, урт).
-- key: custom_fields-ийн түлхүүр, өөрчлөгдөхгүй (интеграци, CSV-д тогтвортой). type өөрчлөгдөхгүй — хуучин утга буруу
-- төрөлтэй болохоос сэргийлнэ (шинэ талбар үүсгэнэ). Тодорхойлолтыг устгахад тэр утгуудыг API units-ээс арилгана.

-- migrate:up
CREATE TABLE unit_field_defs (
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
CREATE TRIGGER unit_field_defs_touch BEFORE UPDATE ON unit_field_defs
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE unit_field_defs ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_field_defs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON unit_field_defs TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, DELETE, UPDATE (label, options, position) ON unit_field_defs TO gps_app;

-- migrate:down
DROP TABLE unit_field_defs;
