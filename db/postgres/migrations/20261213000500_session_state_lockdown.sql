-- Апп-ын role-оос session-ий төлөвийг өөрчлөх эрхийг хураана (ADR-0008).
--
--   * TEMP объект (хүснэгт нь жинхэнэ хүснэгтийг сүүдэрлэнэ) COMMIT-ийн дараа backend дээр үлдэж, PgBouncer
--     transaction mode-оор дараагийн tenant-д харагддаг → TEMPORARY-г PUBLIC-ээс хураана.
--   * set_config()-оор withTenant()-ийн дотроос app.tenant_id / role-ыг сольж болдог → EXECUTE-ийг PUBLIC-ээс
--     хураана. Зөвхөн gps_session (NOLOGIN, өөр эрхгүй) дуудна. API-ийн login:
--       GRANT gps_app     TO <login> WITH INHERIT FALSE, SET TRUE;   -- эрх зөвхөн SET LOCAL ROLE-оор
--       GRANT gps_session TO <login> WITH INHERIT TRUE,  SET FALSE;  -- set_config-ийг login байхдаа дуудна
--     (local/CI: scripts/dev/db-migrate.sh; production: Vault). API эхлэхдээ шалгана (api/src/db/login-role.ts).
--
-- SUPERUSER шаардлагатай (pg_catalog-ийн функцийн эрх). Эрх хүрэлцэхгүй бол алдаа өгч зогсоно.

-- migrate:up
DO $$
BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'ADR-0008: энэ migration-ыг superuser хэрэгжүүлнэ (одоо: %)', current_user;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_session') THEN
    CREATE ROLE gps_session NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END
$$;

REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO gps_session;

-- migrate:down
DO $$
BEGIN
  EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO PUBLIC', current_database());
END
$$;
GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO PUBLIC;
REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM gps_session;
DROP ROLE IF EXISTS gps_session;
