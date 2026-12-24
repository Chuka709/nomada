-- migrate:up
-- Аялал, зогсолтын босго машин бүрд (M08, ADR-0020 §2). Анхдагч нь өмнөх тогтмол утга: тайлан өөрчлөгдөхгүй.
-- stop_min_minutes: үүнээс удаан хөдлөөгүй бол зогсолт, аялал дуусна. stop_speed_kmh: үүнээс бага хурд — хөдөлгөөнгүй.
ALTER TABLE units
  ADD COLUMN stop_min_minutes smallint NOT NULL DEFAULT 5 CHECK (stop_min_minutes BETWEEN 1 AND 120),
  ADD COLUMN stop_speed_kmh smallint NOT NULL DEFAULT 3 CHECK (stop_speed_kmh BETWEEN 1 AND 10);
GRANT SELECT (stop_min_minutes, stop_speed_kmh) ON units TO gps_reports_writer;

DROP TRIGGER units_audit_upd ON units;
CREATE TRIGGER units_audit_upd AFTER UPDATE OF name, plate_number, vin, type, status, external_id, icon, color, ignition_sensor,
    make, model, year, fuel_type, capacity_kg, custom_fields, deleted_at, archived_at, stop_min_minutes, stop_speed_kmh ON units
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('unit', 'id', 'name', 'deleted_at',
    'name,plate_number,vin,type,status,external_id,icon,color,ignition_sensor,make,model,year,fuel_type,capacity_kg,custom_fields,archived_at,stop_min_minutes,stop_speed_kmh', '');

CREATE OR REPLACE FUNCTION app.claim_report_run()
  RETURNS TABLE (tenant_id uuid, id uuid, attempt integer, tenant_name text, tables text[], scope_label text,
                 from_date text, to_date text, timezone text, created_at timestamptz, units jsonb, units_hidden integer)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  g       public.report_runs%ROWTYPE;
  v_units jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('app.claim_report_run', 0));
  UPDATE public.report_runs r SET status = 'failed', error = 'crashed', finished_at = now(), lease_until = NULL
   WHERE r.status = 'running' AND r.lease_until <= now() AND r.attempts >= 3;
  FOR i IN 1..20 LOOP
    SELECT r.* INTO g FROM public.report_runs r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
     WHERE r.status IN ('queued', 'running') AND (r.lease_until IS NULL OR r.lease_until <= now())
       AND NOT EXISTS (SELECT 1 FROM public.report_runs b
                        WHERE b.tenant_id = r.tenant_id AND b.status = 'running' AND b.lease_until > now())
     ORDER BY (SELECT max(p.started_at) FROM public.report_runs p WHERE p.tenant_id = r.tenant_id) NULLS FIRST,
              -- Гараар захилсан нь хүлээж байгаа хүнтэй: хуваарийнхаас түрүүлнэ.
              r.schedule_id IS NOT NULL, r.created_at, r.id
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    WITH RECURSIVE u AS (
      SELECT x.id, x.unit_access FROM public.users x
       WHERE x.tenant_id = g.tenant_id AND x.id = g.created_by AND x.status = 'active'
         AND EXISTS (SELECT 1 FROM public.role_permissions rp
                      WHERE rp.tenant_id = x.tenant_id AND rp.role_id = x.role_id AND rp.permission = 'reports.view')
    ), grp AS (
      SELECT ug.group_id AS id FROM public.user_unit_groups ug JOIN u ON ug.user_id = u.id
       WHERE ug.tenant_id = g.tenant_id AND u.unit_access = 'groups'
      UNION
      SELECT c.id FROM public.unit_groups c JOIN grp ON c.parent_id = grp.id WHERE c.tenant_id = g.tenant_id
    )
    SELECT jsonb_agg(jsonb_build_object('id', un.id, 'name', un.name, 'plate', un.plate_number,
                                        'ignition', un.ignition_sensor <> 'none',
                                        'stop_min', un.stop_min_minutes, 'stop_speed', un.stop_speed_kmh) ORDER BY un.name, un.id)
      INTO v_units
      FROM public.units un
     WHERE un.tenant_id = g.tenant_id AND un.id = ANY (g.unit_ids) AND un.status <> 'deleted'
       AND (EXISTS (SELECT 1 FROM u WHERE u.unit_access = 'all')
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN grp ON grp.id = m.group_id
                        WHERE m.tenant_id = g.tenant_id AND m.unit_id = un.id));
    IF v_units IS NULL THEN
      UPDATE public.report_runs r SET status = 'failed', error = 'no_access', finished_at = now(), lease_until = NULL
       WHERE r.tenant_id = g.tenant_id AND r.id = g.id;
      CONTINUE;
    END IF;
    UPDATE public.report_runs r
       SET status = 'running', attempts = r.attempts + 1, units_done = 0, started_at = now(),
           lease_until = now() + interval '2 minutes'
     WHERE r.tenant_id = g.tenant_id AND r.id = g.id;
    RETURN QUERY SELECT g.tenant_id, g.id, g.attempts + 1, t.name, g.tables, g.scope_label, g.from_date::text,
                        g.to_date::text, g.timezone, g.created_at, v_units,
                        cardinality(g.unit_ids) - jsonb_array_length(v_units)
                   FROM public.tenants t WHERE t.id = g.tenant_id;
    RETURN;
  END LOOP;
END $$;

-- migrate:down
CREATE OR REPLACE FUNCTION app.claim_report_run()
  RETURNS TABLE (tenant_id uuid, id uuid, attempt integer, tenant_name text, tables text[], scope_label text,
                 from_date text, to_date text, timezone text, created_at timestamptz, units jsonb, units_hidden integer)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  g       public.report_runs%ROWTYPE;
  v_units jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('app.claim_report_run', 0));
  UPDATE public.report_runs r SET status = 'failed', error = 'crashed', finished_at = now(), lease_until = NULL
   WHERE r.status = 'running' AND r.lease_until <= now() AND r.attempts >= 3;
  FOR i IN 1..20 LOOP
    SELECT r.* INTO g FROM public.report_runs r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
     WHERE r.status IN ('queued', 'running') AND (r.lease_until IS NULL OR r.lease_until <= now())
       AND NOT EXISTS (SELECT 1 FROM public.report_runs b
                        WHERE b.tenant_id = r.tenant_id AND b.status = 'running' AND b.lease_until > now())
     ORDER BY (SELECT max(p.started_at) FROM public.report_runs p WHERE p.tenant_id = r.tenant_id) NULLS FIRST,
              -- Гараар захилсан нь хүлээж байгаа хүнтэй: хуваарийнхаас түрүүлнэ.
              r.schedule_id IS NOT NULL, r.created_at, r.id
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    WITH RECURSIVE u AS (
      SELECT x.id, x.unit_access FROM public.users x
       WHERE x.tenant_id = g.tenant_id AND x.id = g.created_by AND x.status = 'active'
         AND EXISTS (SELECT 1 FROM public.role_permissions rp
                      WHERE rp.tenant_id = x.tenant_id AND rp.role_id = x.role_id AND rp.permission = 'reports.view')
    ), grp AS (
      SELECT ug.group_id AS id FROM public.user_unit_groups ug JOIN u ON ug.user_id = u.id
       WHERE ug.tenant_id = g.tenant_id AND u.unit_access = 'groups'
      UNION
      SELECT c.id FROM public.unit_groups c JOIN grp ON c.parent_id = grp.id WHERE c.tenant_id = g.tenant_id
    )
    SELECT jsonb_agg(jsonb_build_object('id', un.id, 'name', un.name, 'plate', un.plate_number,
                                        'ignition', un.ignition_sensor <> 'none') ORDER BY un.name, un.id)
      INTO v_units
      FROM public.units un
     WHERE un.tenant_id = g.tenant_id AND un.id = ANY (g.unit_ids) AND un.status <> 'deleted'
       AND (EXISTS (SELECT 1 FROM u WHERE u.unit_access = 'all')
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN grp ON grp.id = m.group_id
                        WHERE m.tenant_id = g.tenant_id AND m.unit_id = un.id));
    IF v_units IS NULL THEN
      UPDATE public.report_runs r SET status = 'failed', error = 'no_access', finished_at = now(), lease_until = NULL
       WHERE r.tenant_id = g.tenant_id AND r.id = g.id;
      CONTINUE;
    END IF;
    UPDATE public.report_runs r
       SET status = 'running', attempts = r.attempts + 1, units_done = 0, started_at = now(),
           lease_until = now() + interval '2 minutes'
     WHERE r.tenant_id = g.tenant_id AND r.id = g.id;
    RETURN QUERY SELECT g.tenant_id, g.id, g.attempts + 1, t.name, g.tables, g.scope_label, g.from_date::text,
                        g.to_date::text, g.timezone, g.created_at, v_units,
                        cardinality(g.unit_ids) - jsonb_array_length(v_units)
                   FROM public.tenants t WHERE t.id = g.tenant_id;
    RETURN;
  END LOOP;
END $$;

DROP TRIGGER units_audit_upd ON units;
CREATE TRIGGER units_audit_upd AFTER UPDATE OF name, plate_number, vin, type, status, external_id, icon, color, ignition_sensor,
    make, model, year, fuel_type, capacity_kg, custom_fields, deleted_at, archived_at ON units
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('unit', 'id', 'name', 'deleted_at',
    'name,plate_number,vin,type,status,external_id,icon,color,ignition_sensor,make,model,year,fuel_type,capacity_kg,custom_fields,archived_at', '');

REVOKE SELECT (stop_min_minutes, stop_speed_kmh) ON units FROM gps_reports_writer;
ALTER TABLE units DROP COLUMN stop_speed_kmh, DROP COLUMN stop_min_minutes;
