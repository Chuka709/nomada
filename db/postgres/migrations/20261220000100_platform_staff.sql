-- Платформын ажилтан (ADR-0016 1/4): `platform` schema, ажилтны бүртгэл, зөвхөн нэмэгддэг аудит.
--
-- Role-ууд (NOLOGIN; login-ийг орчин бүр тусад нь өгнө — local: db-migrate.sh `gps_admin_api`):
--   gps_platform       — админ API-ийн login үүний гишүүн (INHERIT). Хүснэгтэд ШУУД эрхгүй — зөвхөн `platform`
--                        schema-ийн зөвшөөрөгдсөн SECURITY DEFINER функцуудыг дуудна. BYPASSRLS-гүй.
--   gps_platform_owner — эдгээр функцийн эзэн. Хэн ч энэ role-оор нэвтрэхгүй. Эрх нь функц бүрийн хэрэгцээгээр
--                        (энэ migration-д: staff-ийг унших, audit_log-д нэмэх).
-- Харилцагчийн `gps_app` нь `platform` schema-д USAGE-гүй (api/src/db/login-role.ts-ийн шалгалт хэвээр).
--
-- `platform` хүснэгтүүд tenant-гүй тул RLS-гүй — хамгаалалт нь schema/хүснэгтийн эрх ба функц.

-- migrate:up
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_platform') THEN
    CREATE ROLE gps_platform NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_platform_owner') THEN
    CREATE ROLE gps_platform_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  -- Функцийн эзнийг солихын тулд (20261219000100-тэй адил). INHERIT FALSE — эрхийг нь өвлөхгүй.
  IF NOT pg_has_role(current_user, 'gps_platform_owner', 'SET') THEN
    EXECUTE format('GRANT gps_platform_owner TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  END IF;
END
$$;

CREATE SCHEMA platform;
REVOKE ALL ON SCHEMA platform FROM PUBLIC;
GRANT USAGE ON SCHEMA platform TO gps_platform, gps_platform_owner;

-- docs/07: платформын дотоод үүргүүд. Эрхийн жагсаалт нь кодонд (api/src/admin/staff-roles.ts).
CREATE TYPE platform.staff_role AS ENUM ('super_admin', 'support', 'finance', 'installer');

CREATE TABLE platform.staff (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- `nomada-staff` realm-ийн хэрэглэгчийн ID (`sub`). Харилцагчийн realm-ийн ID энд хэзээ ч орохгүй.
  idp_subject  text NOT NULL UNIQUE CHECK (length(idp_subject) BETWEEN 1 AND 255),
  email        text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  role         platform.staff_role NOT NULL,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Админ үйлдэл бүр (docs/05 «Audit log»: хэн, хэзээ, юуг, өмнөх/дараах утга). Зөвхөн INSERT — UPDATE, DELETE,
-- TRUNCATE-ийг trigger эзэнд ч хориглоно. Object Lock руу экспорт — Шат 1-ийн «Аюулгүй байдал» мөр.
CREATE TABLE platform.audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  staff_id    uuid NOT NULL REFERENCES platform.staff (id),
  action      text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_.]{0,63}$'),
  tenant_id   uuid,
  object_type text CHECK (length(object_type) <= 64),
  object_id   text CHECK (length(object_id) <= 255),
  reason      text CHECK (length(reason) <= 1000),
  before      jsonb,
  after       jsonb
);
CREATE INDEX audit_log_at ON platform.audit_log (at);
CREATE INDEX audit_log_staff ON platform.audit_log (staff_id, at);
CREATE INDEX audit_log_tenant ON platform.audit_log (tenant_id, at) WHERE tenant_id IS NOT NULL;

CREATE FUNCTION platform.tg_audit_append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'platform.audit_log: зөвхөн INSERT (%)', TG_OP USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON platform.audit_log
  FOR EACH ROW EXECUTE FUNCTION platform.tg_audit_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON platform.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION platform.tg_audit_append_only();

GRANT SELECT ON platform.staff TO gps_platform_owner;
-- RETURNING id-д тухайн баганыг унших эрх хэрэгтэй; бусад баганыг (аудитын агуулга) уншихгүй.
GRANT INSERT, SELECT (id) ON platform.audit_log TO gps_platform_owner;
GRANT USAGE ON SEQUENCE platform.audit_log_id_seq TO gps_platform_owner;

-- Админ API-ийн guard: token-ийн `sub` → идэвхтэй ажилтан. Олдохгүй/идэвхгүй бол хоосон.
CREATE FUNCTION platform.staff_by_subject(p_subject text)
  RETURNS TABLE (id uuid, email text, display_name text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.id, s.email, s.display_name, s.role::text
    FROM platform.staff s
   WHERE s.idp_subject = p_subject AND s.status = 'active'
$$;

-- Аудитын мөр нэмэх — дараагийн админ функцууд дотроо дууддаг (нэг transaction). gps_platform шууд дуудахгүй:
-- үйлдэл бүр өөрийн функцээр, аудит нь тэр функцийн хэсэг.
CREATE FUNCTION platform.audit(p_staff_id uuid, p_action text, p_tenant_id uuid, p_object_type text,
                               p_object_id text, p_reason text, p_before jsonb, p_after jsonb)
  RETURNS bigint
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO platform.audit_log (staff_id, action, tenant_id, object_type, object_id, reason, before, after)
  VALUES (p_staff_id, p_action, p_tenant_id, p_object_type, p_object_id, p_reason, p_before, p_after)
  RETURNING id
$$;

ALTER FUNCTION platform.staff_by_subject(text) OWNER TO gps_platform_owner;
ALTER FUNCTION platform.audit(uuid, text, uuid, text, text, text, jsonb, jsonb) OWNER TO gps_platform_owner;
REVOKE EXECUTE ON FUNCTION platform.staff_by_subject(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION platform.audit(uuid, text, uuid, text, text, text, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION platform.tg_audit_append_only() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.staff_by_subject(text) TO gps_platform;

-- migrate:down
DROP SCHEMA platform CASCADE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_platform') THEN
    DROP ROLE gps_platform;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_platform_owner') THEN
    EXECUTE format('REVOKE gps_platform_owner FROM %I', current_user);
    DROP ROLE gps_platform_owner;
  END IF;
END
$$;
