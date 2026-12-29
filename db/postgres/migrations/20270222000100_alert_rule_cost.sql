-- M02: дүрмийн ачаалал ба байгууллагын хязгаар. Ачаалал = асаалттай дүрэм бүрийн машин × жин; stream машины бичлэг бүрд
-- яг энэ хэмжээний шалгалт хийж, төлөвийг нь дахин бичдэг. Жин нь 1, геозонтой бол 100 геозон тутамд 1 нэмэгдэнэ.
-- Дарааллаар: энэ migration → API, админ API → вэб, админ вэб. Stream-ийг хэзээ ч шинэчилж болно.

-- migrate:up
ALTER TABLE tenants ADD COLUMN rule_cost_limit integer CHECK (rule_cost_limit BETWEEN 0 AND 10000000);
COMMENT ON COLUMN tenants.rule_cost_limit IS 'Манай ажилтны тогтоосон дүрмийн ачааллын хязгаар; NULL — машины тооноос (app.alert_rule_limit)';

-- Дуудагчийн эрхээр: апп-д RLS үйлчилнэ. Унтраалттай дүрмийн ачаалал нь асаавал болох хэмжээ.
CREATE FUNCTION app.alert_rule_costs(p_tenant uuid)
  RETURNS TABLE (rule_id uuid, enabled boolean, cost bigint)
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH RECURSIVE live AS MATERIALIZED (
    SELECT u.id FROM public.units u WHERE u.tenant_id = p_tenant AND u.status <> 'deleted'
  ), scopes AS MATERIALIZED (
    -- Ижил хүрээтэй дүрмүүдийн машиныг нэг л удаа тоолно: 20 мянган машин × 200 дүрэмд 3 секунд болдог байсан.
    SELECT r.id AS rule_id,
           coalesce((SELECT array_agg(g.group_id ORDER BY g.group_id) FROM public.alert_rule_unit_groups g
                      WHERE g.tenant_id = p_tenant AND g.rule_id = r.id), '{}') AS groups,
           coalesce((SELECT array_agg(x.unit_id ORDER BY x.unit_id) FROM public.alert_rule_units x
                      WHERE x.tenant_id = p_tenant AND x.rule_id = r.id), '{}') AS units
      FROM public.alert_rules r WHERE r.tenant_id = p_tenant AND r.archived_at IS NULL AND NOT r.all_units
  ), uniq AS MATERIALIZED (
    SELECT DISTINCT s.groups, s.units FROM scopes s
  ), grp AS (
    SELECT q.groups, q.units, g.id FROM uniq q, unnest(q.groups) g(id)
    UNION
    SELECT p.groups, p.units, c.id FROM grp p JOIN public.unit_groups c ON c.tenant_id = p_tenant AND c.parent_id = p.id
  ), counted AS (
    SELECT s.groups, s.units, count(*) AS n FROM (
      SELECT q.groups, q.units, x.id FROM uniq q, unnest(q.units) x(id)
      UNION
      SELECT p.groups, p.units, m.unit_id FROM grp p
        JOIN public.unit_group_members m ON m.tenant_id = p_tenant AND m.group_id = p.id) s
      JOIN live ON live.id = s.id
     GROUP BY s.groups, s.units
  ), scoped AS (
    SELECT s.rule_id, c.n FROM scopes s JOIN counted c ON c.groups = s.groups AND c.units = s.units
  ), zones AS (
    SELECT z.rule_id, count(*) AS n FROM (
      SELECT x.rule_id, x.geofence_id FROM public.alert_rule_geofences x WHERE x.tenant_id = p_tenant
      UNION
      SELECT x.rule_id, m.geofence_id FROM public.alert_rule_geofence_groups x
        JOIN public.geofence_group_members m ON m.tenant_id = p_tenant AND m.group_id = x.group_id
       WHERE x.tenant_id = p_tenant) z
     GROUP BY z.rule_id
  )
  SELECT r.id, r.enabled,
         CASE WHEN r.all_units THEN (SELECT count(*) FROM live) ELSE coalesce(s.n, 0) END * (1 + (coalesce(z.n, 0) + 99) / 100)
    FROM public.alert_rules r LEFT JOIN scoped s ON s.rule_id = r.id LEFT JOIN zones z ON z.rule_id = r.id
   WHERE r.tenant_id = p_tenant AND r.archived_at IS NULL;
$$;

-- Машин бүрд дунджаар 20 дүрэм; цөөн машинтай байгууллагад 1000-аас доошгүй.
CREATE FUNCTION app.alert_rule_limit(p_tenant uuid) RETURNS integer
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(t.rule_cost_limit, greatest(1000, 20 * (
           SELECT count(*)::integer FROM public.units u WHERE u.tenant_id = t.id AND u.status <> 'deleted')))
    FROM public.tenants t WHERE t.id = p_tenant;
$$;
REVOKE EXECUTE ON FUNCTION app.alert_rule_costs(uuid), app.alert_rule_limit(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.alert_rule_costs(uuid), app.alert_rule_limit(uuid) TO gps_app, gps_alert_writer;

-- Админд: дүрмийн агуулга биш, зөвхөн нийлбэр.
CREATE FUNCTION app.alert_rule_load(p_tenant uuid)
  RETURNS TABLE (cost bigint, cost_limit integer, custom boolean, rules integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce((SELECT sum(c.cost) FROM app.alert_rule_costs(p_tenant) c WHERE c.enabled), 0)::bigint,
         app.alert_rule_limit(p_tenant), t.rule_cost_limit IS NOT NULL,
         (SELECT count(*)::integer FROM public.alert_rules r WHERE r.tenant_id = p_tenant AND r.enabled AND r.archived_at IS NULL)
    FROM public.tenants t WHERE t.id = p_tenant;
$$;
REVOKE EXECUTE ON FUNCTION app.alert_rule_load(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.alert_rule_load(uuid) TO gps_platform_owner;

GRANT SELECT ON alert_rule_units, alert_rule_unit_groups, alert_rule_geofences, alert_rule_geofence_groups TO gps_alert_writer;
CREATE POLICY alert_writer_read ON alert_rule_units FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON alert_rule_unit_groups FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON alert_rule_geofences FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON alert_rule_geofence_groups FOR SELECT TO gps_alert_writer USING (true);
GRANT SELECT (all_units) ON alert_rules TO gps_alert_writer;
GRANT SELECT (rule_cost_limit) ON tenants TO gps_alert_writer;
GRANT UPDATE (rule_cost_limit) ON tenants TO gps_platform_owner;

CREATE FUNCTION platform.tenant_rule_load(p_staff uuid, p_tenant uuid)
  RETURNS TABLE (cost bigint, cost_limit integer, custom boolean, rules integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support', 'finance']) THEN
    RAISE EXCEPTION 'tenant_rule_load: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT l.cost, l.cost_limit, l.custom, l.rules FROM app.alert_rule_load(p_tenant) l;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_rule_load: харилцагч олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
END $$;

-- p_limit NULL: машины тооноос тооцдог үндсэн хязгаар руу буцаана.
CREATE FUNCTION platform.set_tenant_rule_limit(p_staff uuid, p_tenant uuid, p_limit integer, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_old integer;
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'finance']) THEN
    RAISE EXCEPTION 'set_tenant_rule_limit: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'set_tenant_rule_limit: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
  SELECT t.rule_cost_limit INTO v_old FROM public.tenants t WHERE t.id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'set_tenant_rule_limit: харилцагч олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  IF v_old IS NOT DISTINCT FROM p_limit THEN
    RETURN;
  END IF;
  UPDATE public.tenants t SET rule_cost_limit = p_limit WHERE t.id = p_tenant;
  PERFORM platform.audit(p_staff, 'tenant.rule_limit', p_tenant, 'tenant', p_tenant::text, btrim(p_reason),
                         jsonb_build_object('rule_cost_limit', v_old), jsonb_build_object('rule_cost_limit', p_limit));
END $$;
REVOKE EXECUTE ON FUNCTION platform.tenant_rule_load(uuid, uuid), platform.set_tenant_rule_limit(uuid, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.tenant_rule_load(uuid, uuid), platform.set_tenant_rule_limit(uuid, uuid, integer, text) TO gps_platform;

GRANT CREATE ON SCHEMA app TO gps_alert_writer;
ALTER FUNCTION app.alert_rule_load(uuid) OWNER TO gps_alert_writer;
REVOKE CREATE ON SCHEMA app FROM gps_alert_writer;
GRANT CREATE ON SCHEMA platform TO gps_platform_owner;
ALTER FUNCTION platform.tenant_rule_load(uuid, uuid) OWNER TO gps_platform_owner;
ALTER FUNCTION platform.set_tenant_rule_limit(uuid, uuid, integer, text) OWNER TO gps_platform_owner;
REVOKE CREATE ON SCHEMA platform FROM gps_platform_owner;

-- migrate:down
DROP FUNCTION platform.set_tenant_rule_limit(uuid, uuid, integer, text);
DROP FUNCTION platform.tenant_rule_load(uuid, uuid);
DROP FUNCTION app.alert_rule_load(uuid);
DROP FUNCTION app.alert_rule_limit(uuid);
DROP FUNCTION app.alert_rule_costs(uuid);
REVOKE SELECT (all_units) ON alert_rules FROM gps_alert_writer;
DROP POLICY alert_writer_read ON alert_rule_geofence_groups;
DROP POLICY alert_writer_read ON alert_rule_geofences;
DROP POLICY alert_writer_read ON alert_rule_unit_groups;
DROP POLICY alert_writer_read ON alert_rule_units;
REVOKE SELECT ON alert_rule_units, alert_rule_unit_groups, alert_rule_geofences, alert_rule_geofence_groups FROM gps_alert_writer;
ALTER TABLE tenants DROP COLUMN rule_cost_limit;
