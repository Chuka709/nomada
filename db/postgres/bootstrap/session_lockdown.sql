-- ADR-0008: апп-ын role-оос session-ий төлөвийг өөрчлөх эрхийг хураана. SUPERUSER (DBA) ажиллуулна, idempotent.
--
--   psql -X -v ON_ERROR_STOP=1 -d <сан> -f db/postgres/bootstrap/session_lockdown.sql
--
-- Сан бүрт (эрх нь сан тус бүрийнх) migration-аас ӨМНӨ нэг удаа; дахин ажиллуулахад аюулгүй. Local/CI:
-- scripts/dev/db-migrate.sh, api/test/int/global-setup.ts автоматаар ажиллуулна. Migration
-- 20261213000500_session_state_lockdown.sql нь үүнийг хийгдсэн эсэхийг л шалгадаг тул migration-ыг эзэн
-- (superuser биш) role-оор ажиллуулж болно — хүснэгтийн эзэмшил superuser руу шилжихгүй.
--
--   * TEMPORARY      — TEMP хүснэгт COMMIT-ийн дараа backend дээр үлдэж (жинхэнэ хүснэгтийг сүүдэрлэж ч чадна)
--                      PgBouncer transaction mode-оор дараагийн tenant-д харагдана.
--   * set_config()   — withTenant() доторх SELECT-ээс app.tenant_id / role-ийг сольж болно. Зөвхөн gps_session.
--   * plpgsql USAGE  — `DO` блок (доторх EXECUTE нь SET хүртэл ажиллуулна). Санг эзэмшигч (migration) хэвээр
--                      үүсгэж чадна; байгаа plpgsql функц, trigger-ийг дуудахад USAGE хэрэггүй.
--   * session advisory lock (pg_advisory_*, pg_try_advisory_*, *_xact_* биш) — pool-ын backend дээр үлдэнэ (DoS).
--   * large object (lo_*, loread, lowrite) — RLS-гүй; бүх tenant нэг gps_app тул хооронд нь харагдана.
--   * topology, tiger, tiger_data schema (postgis image суулгадаг) — PUBLIC функц олон, динамик SQL-тэй.
-- SET/RESET командыг функцийн эрх хаадаггүй — тэдгээрийг withTenant()-ийн parser хаана (ADR-0008 «Хязгаар»).

DO $$
DECLARE
  f regprocedure;
  s text;
BEGIN
  IF NOT (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'ADR-0008 bootstrap: superuser ажиллуулна (одоо: %)', current_user;
  END IF;

  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'gps_session') THEN
    CREATE ROLE gps_session;
  END IF;
  -- Role нь cluster даяар нийтлэг: урьд байсан бол атрибутыг нь заавал тогтооно.
  ALTER ROLE gps_session NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  IF EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member = 'gps_session'::regrole) THEN
    RAISE EXCEPTION 'ADR-0008 bootstrap: gps_session өөр role-ийн гишүүн байна — гараар шалгана уу';
  END IF;

  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());

  REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO gps_session;

  REVOKE USAGE ON LANGUAGE plpgsql FROM PUBLIC;
  -- Migration (санг эзэмшигч) plpgsql функц, DO ашигладаг.
  EXECUTE format('GRANT USAGE ON LANGUAGE plpgsql TO %I',
                 (SELECT datdba::regrole::text FROM pg_catalog.pg_database WHERE datname = current_database()));

  -- Нэрийн хэв маягаар — ирээдүйн PostgreSQL-д нэмэгдэх функцийг ч хамарна.
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p
     WHERE p.pronamespace = 'pg_catalog'::regnamespace
       AND ((p.proname ~ '^pg_(try_)?advisory_' AND p.proname !~ '_xact_')
            OR p.proname ~ '^lo_' OR p.proname IN ('loread', 'lowrite'))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;

  FOR s IN SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname IN ('topology', 'tiger', 'tiger_data') LOOP
    EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC', s);
  END LOOP;
END
$$;
