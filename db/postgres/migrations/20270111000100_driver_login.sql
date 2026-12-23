-- Жолоочийн аппын нэвтрэлт (ADR-0022 §1–2).
--
-- 1. users.kind: `driver` — Keycloak-ийн тусдаа realm-ийн хэрэглэгч, и-мэйлгүй байж болно. API энэ төрлийг realm-тай нь
--    тулгана: нэг realm-ийн token нөгөө төрлийн хэрэглэгч болохгүй.
-- 2. drivers.user_id — жолоочийн нэвтрэх хэрэглэгч. Нэр, ажлаас гарсан төлөв, устгалтыг trigger дагуулна: API-ийн аль ч
--    замаар жолооч архивлагдсан ч нэвтрэх эрх нь тэр transaction-д хаагдана.
-- 3. driver_app_invites — нэг удаагийн холбоос, жолоочид нэг. Санд зөвхөн SHA-256.

-- migrate:up
ALTER TABLE users ADD COLUMN kind text NOT NULL DEFAULT 'staff' CHECK (kind IN ('staff', 'driver'));
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ADD CONSTRAINT users_staff_email CHECK (kind = 'driver' OR email IS NOT NULL);

ALTER TABLE drivers
  ADD COLUMN user_id uuid,
  ADD COLUMN app_login text CHECK (app_login ~ '^[0-9a-z._-]{3,64}$'),
  -- PIN-ээ тавьсан мөч. Шинэ холбоос гаргахад NULL болно.
  ADD COLUMN app_activated_at timestamptz,
  -- Мэдээлэл цуглуулах зөвшөөрөл: танилцуулгын хувилбар, хэзээ.
  ADD COLUMN consent_version text CHECK (length(consent_version) BETWEEN 1 AND 32),
  ADD COLUMN consent_at timestamptz,
  ADD CONSTRAINT drivers_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
    ON DELETE SET NULL (user_id),
  ADD CONSTRAINT drivers_consent CHECK ((consent_version IS NULL) = (consent_at IS NULL));
CREATE UNIQUE INDEX drivers_user_key ON drivers (tenant_id, user_id) WHERE user_id IS NOT NULL;

CREATE TABLE driver_app_invites (
  tenant_id  uuid NOT NULL,
  driver_id  uuid NOT NULL,
  token_hash bytea NOT NULL CHECK (length(token_hash) = 32),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, driver_id),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, driver_id) REFERENCES drivers (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by)
);
CREATE INDEX driver_app_invites_created_by_idx ON driver_app_invites (tenant_id, created_by);
ALTER TABLE driver_app_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_app_invites FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON driver_app_invites TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON driver_app_invites TO gps_app;

CREATE FUNCTION app.tg_driver_user() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Захиалгын түүх хэрэглэгчийн мөр рүү заадаг: мөр үлдэж, хувь хүний мэдээлэл арилна.
    UPDATE public.users SET status = 'disabled', idp_subject = NULL, email = NULL, display_name = 'Устгасан жолооч'
     WHERE tenant_id = OLD.tenant_id AND id = OLD.user_id AND kind = 'driver';
    RETURN OLD;
  END IF;
  UPDATE public.users
     SET display_name = NEW.name, status = CASE WHEN NEW.status = 'archived' THEN 'disabled' ELSE status END
   WHERE tenant_id = NEW.tenant_id AND id = NEW.user_id AND kind = 'driver';
  IF NEW.status = 'archived' THEN
    DELETE FROM public.driver_app_invites WHERE tenant_id = NEW.tenant_id AND driver_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION app.tg_driver_user() FROM PUBLIC;
CREATE TRIGGER drivers_user_sync AFTER UPDATE OF name, status ON drivers
  FOR EACH ROW WHEN (NEW.user_id IS NOT NULL) EXECUTE FUNCTION app.tg_driver_user();
CREATE TRIGGER drivers_user_gone AFTER DELETE ON drivers
  FOR EACH ROW WHEN (OLD.user_id IS NOT NULL) EXECUTE FUNCTION app.tg_driver_user();

-- migrate:down
DROP TRIGGER drivers_user_gone ON drivers;
DROP TRIGGER drivers_user_sync ON drivers;
DROP FUNCTION app.tg_driver_user();
DROP TABLE driver_app_invites;
ALTER TABLE drivers DROP COLUMN user_id, DROP COLUMN app_login, DROP COLUMN app_activated_at,
  DROP COLUMN consent_version, DROP COLUMN consent_at;
-- Түүх нь заасан мөрийг устгаж болохгүй: и-мэйлгүйд хүчингүй хаяг тавина (`.invalid` хэзээ ч хүргэгдэхгүй).
UPDATE users SET email = id::text || '@driver.invalid', status = 'disabled' WHERE kind = 'driver' AND email IS NULL;
ALTER TABLE users DROP CONSTRAINT users_staff_email;
ALTER TABLE users ALTER COLUMN email SET NOT NULL;
ALTER TABLE users DROP COLUMN kind;
