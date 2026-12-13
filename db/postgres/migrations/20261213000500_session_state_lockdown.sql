-- ADR-0008: session-ий төлөвийн хаалт хийгдсэн эсэхийг ШАЛГАНА (эрхийг өөрчлөхгүй).
--
-- Эрхийг db/postgres/bootstrap/session_lockdown.sql (superuser, DBA) өгдөг. Энэ migration нь хаалтгүй санд
-- цааш migration хийхээс (мөн API-г ажиллуулахаас) сэргийлнэ: хийгдээгүй бол алдаа өгч зогсоно. Эзэн
-- (superuser биш) role-оор ажиллана. API нь эхлэхдээ ч шалгадаг (api/src/db/login-role.ts).

-- migrate:up
DO $$
DECLARE
  problems text[] := '{}';
  leaked text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles
                  WHERE rolname = 'gps_session' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls) THEN
    problems := problems || 'gps_session role алга эсвэл LOGIN/SUPERUSER/BYPASSRLS'::text;
  END IF;
  IF has_database_privilege('public', current_database(), 'TEMP') THEN
    problems := problems || 'PUBLIC TEMP эрхтэй'::text;
  END IF;
  IF has_function_privilege('public', 'pg_catalog.set_config(text, text, boolean)', 'EXECUTE') THEN
    problems := problems || 'PUBLIC set_config дуудах эрхтэй'::text;
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO leaked
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'pg_catalog'::regnamespace
     AND (p.proname IN ('pg_advisory_lock', 'pg_advisory_lock_shared',
                        'pg_try_advisory_lock', 'pg_try_advisory_lock_shared', 'loread', 'lowrite')
          OR p.proname LIKE 'lo\_%')
     AND has_function_privilege('public', p.oid, 'EXECUTE');
  IF leaked IS NOT NULL THEN
    problems := problems || ('PUBLIC дуудах эрхтэй: ' || leaked);
  END IF;

  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION 'ADR-0008: session-ий хаалт хийгдээгүй (%). DBA superuser-ээр ажиллуулна: psql -X -v ON_ERROR_STOP=1 -d % -f db/postgres/bootstrap/session_lockdown.sql',
      array_to_string(problems, '; '), current_database();
  END IF;
END
$$;

-- migrate:down
-- Шалгалт л тул буцаах зүйлгүй. Эрхийг буцаах нь (хуучин ACL-ийг мэдэхгүй тул) DBA-ийн гарын ажил — ADR-0008.
SELECT 1;
