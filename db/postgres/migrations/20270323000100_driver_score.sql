-- migrate:up
-- «Жолоодлогын үнэлгээ» тайлан (M04, ADR-0055).

-- `report_assignments` + жолоочийн id: ижил нэртэй хоёр хүн нийлэхгүй. Хуучин функцийг өмнөх хувилбарын код дуудна.
CREATE FUNCTION app.report_shifts(p_tenant uuid, p_id uuid, p_attempt integer, p_unit uuid, p_from timestamptz, p_to timestamptz)
  RETURNS TABLE (driver_id uuid, driver text, started_at timestamptz, ended_at timestamptz, source text)
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT d.id, d.name, a.started_at, a.ended_at, a.source
    FROM public.report_runs r
    JOIN public.driver_assignments a ON a.tenant_id = r.tenant_id AND a.unit_id = p_unit
    JOIN public.drivers d ON d.tenant_id = a.tenant_id AND d.id = a.driver_id
   WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt
     AND p_unit = ANY (r.unit_ids) AND a.started_at < p_to AND (a.ended_at IS NULL OR a.ended_at > p_from)
   ORDER BY a.started_at, a.id;
$$;
GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.report_shifts(uuid, uuid, integer, uuid, timestamptz, timestamptz) OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION app.report_shifts(uuid, uuid, integer, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_shifts(uuid, uuid, integer, uuid, timestamptz, timestamptz) TO gps_reports;

-- Хуваарьт тайланд шинэ хүснэгтийн эрх, хурдны хязгаар. Бусад нь 20270320000100-тай ижил.
CREATE OR REPLACE FUNCTION app.enqueue_scheduled_report(p_tenant uuid, p_schedule uuid, p_user uuid, p_from date, p_to date) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  tp       public.report_templates%ROWTYPE;
  v_perms  text[];
  v_tables text[];
  v_groups uuid[];
  v_picked uuid[];
  v_units  uuid[];
  v_names  text[];
BEGIN
  SELECT t.* INTO STRICT tp FROM public.report_templates t JOIN public.report_schedules s
      ON s.tenant_id = t.tenant_id AND s.template_id = t.id
   WHERE s.tenant_id = p_tenant AND s.id = p_schedule;
  SELECT array_agg(rp.permission::text) INTO v_perms
    FROM public.users u JOIN public.role_permissions rp ON rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.status = 'active';
  -- Байршил, захиалга, жолооч, чат харах эрхгүй бол тэдний хүснэгт орохгүй (api/src/reports/tables.ts TABLE_PERMISSION).
  SELECT array_agg(k ORDER BY n) INTO v_tables FROM unnest(tp.tables) WITH ORDINALITY x (k, n)
   WHERE (('positions.view' = ANY (v_perms) OR k NOT IN ('geofence_visits', 'events', 'last_data', 'sensors'))
     AND ('orders.manage' = ANY (v_perms) OR k NOT IN ('routes', 'route_stops'))
     AND ('drivers.view' = ANY (v_perms) OR k NOT IN ('driver_score', 'driver_assignments'))
     AND ('chat.use' = ANY (v_perms) OR k <> 'chat'))
     -- Унтарсан модулийн хүснэгт орохгүй (api/src/reports/tables.ts TABLE_MODULE).
     AND (k NOT IN ('geofence_visits', 'events') OR app.module_active(p_tenant, 'alerts'))
     AND (k NOT IN ('routes', 'route_stops', 'chat') OR app.module_active(p_tenant, 'delivery'));
  IF ('reports.view' = ANY (v_perms)) IS NOT TRUE OR v_tables IS NULL THEN
    RETURN 'no_access';
  END IF;

  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_groups FROM jsonb_array_elements_text(tp.scope -> 'group_ids') v;
  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_picked FROM jsonb_array_elements_text(tp.scope -> 'unit_ids') v;
  -- app.visible_unit_ids-тай ижил эрх; тэр нь tenant-ийг session-ы тохиргооноос авдаг, энд солих эрхгүй (ADR-0008).
  WITH RECURSIVE g AS (
    SELECT x.id FROM public.unit_groups x WHERE x.tenant_id = p_tenant AND x.id = ANY (v_groups)
    UNION
    SELECT c.id FROM public.unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = p_tenant
  ), mine AS (
    SELECT ug.group_id AS id FROM public.user_unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.user_id = p_user
    UNION
    SELECT c.id FROM public.unit_groups c JOIN mine ON c.parent_id = mine.id WHERE c.tenant_id = p_tenant
  ), un AS (
    SELECT u.id, u.name FROM public.units u
     WHERE u.tenant_id = p_tenant AND u.status <> 'deleted'
       AND ((SELECT x.unit_access FROM public.users x WHERE x.tenant_id = p_tenant AND x.id = p_user) = 'all'
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN mine ON mine.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
       AND ((tp.scope ->> 'all')::boolean OR u.id = ANY (v_picked)
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN g ON g.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
     ORDER BY u.name, u.id LIMIT 501
  ) SELECT array_agg(un.id ORDER BY un.name, un.id), array_agg(un.name ORDER BY un.name, un.id) FILTER (WHERE un.id = ANY (v_picked))
      INTO v_units, v_names FROM un;
  IF v_units IS NULL THEN
    RETURN 'no_units';
  ELSIF cardinality(v_units) > 500 THEN
    RETURN 'too_many_units';
  END IF;
  -- Нэр: API-ийн гараар захиалсантай ижил («A, B, C +2»).
  SELECT array_agg(x.name) || v_names INTO v_names
    FROM (SELECT ug.name FROM public.unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.id = ANY (v_groups) ORDER BY ug.name) x;

  INSERT INTO public.report_runs (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, options,
                                  schedule_id, schedule_name)
  SELECT p_tenant, p_user, v_tables, v_units,
         CASE WHEN (tp.scope ->> 'all')::boolean THEN 'Бүх машин'
              ELSE coalesce(nullif(left(array_to_string(v_names[1:3], ', '), 180), ''), 'Машин')
                   || CASE WHEN cardinality(v_names) > 3 THEN format(' +%s', cardinality(v_names) - 3) ELSE '' END END,
         p_from, p_to, t.timezone,
         CASE WHEN v_tables && ARRAY['speeding', 'driver_score'] THEN jsonb_build_object('speed_limit_kmh', tp.options -> 'speed_limit_kmh') ELSE '{}' END
         || CASE WHEN 'engine_hours' = ANY (v_tables) THEN jsonb_strip_nulls(jsonb_build_object(
              'idle_fuel_lph', tp.options -> 'idle_fuel_lph', 'fuel_price', tp.options -> 'fuel_price')) ELSE '{}' END
         || CASE WHEN 'geofence_visits' = ANY (v_tables) THEN jsonb_build_object('geofence_ids', tp.options -> 'geofence_ids') ELSE '{}' END,
         p_schedule, tp.name
    FROM public.tenants t WHERE t.id = p_tenant;
  RETURN NULL;
END $$;

-- migrate:down
-- Өмнөх код танихгүй түлхүүр үлдэхгүй.
DELETE FROM report_runs WHERE 'driver_score' = ANY (tables);
UPDATE report_templates SET tables = array_remove(tables, 'driver_score') WHERE 'driver_score' = ANY (tables) AND cardinality(tables) > 1;
DELETE FROM report_templates WHERE 'driver_score' = ANY (tables);
DROP FUNCTION app.report_shifts(uuid, uuid, integer, uuid, timestamptz, timestamptz);
CREATE OR REPLACE FUNCTION app.enqueue_scheduled_report(p_tenant uuid, p_schedule uuid, p_user uuid, p_from date, p_to date) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  tp       public.report_templates%ROWTYPE;
  v_perms  text[];
  v_tables text[];
  v_groups uuid[];
  v_picked uuid[];
  v_units  uuid[];
  v_names  text[];
BEGIN
  SELECT t.* INTO STRICT tp FROM public.report_templates t JOIN public.report_schedules s
      ON s.tenant_id = t.tenant_id AND s.template_id = t.id
   WHERE s.tenant_id = p_tenant AND s.id = p_schedule;
  SELECT array_agg(rp.permission::text) INTO v_perms
    FROM public.users u JOIN public.role_permissions rp ON rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.status = 'active';
  -- Байршил, захиалга, жолооч, чат харах эрхгүй бол тэдний хүснэгт орохгүй (api/src/reports/tables.ts TABLE_PERMISSION).
  SELECT array_agg(k ORDER BY n) INTO v_tables FROM unnest(tp.tables) WITH ORDINALITY x (k, n)
   WHERE (('positions.view' = ANY (v_perms) OR k NOT IN ('geofence_visits', 'events', 'last_data', 'sensors'))
     AND ('orders.manage' = ANY (v_perms) OR k NOT IN ('routes', 'route_stops'))
     AND ('drivers.view' = ANY (v_perms) OR k <> 'driver_assignments')
     AND ('chat.use' = ANY (v_perms) OR k <> 'chat'))
     -- Унтарсан модулийн хүснэгт орохгүй (api/src/reports/tables.ts TABLE_MODULE).
     AND (k NOT IN ('geofence_visits', 'events') OR app.module_active(p_tenant, 'alerts'))
     AND (k NOT IN ('routes', 'route_stops', 'chat') OR app.module_active(p_tenant, 'delivery'));
  IF ('reports.view' = ANY (v_perms)) IS NOT TRUE OR v_tables IS NULL THEN
    RETURN 'no_access';
  END IF;

  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_groups FROM jsonb_array_elements_text(tp.scope -> 'group_ids') v;
  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_picked FROM jsonb_array_elements_text(tp.scope -> 'unit_ids') v;
  -- app.visible_unit_ids-тай ижил эрх; тэр нь tenant-ийг session-ы тохиргооноос авдаг, энд солих эрхгүй (ADR-0008).
  WITH RECURSIVE g AS (
    SELECT x.id FROM public.unit_groups x WHERE x.tenant_id = p_tenant AND x.id = ANY (v_groups)
    UNION
    SELECT c.id FROM public.unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = p_tenant
  ), mine AS (
    SELECT ug.group_id AS id FROM public.user_unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.user_id = p_user
    UNION
    SELECT c.id FROM public.unit_groups c JOIN mine ON c.parent_id = mine.id WHERE c.tenant_id = p_tenant
  ), un AS (
    SELECT u.id, u.name FROM public.units u
     WHERE u.tenant_id = p_tenant AND u.status <> 'deleted'
       AND ((SELECT x.unit_access FROM public.users x WHERE x.tenant_id = p_tenant AND x.id = p_user) = 'all'
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN mine ON mine.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
       AND ((tp.scope ->> 'all')::boolean OR u.id = ANY (v_picked)
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN g ON g.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
     ORDER BY u.name, u.id LIMIT 501
  ) SELECT array_agg(un.id ORDER BY un.name, un.id), array_agg(un.name ORDER BY un.name, un.id) FILTER (WHERE un.id = ANY (v_picked))
      INTO v_units, v_names FROM un;
  IF v_units IS NULL THEN
    RETURN 'no_units';
  ELSIF cardinality(v_units) > 500 THEN
    RETURN 'too_many_units';
  END IF;
  -- Нэр: API-ийн гараар захиалсантай ижил («A, B, C +2»).
  SELECT array_agg(x.name) || v_names INTO v_names
    FROM (SELECT ug.name FROM public.unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.id = ANY (v_groups) ORDER BY ug.name) x;

  INSERT INTO public.report_runs (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, options,
                                  schedule_id, schedule_name)
  SELECT p_tenant, p_user, v_tables, v_units,
         CASE WHEN (tp.scope ->> 'all')::boolean THEN 'Бүх машин'
              ELSE coalesce(nullif(left(array_to_string(v_names[1:3], ', '), 180), ''), 'Машин')
                   || CASE WHEN cardinality(v_names) > 3 THEN format(' +%s', cardinality(v_names) - 3) ELSE '' END END,
         p_from, p_to, t.timezone,
         CASE WHEN 'speeding' = ANY (v_tables) THEN jsonb_build_object('speed_limit_kmh', tp.options -> 'speed_limit_kmh') ELSE '{}' END
         || CASE WHEN 'engine_hours' = ANY (v_tables) THEN jsonb_strip_nulls(jsonb_build_object(
              'idle_fuel_lph', tp.options -> 'idle_fuel_lph', 'fuel_price', tp.options -> 'fuel_price')) ELSE '{}' END
         || CASE WHEN 'geofence_visits' = ANY (v_tables) THEN jsonb_build_object('geofence_ids', tp.options -> 'geofence_ids') ELSE '{}' END,
         p_schedule, tp.name
    FROM public.tenants t WHERE t.id = p_tenant;
  RETURN NULL;
END $$;
