-- Харилцагч (tenant)-ийн удирдлага: админ панел (M09, docs/07 «Харилцагч»), ADR-0016-ийн загвараар.
--
-- 1. unit_limit-ийг сангийн түвшинд (docs/07: «constraint/trigger, зэрэгцээ үүсгэхэд давахаас сэргийлнэ»):
--    устгагдаагүй unit-ийн тоо ≤ tenants.unit_limit. INSERT ба deleted → өөр төлөв болгоход шалгана.
--    Зэрэгцээ: tenant-ийн advisory xact түгжээ — хоёр transaction зэрэг сүүлийн суудлыг авахгүй.
--    Лимитийг багасгаж болно: одоо байгаа unit хэвээр, зөвхөн шинээр нэмэхийг хориглоно.
-- 2. platform.list_tenants / create_tenant / update_tenant — SECURITY DEFINER, эзэн gps_platform_owner, аудиттай.
--    Үүрэг: харах — super_admin, support, finance; үүсгэх — super_admin; лимит/төлөв/нэр — super_admin, finance
--    (staff-roles.ts-тэй ижил; функц өөрөө дахин шалгана).
--
-- Tenant-ийн төлөвийн нөлөө (soft_blocked → төлбөрийн хуудас, suspended) нь харилцагчийн API-д тусдаа PR.

-- migrate:up
CREATE FUNCTION app.tg_units_enforce_limit() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_limit integer;
  v_used integer;
BEGIN
  IF NEW.status = 'deleted' OR (TG_OP = 'UPDATE' AND OLD.status <> 'deleted') THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('units_limit:' || NEW.tenant_id::text, 0));
  SELECT t.unit_limit INTO v_limit FROM public.tenants t WHERE t.id = NEW.tenant_id;
  SELECT count(*) INTO v_used FROM public.units u
   WHERE u.tenant_id = NEW.tenant_id AND u.status <> 'deleted' AND u.id <> NEW.id;
  IF v_limit IS NOT NULL AND v_used >= v_limit THEN
    RAISE EXCEPTION 'unit_limit хүрсэн (%/%)', v_used, v_limit
      USING ERRCODE = 'check_violation', CONSTRAINT = 'units_tenant_unit_limit';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION app.tg_units_enforce_limit() FROM PUBLIC;

CREATE TRIGGER units_enforce_limit BEFORE INSERT OR UPDATE OF status ON units
  FOR EACH ROW EXECUTE FUNCTION app.tg_units_enforce_limit();

-- Эзэнд: tenants-ийг унших, үүсгэх, зөвхөн name/unit_limit/status засах; unit, төхөөрөмжийн тоо.
GRANT SELECT, INSERT (id, name, unit_limit, timezone), UPDATE (name, unit_limit, status) ON tenants
  TO gps_platform_owner;
CREATE POLICY platform_owner_all ON tenants TO gps_platform_owner USING (true) WITH CHECK (true);

CREATE FUNCTION platform.staff_role_in(p_staff uuid, p_roles text[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM platform.staff s
                  WHERE s.id = p_staff AND s.status = 'active' AND s.role::text = ANY (p_roles))
$$;

CREATE FUNCTION platform.list_tenants(p_staff uuid)
  RETURNS TABLE (id uuid, name text, status text, unit_limit integer, timezone text, units integer,
                 active_devices integer, created_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support', 'finance']) THEN
    RAISE EXCEPTION 'list_tenants: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT t.id, t.name, t.status, t.unit_limit, t.timezone,
         (SELECT count(*)::integer FROM public.units u WHERE u.tenant_id = t.id AND u.status <> 'deleted'),
         (SELECT count(*)::integer FROM public.devices d WHERE d.tenant_id = t.id AND d.removed_at IS NULL),
         t.created_at
    FROM public.tenants t
   ORDER BY t.name, t.id
   LIMIT 1000;
END $$;

CREATE FUNCTION platform.create_tenant(p_staff uuid, p_name text, p_unit_limit integer, p_timezone text,
                                       p_reason text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_tz text := coalesce(nullif(p_timezone, ''), 'Asia/Ulaanbaatar');
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin']) THEN
    RAISE EXCEPTION 'create_tenant: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'create_tenant: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = v_tz) THEN
    RAISE EXCEPTION 'create_tenant: цагийн бүс %', v_tz USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.tenants (id, name, unit_limit, timezone) VALUES (v_id, btrim(p_name), p_unit_limit, v_tz);
  PERFORM platform.audit(p_staff, 'tenant.create', v_id, 'tenant', v_id::text, btrim(p_reason), NULL,
                         jsonb_build_object('name', btrim(p_name), 'unit_limit', p_unit_limit, 'timezone', v_tz));
  RETURN v_id;
END $$;

-- NULL аргумент = өөрчлөхгүй.
CREATE FUNCTION platform.update_tenant(p_staff uuid, p_tenant uuid, p_name text, p_unit_limit integer,
                                       p_status text, p_reason text)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_old public.tenants%ROWTYPE;
  v_new public.tenants%ROWTYPE;
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'finance']) THEN
    RAISE EXCEPTION 'update_tenant: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'update_tenant: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_old FROM public.tenants t WHERE t.id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'update_tenant: харилцагч олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.tenants t
     SET name = coalesce(btrim(p_name), t.name),
         unit_limit = coalesce(p_unit_limit, t.unit_limit),
         status = coalesce(p_status, t.status)
   WHERE t.id = p_tenant
  RETURNING * INTO v_new;
  IF (v_new.name, v_new.unit_limit, v_new.status) IS NOT DISTINCT FROM (v_old.name, v_old.unit_limit, v_old.status) THEN
    RETURN;
  END IF;
  PERFORM platform.audit(p_staff, 'tenant.update', p_tenant, 'tenant', p_tenant::text, btrim(p_reason),
                         jsonb_build_object('name', v_old.name, 'unit_limit', v_old.unit_limit, 'status', v_old.status),
                         jsonb_build_object('name', v_new.name, 'unit_limit', v_new.unit_limit, 'status', v_new.status));
END $$;

ALTER FUNCTION platform.staff_role_in(uuid, text[]) OWNER TO gps_platform_owner;
ALTER FUNCTION platform.list_tenants(uuid) OWNER TO gps_platform_owner;
ALTER FUNCTION platform.create_tenant(uuid, text, integer, text, text) OWNER TO gps_platform_owner;
ALTER FUNCTION platform.update_tenant(uuid, uuid, text, integer, text, text) OWNER TO gps_platform_owner;
REVOKE EXECUTE ON FUNCTION platform.staff_role_in(uuid, text[]), platform.list_tenants(uuid),
  platform.create_tenant(uuid, text, integer, text, text),
  platform.update_tenant(uuid, uuid, text, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.list_tenants(uuid), platform.create_tenant(uuid, text, integer, text, text),
  platform.update_tenant(uuid, uuid, text, integer, text, text) TO gps_platform;

-- migrate:down
DROP FUNCTION platform.update_tenant(uuid, uuid, text, integer, text, text);
DROP FUNCTION platform.create_tenant(uuid, text, integer, text, text);
DROP FUNCTION platform.list_tenants(uuid);
DROP FUNCTION platform.staff_role_in(uuid, text[]);
DROP POLICY platform_owner_all ON tenants;
REVOKE SELECT, INSERT (id, name, unit_limit, timezone), UPDATE (name, unit_limit, status) ON tenants
  FROM gps_platform_owner;
DROP TRIGGER units_enforce_limit ON units;
DROP FUNCTION app.tg_units_enforce_limit();
