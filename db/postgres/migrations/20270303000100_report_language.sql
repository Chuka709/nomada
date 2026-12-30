-- M03 [P1]: тайланг захиалагчийн хэлээр гаргах (ADR-0032). Хэл нь эхлэх үед: хуваарьт тайланд хүлээн авагч бүрийнх.
-- Дарааллаар: энэ migration → `reports` процесс → API → вэб.

-- migrate:up
CREATE POLICY reports_writer_read ON tenant_flags FOR SELECT TO gps_reports_writer USING (true);
GRANT SELECT (tenant_id, flag) ON tenant_flags TO gps_reports_writer;
GRANT SELECT (key, everyone) ON app.feature_flags TO gps_reports_writer;
GRANT SELECT (language) ON users TO gps_reports_writer;

-- `languages` функцгүй байгууллагад монгол (api/src/auth/me.controller.ts-тэй ижил).
CREATE FUNCTION app.report_language(p_tenant uuid, p_id uuid, p_attempt integer) RETURNS text
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.tenant_flags f WHERE f.tenant_id = r.tenant_id AND f.flag = 'languages')
                OR EXISTS (SELECT 1 FROM app.feature_flags g WHERE g.key = 'languages' AND g.everyone)
              THEN coalesce(u.language, 'mn') ELSE 'mn' END
    FROM public.report_runs r JOIN public.users u ON u.tenant_id = r.tenant_id AND u.id = r.created_by
   WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt;
$$;
GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.report_language(uuid, uuid, integer) OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION app.report_language(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_language(uuid, uuid, integer) TO gps_reports;

-- migrate:down
DROP FUNCTION app.report_language(uuid, uuid, integer);
REVOKE SELECT (language) ON users FROM gps_reports_writer;
REVOKE SELECT (key, everyone) ON app.feature_flags FROM gps_reports_writer;
REVOKE SELECT (tenant_id, flag) ON tenant_flags FROM gps_reports_writer;
DROP POLICY reports_writer_read ON tenant_flags;
