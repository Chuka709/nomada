-- Цэг (M01, POI): харилцагч, агуулах, шатахуун түгээх газар зэрэг байршил. `radius_m` — машин ирсэнд тооцох зай
-- (M10 захиалга, M03 айлчлалын тайлан). Дурын хэлбэртэй талбайд геозоныг ашиглана.

-- migrate:up
CREATE TABLE places (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  external_id text CHECK (length(external_id) BETWEEN 1 AND 128),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  location    geometry(Point, 4326) NOT NULL
              CHECK (ST_X(location) BETWEEN -180 AND 180 AND ST_Y(location) BETWEEN -90 AND 90),
  radius_m    double precision NOT NULL DEFAULT 100 CHECK (radius_m > 0 AND radius_m <= 100000),
  address     text CHECK (length(address) BETWEEN 1 AND 500),
  phone       text CHECK (length(phone) BETWEEN 1 AND 64),
  color       text CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  description text CHECK (length(description) BETWEEN 1 AND 2000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX places_external_id_key ON places (tenant_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX places_location_idx ON places USING gist (tenant_id, location);

CREATE TRIGGER places_touch BEFORE UPDATE ON places
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE places ENABLE ROW LEVEL SECURITY;
ALTER TABLE places FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON places TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON places TO gps_app;

-- migrate:down
DROP TABLE places;
