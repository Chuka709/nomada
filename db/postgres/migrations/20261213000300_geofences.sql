-- Геозон (OpenAPI Geofence; GeoJSON, WGS84).
--   polygon  → Polygon / MultiPolygon
--   circle   → Point + radius_m
--   corridor → LineString + width_m

-- migrate:up
CREATE TABLE geofences (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  external_id text CHECK (length(external_id) <= 128),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind        text NOT NULL CHECK (kind IN ('polygon', 'circle', 'corridor')),
  geometry    geometry(Geometry, 4326) NOT NULL CHECK (ST_IsValid(geometry)),
  radius_m    double precision CHECK (radius_m > 0 AND radius_m <= 100000),
  width_m     double precision CHECK (width_m > 0 AND width_m <= 10000),
  color       text CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  description text CHECK (length(description) <= 2000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT geofences_kind_geometry CHECK (
    CASE kind
      WHEN 'polygon'  THEN GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON')
                           AND radius_m IS NULL AND width_m IS NULL
      WHEN 'circle'   THEN GeometryType(geometry) = 'POINT'
                           AND radius_m IS NOT NULL AND width_m IS NULL
      WHEN 'corridor' THEN GeometryType(geometry) = 'LINESTRING'
                           AND width_m IS NOT NULL AND radius_m IS NULL
    END
  )
);
CREATE UNIQUE INDEX geofences_external_id_key ON geofences (tenant_id, external_id)
  WHERE external_id IS NOT NULL;
-- Орон зайн хайлт tenant дотор (btree_gist).
CREATE INDEX geofences_geometry_idx ON geofences USING gist (tenant_id, geometry);

CREATE TRIGGER geofences_touch BEFORE UPDATE ON geofences
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE geofences ENABLE ROW LEVEL SECURITY;
ALTER TABLE geofences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON geofences TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON geofences TO gps_app;

-- migrate:down
DROP TABLE geofences;
