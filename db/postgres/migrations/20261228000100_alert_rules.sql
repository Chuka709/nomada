-- Анхааруулгын дүрэм (M02, ADR-0019; OpenAPI AlertRule).
-- Нөхцөл, хуваарь — jsonb (хэлбэрийг API шалгана); машин, бүлэг, геозоны холбоос тусдаа хүснэгтэд: FK нь дүрэмд
-- ашиглагдаж буй бүлэг, геозоныг чимээгүй устгуулахгүй (NO ACTION → API 409). Дүрмийг устгахгүй, архивлана; архивлахад
-- холбоос арилж, бүрэн хувилбар нь alert_rule_versions-д үлдэнэ.

-- migrate:up
CREATE TABLE alert_rules (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  severity       text NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  enabled        boolean NOT NULL DEFAULT true,
  version        integer NOT NULL DEFAULT 1 CHECK (version > 0),
  match          text NOT NULL CHECK (match IN ('all', 'any')),
  conditions     jsonb NOT NULL CHECK (jsonb_typeof(conditions) = 'array'
                                       AND jsonb_array_length(conditions) BETWEEN 1 AND 5),
  -- NULL = үргэлж. Байгууллагын цагийн бүсээр (tenants.timezone).
  schedule       jsonb CHECK (jsonb_typeof(schedule) = 'array' AND jsonb_array_length(schedule) BETWEEN 1 AND 7),
  min_duration_s integer NOT NULL CHECK (min_duration_s BETWEEN 0 AND 86400),
  cooldown_s     integer NOT NULL CHECK (cooldown_s BETWEEN 0 AND 86400),
  all_units      boolean NOT NULL,
  archived_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX alert_rules_name_key ON alert_rules (tenant_id, lower(name)) WHERE archived_at IS NULL;

CREATE TABLE alert_rule_units (
  tenant_id uuid NOT NULL,
  rule_id   uuid NOT NULL,
  unit_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, rule_id, unit_id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES alert_rules (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX alert_rule_units_unit_idx ON alert_rule_units (tenant_id, unit_id);

CREATE TABLE alert_rule_unit_groups (
  tenant_id uuid NOT NULL,
  rule_id   uuid NOT NULL,
  group_id  uuid NOT NULL,
  PRIMARY KEY (tenant_id, rule_id, group_id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES alert_rules (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT alert_rule_uses_unit_group FOREIGN KEY (tenant_id, group_id) REFERENCES unit_groups (tenant_id, id)
);
CREATE INDEX alert_rule_unit_groups_group_idx ON alert_rule_unit_groups (tenant_id, group_id);

CREATE TABLE alert_rule_geofences (
  tenant_id   uuid NOT NULL,
  rule_id     uuid NOT NULL,
  geofence_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, rule_id, geofence_id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES alert_rules (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT alert_rule_uses_geofence FOREIGN KEY (tenant_id, geofence_id) REFERENCES geofences (tenant_id, id)
);
CREATE INDEX alert_rule_geofences_geofence_idx ON alert_rule_geofences (tenant_id, geofence_id);

CREATE TABLE alert_rule_geofence_groups (
  tenant_id uuid NOT NULL,
  rule_id   uuid NOT NULL,
  group_id  uuid NOT NULL,
  PRIMARY KEY (tenant_id, rule_id, group_id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES alert_rules (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT alert_rule_uses_geofence_group FOREIGN KEY (tenant_id, group_id) REFERENCES geofence_groups (tenant_id, id)
);
CREATE INDEX alert_rule_geofence_groups_group_idx ON alert_rule_geofence_groups (tenant_id, group_id);

-- Өөрчлөлтийн түүх: анхааруулга аль хувилбараас гарсныг дараа нь тайлбарлана. Апп зөвхөн нэмнэ, уншина.
CREATE TABLE alert_rule_versions (
  tenant_id  uuid NOT NULL,
  rule_id    uuid NOT NULL,
  version    integer NOT NULL,
  -- Хэрэглэгч устсан ч түүх үлдэнэ — FK биш.
  changed_by uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  archived   boolean NOT NULL DEFAULT false,
  rule       jsonb NOT NULL CHECK (jsonb_typeof(rule) = 'object'),
  PRIMARY KEY (tenant_id, rule_id, version),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES alert_rules (tenant_id, id)
);

CREATE TRIGGER alert_rules_touch BEFORE UPDATE ON alert_rules
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE alert_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_rules TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE alert_rule_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_rule_units FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_rule_units TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE alert_rule_unit_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_rule_unit_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_rule_unit_groups TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE alert_rule_geofences ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_rule_geofences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_rule_geofences TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE alert_rule_geofence_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_rule_geofence_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_rule_geofence_groups TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE alert_rule_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_rule_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_rule_versions TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

GRANT SELECT, INSERT, UPDATE ON alert_rules TO gps_app;
GRANT SELECT, INSERT, DELETE ON alert_rule_units, alert_rule_unit_groups, alert_rule_geofences,
  alert_rule_geofence_groups TO gps_app;
GRANT SELECT, INSERT ON alert_rule_versions TO gps_app;

-- migrate:down
DROP TABLE alert_rule_versions;
DROP TABLE alert_rule_geofence_groups;
DROP TABLE alert_rule_geofences;
DROP TABLE alert_rule_unit_groups;
DROP TABLE alert_rule_units;
DROP TABLE alert_rules;
