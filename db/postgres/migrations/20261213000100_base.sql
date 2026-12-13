-- Суурь: role, extension, tenant context-ийн функц (docs/15 «PostgreSQL + RLS», ADR 0005).
--
-- Role-ууд (cluster-ийн түвшинд, NOLOGIN — нууц үг/LOGIN-ийг орчин бүр тусад нь өгнө):
--   gps_app   — апп (API, worker). Хүснэгтийн эзэн биш, BYPASSRLS биш. Бүх хандалт RLS-ээр.
--   gps_relay — outbox relay. Зөвхөн outbox-ийг tenant-аас үл хамааран уншина (тусдаа policy).
-- Migration-ыг хүснэгтийн эзэн (local-д `gps`) ажиллуулна.

-- migrate:up
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_app') THEN
    CREATE ROLE gps_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_relay') THEN
    CREATE ROLE gps_relay NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

CREATE EXTENSION IF NOT EXISTS postgis;
-- GiST индексэд tenant_id (uuid)-ийг геометртэй хамт оруулахад.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE SCHEMA app;
GRANT USAGE ON SCHEMA app TO gps_app, gps_relay;

-- Одоогийн tenant. withTenant() нь transaction бүрт
--   set_config('app.tenant_id', $1, true)   (= SET LOCAL; PgBouncer transaction mode-д аюулгүй)
-- тавина. Тавиагүй бол NULL → policy ямар ч мөр зөвшөөрөхгүй (fail closed).
-- Policy-д `(select app.current_tenant_id())` гэж боож нэг удаа тооцуулна (InitPlan).
CREATE FUNCTION app.current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app.touch_updated_at() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- migrate:down
DROP FUNCTION app.touch_updated_at();
DROP FUNCTION app.current_tenant_id();
DROP SCHEMA app;
-- Extension-ийг устгахгүй: өөр объект хэрэглэж байж болно.
DROP ROLE IF EXISTS gps_relay;
DROP ROLE IF EXISTS gps_app;
