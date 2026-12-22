-- Геозоны бүлэг (M01; OpenAPI GeofenceGroup). Модгүй; нэг геозон хэд хэдэн бүлэгт орж болно.
-- Бүлэг, геозоны аль нэгийг устгахад гишүүнчлэл л арилна.

-- migrate:up
CREATE TABLE geofence_groups (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
-- «Агуулах», «агуулах» хоёрыг сонголтоос ялгах боломжгүй.
CREATE UNIQUE INDEX geofence_groups_name_key ON geofence_groups (tenant_id, lower(name));

CREATE TABLE geofence_group_members (
  tenant_id   uuid NOT NULL,
  group_id    uuid NOT NULL,
  geofence_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, group_id, geofence_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES geofence_groups (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, geofence_id) REFERENCES geofences (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX geofence_group_members_geofence_idx ON geofence_group_members (tenant_id, geofence_id);

CREATE TRIGGER geofence_groups_touch BEFORE UPDATE ON geofence_groups
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE geofence_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE geofence_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON geofence_groups TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

ALTER TABLE geofence_group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE geofence_group_members FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON geofence_group_members TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON geofence_groups, geofence_group_members TO gps_app;

-- migrate:down
DROP TABLE geofence_group_members;
DROP TABLE geofence_groups;
