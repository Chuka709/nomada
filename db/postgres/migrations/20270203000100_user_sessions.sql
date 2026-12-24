-- Нэвтэрсэн төхөөрөмж (M09): хэрэглэгч өөрийн session-уудыг хараад, танихгүйг нь гаргана.
--
-- 1. user_sessions — session-ий эх сурвалж нь Keycloak. Энд зөвхөн түүнд байхгүй хоёр зүйл: хөтчийн нэр, цуцалсан тэмдэг.
--    Цуцалсан session-ий access token-ийг guard шууд татгалзана (эс бөгөөс дуустлаа 5 минут ажиллана).
-- 2. user_push_devices.session_id — гаргасан төхөөрөмж рүү анхааруулга үргэлжлүүлэн очихгүй.

-- migrate:up
CREATE TABLE user_sessions (
  tenant_id  uuid NOT NULL,
  user_id    uuid NOT NULL,
  session_id text NOT NULL CHECK (session_id ~ '^[A-Za-z0-9._-]{8,64}$'),
  browser    text CHECK (length(browser) BETWEEN 1 AND 40),
  os         text CHECK (length(os) BETWEEN 1 AND 40),
  mobile     boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id, user_id, session_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_sessions TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON user_sessions TO gps_app;

-- NULL: энэ өөрчлөлтөөс өмнөх бүртгэл. Хуудас дараа нээгдэхэд хөтөч өөрөө шинэчилнэ.
ALTER TABLE user_push_devices ADD COLUMN session_id text;

-- migrate:down
ALTER TABLE user_push_devices DROP COLUMN session_id;
DROP TABLE user_sessions;
