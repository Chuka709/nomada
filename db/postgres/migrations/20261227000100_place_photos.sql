-- Цэгийн зураг (M01 [P1] «Цэг: … зураг», Шат 1). Файл нь объект санд (S3, ADR-0007), энд зөвхөн бүртгэл.
-- Объектын түлхүүр: t/<tenant_id>/places/<place_id>/<id> (API-ийн photoKey) — тусад нь хадгалахгүй.

-- migrate:up
CREATE TABLE place_photos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  place_id     uuid NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes   integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, place_id) REFERENCES places (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX place_photos_place_idx ON place_photos (tenant_id, place_id, created_at, id);

ALTER TABLE place_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE place_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON place_photos TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, DELETE ON place_photos TO gps_app;

-- migrate:down
DROP TABLE place_photos;
