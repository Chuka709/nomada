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
--   * session advisory lock — pool-ын backend дээр үлдэж (DoS); transaction-ий (xact) хувилбар хэвээр.
--   * large object   — RLS-гүй; бүх tenant нэг gps_app тул хооронд нь харагдана.
-- SET/RESET командыг функцийн эрх хаадаггүй — тэдгээрийг withTenant()-ийн allowlist хаана (ADR-0008 «Хязгаар»).

DO $$
DECLARE
  f regprocedure;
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

  FOR f IN
    SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p
     WHERE p.pronamespace = 'pg_catalog'::regnamespace
       AND (p.proname IN ('pg_advisory_lock', 'pg_advisory_lock_shared',
                          'pg_try_advisory_lock', 'pg_try_advisory_lock_shared', 'loread', 'lowrite')
            OR p.proname LIKE 'lo\_%')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
