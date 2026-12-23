-- migrate:up
-- Админ вэбийн харилцагчийн хуудас (ADR-0024 §6, ADR-0016 §4): дэлгэрэнгүй, төлбөрийн сар, ажилтны үйлдлийн түүх.
-- Зөвхөн унших функц: gps_platform хүснэгтэд шууд хандахгүй хэвээр.
GRANT SELECT (tenant_id, month, unit_id) ON billing_unit_months TO gps_platform_owner;
CREATE POLICY platform_owner_read ON billing_unit_months FOR SELECT TO gps_platform_owner USING (true);
GRANT SELECT ON platform.audit_log TO gps_platform_owner;
CREATE INDEX audit_log_tenant_idx ON platform.audit_log (tenant_id, id DESC) WHERE tenant_id IS NOT NULL;

CREATE FUNCTION platform.get_tenant(p_staff uuid, p_tenant uuid)
  RETURNS TABLE(id uuid, name text, status text, unit_limit integer, timezone text, units integer, active_devices integer,
                created_at timestamptz, owners jsonb, months jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support', 'finance']) THEN
    RAISE EXCEPTION 'get_tenant: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT t.id, t.name, t.status, t.unit_limit, t.timezone,
         (SELECT count(*)::integer FROM public.units u WHERE u.tenant_id = t.id AND u.status <> 'deleted'),
         (SELECT count(*)::integer FROM public.devices d WHERE d.tenant_id = t.id AND d.removed_at IS NULL),
         t.created_at,
         (SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'name', o.display_name, 'email', o.email, 'status', o.status,
                   'joined', o.last_seen_at IS NOT NULL OR o.invited_at IS NULL) ORDER BY o.created_at, o.id), '[]'::jsonb)
            FROM public.users o
            JOIN public.roles r ON r.tenant_id = o.tenant_id AND r.id = o.role_id
           WHERE o.tenant_id = t.id AND r.builtin = 'owner'),
         (SELECT coalesce(jsonb_agg(jsonb_build_object('month', to_char(m.month, 'YYYY-MM'), 'units', m.n) ORDER BY m.month DESC),
                          '[]'::jsonb)
            FROM (SELECT b.month, count(*) AS n FROM public.billing_unit_months b
                   WHERE b.tenant_id = t.id GROUP BY b.month ORDER BY b.month DESC LIMIT 12) m)
    FROM public.tenants t
   WHERE t.id = p_tenant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'get_tenant: харилцагч олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
END $$;

-- Өөрчлөлтүүд л: хайлт, жагсаалт үзсэн мөр аудитад үлдэнэ, энд түүхийг бүрхэхгүй.
CREATE FUNCTION platform.tenant_history(p_staff uuid, p_tenant uuid, p_before bigint, p_limit integer)
  RETURNS TABLE(id bigint, at timestamptz, staff_name text, action text, object_id text, reason text, before jsonb, after jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support', 'finance']) THEN
    RAISE EXCEPTION 'tenant_history: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT a.id, a.at, s.display_name, a.action, a.object_id, a.reason, a.before, a.after
    FROM platform.audit_log a JOIN platform.staff s ON s.id = a.staff_id
   WHERE a.tenant_id = p_tenant AND (p_before IS NULL OR a.id < p_before)
     AND a.action NOT IN ('units.search', 'installation_job.list', 'dlq.read')
   ORDER BY a.id DESC
   LIMIT least(greatest(p_limit, 1), 101);
END $$;

ALTER FUNCTION platform.get_tenant(uuid, uuid) OWNER TO gps_platform_owner;
ALTER FUNCTION platform.tenant_history(uuid, uuid, bigint, integer) OWNER TO gps_platform_owner;
REVOKE EXECUTE ON FUNCTION platform.get_tenant(uuid, uuid), platform.tenant_history(uuid, uuid, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.get_tenant(uuid, uuid), platform.tenant_history(uuid, uuid, bigint, integer) TO gps_platform;

-- migrate:down
DROP FUNCTION platform.tenant_history(uuid, uuid, bigint, integer);
DROP FUNCTION platform.get_tenant(uuid, uuid);
DROP INDEX platform.audit_log_tenant_idx;
REVOKE SELECT ON platform.audit_log FROM gps_platform_owner;
DROP POLICY platform_owner_read ON billing_unit_months;
REVOKE SELECT (tenant_id, month, unit_id) ON billing_unit_months FROM gps_platform_owner;
