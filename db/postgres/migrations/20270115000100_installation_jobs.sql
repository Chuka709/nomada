-- Суурилуулалтын ажил, суурилуулагчийн нэвтрэлт (ADR-0023 §1–2).
--
-- 1. installation_jobs, installation_job_units, installation_invites — байгууллагын хүснэгт, RLS.
-- 2. app.installers — байгууллагагүй: нэг хүн олон байгууллагад ажиллана. `gps_app` шууд хандахгүй, зөвхөн доорх функцээр.
--    Байгууллага дамнасан унших, салгах үйлдэл бүгд `gps_installer_owner` эзэнтэй SECURITY DEFINER функцэд.
-- 3. PIN шинэчлэхэд (`reset_pin` холбоос) бусад байгууллагын нээлттэй ажил бүртгэлээс салж, `idp_subject` солигдоно:
--    хуучин token тэр мөчид хүчингүй, нэг байгууллагын менежер нөгөөгийн ажилд хүрэхгүй.

-- migrate:up
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_installer_owner') THEN
    CREATE ROLE gps_installer_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT pg_has_role(current_user, 'gps_installer_owner', 'SET') THEN
    EXECUTE format('GRANT gps_installer_owner TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  END IF;
END $$;

CREATE TABLE app.installers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Утасны дугаар: 976-гүй, зөвхөн цифр.
  login           text NOT NULL UNIQUE CHECK (login ~ '^[0-9]{6,15}$'),
  -- NULL — PIN тавиагүй, эсвэл шинэчлэгдэж байна: нэвтэрч чадахгүй.
  idp_subject     text UNIQUE CHECK (length(idp_subject) BETWEEN 1 AND 255),
  activated_at    timestamptz,
  consent_version text CHECK (length(consent_version) BETWEEN 1 AND 32),
  consent_at      timestamptz,
  -- PIN тавьж буй хүсэлт. Хоёр холбоос зэрэг ажиллахад нэг нь л бүртгэлийг үүсгэнэ.
  claim           uuid,
  claimed_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((consent_version IS NULL) = (consent_at IS NULL)),
  CHECK ((claim IS NULL) = (claimed_at IS NULL))
);
REVOKE ALL ON app.installers FROM PUBLIC;

CREATE TABLE installation_jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  installer_name  text NOT NULL CHECK (length(installer_name) BETWEEN 1 AND 100),
  installer_login text NOT NULL CHECK (installer_login ~ '^[0-9]{6,15}$'),
  -- Суурилуулагч холбоосоор хүлээн авсны дараа.
  installer_id    uuid REFERENCES app.installers (id) ON DELETE SET NULL,
  accepted_at     timestamptz,
  -- PIN-ээ өөр газар шинэчилсэн тул салсан: шинэ холбоос хэрэгтэй.
  detached_at     timestamptz,
  note            text CHECK (length(note) BETWEEN 1 AND 1000),
  new_unit_limit  integer NOT NULL DEFAULT 0 CHECK (new_unit_limit BETWEEN 0 AND 100),
  expires_at      timestamptz NOT NULL,
  closed_at       timestamptz,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by),
  CHECK ((status = 'open') = (closed_at IS NULL)),
  CHECK (installer_id IS NULL OR accepted_at IS NOT NULL)
);
CREATE INDEX installation_jobs_list_idx ON installation_jobs (tenant_id, created_at DESC, id DESC);
CREATE INDEX installation_jobs_installer_idx ON installation_jobs (installer_id) WHERE status = 'open';
CREATE INDEX installation_jobs_created_by_idx ON installation_jobs (tenant_id, created_by);

CREATE TABLE installation_job_units (
  tenant_id uuid NOT NULL,
  job_id    uuid NOT NULL,
  unit_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, job_id, unit_id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES installation_jobs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX installation_job_units_unit_idx ON installation_job_units (tenant_id, unit_id);

-- Гаргасан холбоос бүр үлдэнэ: хэн, хэзээ PIN шинэчлэх холбоос гаргасны бүртгэл, хязгаарын тооллого.
CREATE TABLE installation_invites (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  job_id     uuid NOT NULL,
  token_hash bytea NOT NULL CHECK (length(token_hash) = 32),
  reset_pin  boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  revoked_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, job_id) REFERENCES installation_jobs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by)
);
CREATE UNIQUE INDEX installation_invites_live_key ON installation_invites (tenant_id, job_id)
  WHERE used_at IS NULL AND revoked_at IS NULL;
CREATE INDEX installation_invites_job_idx ON installation_invites (tenant_id, job_id, created_at DESC);
CREATE INDEX installation_invites_created_by_idx ON installation_invites (tenant_id, created_by);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['installation_jobs', 'installation_job_units', 'installation_invites'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO gps_app
      USING (tenant_id = (SELECT app.current_tenant_id())) WITH CHECK (tenant_id = (SELECT app.current_tenant_id()))', t);
  END LOOP;
END $$;
-- Хэн хүлээн авсныг (`installer_id`) зөвхөн доорх функцүүд бичнэ.
GRANT SELECT, INSERT (id, tenant_id, installer_name, installer_login, note, new_unit_limit, expires_at, created_by),
  UPDATE (status, closed_at, expires_at) ON installation_jobs TO gps_app;
GRANT SELECT, INSERT, DELETE ON installation_job_units TO gps_app;
GRANT SELECT, INSERT, UPDATE (revoked_at) ON installation_invites TO gps_app;

CREATE POLICY installer_owner_read ON tenants FOR SELECT TO gps_installer_owner USING (true);
CREATE POLICY installer_owner_all ON installation_jobs TO gps_installer_owner USING (true) WITH CHECK (true);
CREATE POLICY installer_owner_all ON installation_invites TO gps_installer_owner USING (true) WITH CHECK (true);
GRANT USAGE ON SCHEMA app TO gps_installer_owner;
GRANT EXECUTE ON FUNCTION app.current_tenant_id() TO gps_installer_owner;
GRANT SELECT (id, status) ON tenants TO gps_installer_owner;
GRANT SELECT, UPDATE (installer_id, accepted_at, detached_at) ON installation_jobs TO gps_installer_owner;
GRANT SELECT, UPDATE (used_at) ON installation_invites TO gps_installer_owner;
GRANT SELECT, INSERT, UPDATE ON app.installers TO gps_installer_owner;

-- Token-ийн `sub` → бүртгэл. Мөргүй бол нэвтрэх эрхгүй.
CREATE FUNCTION app.installer_by_subject(p_subject text)
  RETURNS TABLE (id uuid, login text, consent_version text, consent_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT i.id, i.login, i.consent_version, i.consent_at FROM app.installers i WHERE i.idp_subject = p_subject
$$;

-- Нээлттэй ажлууд, бүх байгууллагаас. Дэлгэрэнгүйг API тухайн байгууллагын withTenant()-аар уншина.
CREATE FUNCTION app.installer_jobs(p_installer uuid) RETURNS TABLE (tenant_id uuid, job_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT j.tenant_id, j.id
    FROM public.installation_jobs j JOIN public.tenants t ON t.id = j.tenant_id AND t.status = 'active'
   WHERE j.installer_id = p_installer AND j.status = 'open' AND j.expires_at > now()
   ORDER BY j.expires_at, j.id
   LIMIT 200
$$;

-- Давтан илгээхэд анхны цаг үлдэнэ.
CREATE FUNCTION app.installer_consent(p_installer uuid, p_version text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE app.installers SET consent_version = p_version, consent_at = now()
   WHERE id = p_installer AND consent_version IS DISTINCT FROM p_version
$$;

-- Хүчинтэй холбоос: түгжээд буцаана. Байгууллага нь transaction-ийнх.
CREATE FUNCTION app.lock_installation_invite(p_hash bytea)
  RETURNS TABLE (invite_id uuid, job_id uuid, login text, reset_pin boolean)
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT i.id, j.id, j.installer_login, i.reset_pin
    FROM public.installation_invites i
    JOIN public.installation_jobs j ON j.tenant_id = i.tenant_id AND j.id = i.job_id
   WHERE i.tenant_id = app.current_tenant_id() AND i.token_hash = p_hash
     AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
     AND j.status = 'open' AND j.expires_at > now()
     FOR UPDATE OF j, i
$$;

-- Холбоос нээсэн хүнд ямар дэлгэц харуулах вэ. Хүчингүй бол NULL.
CREATE FUNCTION app.installation_invite_mode(p_hash bytea) RETURNS text
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN l.reset_pin OR NOT EXISTS (
                SELECT 1 FROM app.installers n WHERE n.login = l.login AND n.idp_subject IS NOT NULL)
              THEN 'set_pin' ELSE 'sign_in' END
    FROM app.lock_installation_invite(p_hash) l
$$;

-- PIN тавихын эхлэл: холбоосыг эзэмшиж, хуучин нэвтрэлтийг хаана. Үүний дараа API Keycloak-д бүртгэлийг үүсгэнэ.
--   ok | gone | sign_in (бүртгэлтэй, өөрийн PIN-ээр нэвтэрнэ) | busy (яг одоо өөр холбоосоор тавьж байна)
CREATE FUNCTION app.begin_installer(p_hash bytea, p_claim uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  l record;
  n app.installers%ROWTYPE;
BEGIN
  SELECT * INTO l FROM app.lock_installation_invite(p_hash);
  IF NOT FOUND THEN RETURN 'gone'; END IF;
  INSERT INTO app.installers (login) VALUES (l.login) ON CONFLICT (login) DO NOTHING;
  SELECT * INTO n FROM app.installers i WHERE i.login = l.login FOR UPDATE;
  IF n.idp_subject IS NOT NULL AND NOT l.reset_pin THEN RETURN 'sign_in'; END IF;
  -- Keycloak-ийн дуудлагууд нийт 10 секундээс бага: 30 секундын дараа эзэнгүй үлдсэн гэж үзнэ.
  IF n.claimed_at > now() - interval '30 seconds' THEN RETURN 'busy'; END IF;
  -- Бүртгэл эзэнгүй болох мөчид салгана (төгсгөлд биш): дундаа тасарвал дараагийн байгууллагын холбоос PIN тавиулж,
  -- үлдсэн ажлуудыг нь харуулах байсан.
  UPDATE app.installers SET claim = p_claim, claimed_at = now(), idp_subject = NULL, activated_at = NULL WHERE id = n.id;
  UPDATE public.installation_jobs
     SET installer_id = NULL, detached_at = now()
   WHERE installer_id = n.id AND status = 'open' AND tenant_id <> app.current_tenant_id();
  UPDATE public.installation_invites SET used_at = now() WHERE id = l.invite_id;
  RETURN 'ok';
END $$;

-- PIN тавихын төгсгөл. `p_subject` NULL — Keycloak бүтэлгүйтсэн: холбоос дахин ашиглагдана.
-- false — энэ хооронд ажил цуцлагдсан, холбоос солигдсон: API үүсгэсэн бүртгэлээ устгана.
CREATE FUNCTION app.finish_installer(p_hash bytea, p_claim uuid, p_subject text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  l record;
  v_id uuid;
BEGIN
  SELECT i.id AS invite_id, i.revoked_at, j.id AS job_id, j.installer_login, j.status, j.expires_at > now() AS live
    INTO l
    FROM public.installation_invites i
    JOIN public.installation_jobs j ON j.tenant_id = i.tenant_id AND j.id = i.job_id
   WHERE i.tenant_id = app.current_tenant_id() AND i.token_hash = p_hash
     FOR UPDATE OF j, i;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT n.id INTO v_id FROM app.installers n WHERE n.login = l.installer_login AND n.claim = p_claim FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE app.installers SET claim = NULL, claimed_at = NULL WHERE id = v_id;
  IF p_subject IS NULL THEN
    -- Энэ хооронд шинэ холбоос гарсан бол хуучныг сэргээхгүй.
    UPDATE public.installation_invites i SET used_at = NULL WHERE i.id = l.invite_id AND i.revoked_at IS NULL;
    RETURN false;
  END IF;
  IF l.revoked_at IS NOT NULL OR l.status <> 'open' OR NOT l.live THEN RETURN false; END IF;
  UPDATE app.installers SET idp_subject = p_subject, activated_at = now() WHERE id = v_id;
  UPDATE public.installation_jobs SET installer_id = v_id, accepted_at = now(), detached_at = NULL WHERE id = l.job_id;
  RETURN true;
END $$;

-- Нэвтэрсэн суурилуулагч шинэ ажлаа холбоосоор хүлээн авна: ok | gone | other_phone (холбоос үлдэнэ).
CREATE FUNCTION app.accept_installation(p_hash bytea, p_installer uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app.lock_installation_invite(p_hash);
  IF NOT FOUND THEN RETURN 'gone'; END IF;
  -- PIN яг одоо шинэчлэгдэж байвал дуусахыг хүлээнэ; дараа нь `idp_subject` хоосон байх тул татгалзана.
  PERFORM 1 FROM app.installers n
    WHERE n.id = p_installer AND n.login = l.login AND n.idp_subject IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'other_phone'; END IF;
  UPDATE public.installation_invites SET used_at = now() WHERE id = l.invite_id;
  UPDATE public.installation_jobs SET installer_id = p_installer, accepted_at = now(), detached_at = NULL WHERE id = l.job_id;
  RETURN 'ok';
END $$;

GRANT CREATE ON SCHEMA app TO gps_installer_owner;
ALTER FUNCTION app.installer_by_subject(text) OWNER TO gps_installer_owner;
ALTER FUNCTION app.installer_jobs(uuid) OWNER TO gps_installer_owner;
ALTER FUNCTION app.installer_consent(uuid, text) OWNER TO gps_installer_owner;
ALTER FUNCTION app.lock_installation_invite(bytea) OWNER TO gps_installer_owner;
ALTER FUNCTION app.installation_invite_mode(bytea) OWNER TO gps_installer_owner;
ALTER FUNCTION app.begin_installer(bytea, uuid) OWNER TO gps_installer_owner;
ALTER FUNCTION app.finish_installer(bytea, uuid, text) OWNER TO gps_installer_owner;
ALTER FUNCTION app.accept_installation(bytea, uuid) OWNER TO gps_installer_owner;
REVOKE CREATE ON SCHEMA app FROM gps_installer_owner;
SET LOCAL ROLE gps_installer_owner;
REVOKE EXECUTE ON FUNCTION app.installer_by_subject(text), app.installer_jobs(uuid), app.installer_consent(uuid, text),
  app.lock_installation_invite(bytea), app.installation_invite_mode(bytea), app.begin_installer(bytea, uuid),
  app.finish_installer(bytea, uuid, text), app.accept_installation(bytea, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.installer_by_subject(text), app.installer_jobs(uuid), app.installer_consent(uuid, text),
  app.installation_invite_mode(bytea), app.begin_installer(bytea, uuid),
  app.finish_installer(bytea, uuid, text), app.accept_installation(bytea, uuid) TO gps_app;
RESET ROLE;

-- migrate:down
DROP FUNCTION app.accept_installation(bytea, uuid);
DROP FUNCTION app.finish_installer(bytea, uuid, text);
DROP FUNCTION app.begin_installer(bytea, uuid);
DROP FUNCTION app.installation_invite_mode(bytea);
DROP FUNCTION app.lock_installation_invite(bytea);
DROP FUNCTION app.installer_consent(uuid, text);
DROP FUNCTION app.installer_jobs(uuid);
DROP FUNCTION app.installer_by_subject(text);
DROP TABLE installation_invites;
DROP TABLE installation_job_units;
DROP TABLE installation_jobs;
DROP TABLE app.installers;
DROP POLICY installer_owner_read ON tenants;
REVOKE ALL (id, status) ON tenants FROM gps_installer_owner;
REVOKE EXECUTE ON FUNCTION app.current_tenant_id() FROM gps_installer_owner;
REVOKE USAGE ON SCHEMA app FROM gps_installer_owner;
DROP ROLE IF EXISTS gps_installer_owner;
