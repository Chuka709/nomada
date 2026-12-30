-- M09 [P1]: хэмжих нэгж (ADR-0035) — хүн бүрийн сонголт. Сан, API км, литрээр хэвээр; зөвхөн харуулахдаа хөрвүүлнэ.
-- Дарааллаар: энэ migration → `reports`, `notify` процесс, API → вэб.

-- migrate:up
ALTER TABLE users
  ADD COLUMN distance_unit text NOT NULL DEFAULT 'km' CONSTRAINT users_distance_unit_check CHECK (distance_unit IN ('km', 'mi')),
  ADD COLUMN volume_unit text NOT NULL DEFAULT 'l' CONSTRAINT users_volume_unit_check CHECK (volume_unit IN ('l', 'gal'));
GRANT SELECT (distance_unit, volume_unit) ON users TO gps_reports_writer, gps_notify_writer;

-- Захиалагчийнх, эхлэх үед (app.report_language-тэй ижил).
CREATE FUNCTION app.report_measures(p_tenant uuid, p_id uuid, p_attempt integer) RETURNS jsonb
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT jsonb_build_object('distance', u.distance_unit, 'volume', u.volume_unit)
    FROM public.report_runs r JOIN public.users u ON u.tenant_id = r.tenant_id AND u.id = r.created_by
   WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt;
$$;
GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.report_measures(uuid, uuid, integer) OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION app.report_measures(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_measures(uuid, uuid, integer) TO gps_reports;

-- Хүлээн авагчийнх, илгээх мөчид. Хүнгүй хүлээн авагчид (webhook) NULL: метрээр.
-- VOLATILE: claim_notifications()-ийн яг энэ асуулгад олгосон message_id-г харах ёстой (app.mail_language-тэй ижил).
CREATE FUNCTION app.alert_measures(p_tenant uuid, p_message uuid) RETURNS jsonb
  LANGUAGE sql VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT jsonb_build_object('distance', u.distance_unit, 'volume', u.volume_unit)
    FROM public.alert_deliveries d JOIN public.users u ON u.tenant_id = d.tenant_id AND u.id = d.user_id
   WHERE d.status = 'pending' AND d.message_id = p_message AND d.tenant_id = p_tenant LIMIT 1;
$$;
GRANT CREATE ON SCHEMA app TO gps_notify_writer;
ALTER FUNCTION app.alert_measures(uuid, uuid) OWNER TO gps_notify_writer;
REVOKE CREATE ON SCHEMA app FROM gps_notify_writer;
REVOKE EXECUTE ON FUNCTION app.alert_measures(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.alert_measures(uuid, uuid) TO gps_notify;

-- migrate:down
DROP FUNCTION app.alert_measures(uuid, uuid);
DROP FUNCTION app.report_measures(uuid, uuid, integer);
ALTER TABLE users DROP COLUMN distance_unit, DROP COLUMN volume_unit;
