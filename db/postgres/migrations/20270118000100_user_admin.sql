-- Хэрэглэгч удирдах (M09, docs/07 «Эрхийн загвар»).
--
-- 1. users: урилга илгээсэн, хамгийн сүүлд орсон, имэйл холбоос илгээсэн мөч. Урьсан ч нэг ч удаа ороогүй хүнийг
--    бүртгэлээс бүрмөсөн хасаж болно; орсон хүнийг зөвхөн идэвхгүй болгоно (түүх нь түүн рүү заадаг).
-- 2. platform.invite_owner — шинэ харилцагчийн анхны эзэн. Анхны үүргүүдийг хамт үүсгэнэ: tenant үүсгэх функц үүрэг
--    үүсгэдэггүй. Идэвхтэй эзэнтэй байгууллагад ажиллахгүй: платформын ажилтан харилцагчийн дотор өөртөө эрх нээхгүй.

-- migrate:up
ALTER TABLE users
  ADD COLUMN invited_at timestamptz,
  ADD COLUMN last_seen_at timestamptz,
  ADD COLUMN link_sent_at timestamptz;

GRANT SELECT, INSERT, UPDATE, DELETE ON users TO gps_platform_owner;
GRANT SELECT, INSERT ON roles, role_permissions TO gps_platform_owner;
CREATE POLICY platform_owner_all ON users TO gps_platform_owner USING (true) WITH CHECK (true);
CREATE POLICY platform_owner_all ON roles TO gps_platform_owner USING (true) WITH CHECK (true);
CREATE POLICY platform_owner_all ON role_permissions TO gps_platform_owner USING (true) WITH CHECK (true);

-- p_roles — анхны үүргүүд (api/src/access/builtin-roles.ts): [{key, name, permissions}]. Нэвтэрч амжаагүй өмнөх эзнийг
-- (буруу хаяг г.м.) хасаж, Keycloak-д байсан id-г нь `stale`-д буцаана.
CREATE FUNCTION platform.invite_owner(p_staff uuid, p_tenant uuid, p_email text, p_name text, p_roles jsonb,
                                      p_reason text)
  RETURNS TABLE (user_id uuid, organization text, stale text[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_role uuid;
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin']) THEN
    RAISE EXCEPTION 'invite_owner: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'invite_owner: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
  SELECT t.name INTO organization FROM public.tenants t WHERE t.id = p_tenant FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invite_owner: харилцагч олдсонгүй' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.roles (tenant_id, builtin, name)
  SELECT p_tenant, r ->> 'key', r ->> 'name' FROM jsonb_array_elements(p_roles) r
      ON CONFLICT (tenant_id, builtin) WHERE builtin IS NOT NULL DO NOTHING;
  INSERT INTO public.role_permissions (tenant_id, role_id, permission)
  SELECT p_tenant, x.id, k.permission
    FROM jsonb_array_elements(p_roles) r
    JOIN public.roles x ON x.tenant_id = p_tenant AND x.builtin = r ->> 'key'
   CROSS JOIN LATERAL jsonb_array_elements_text(r -> 'permissions') k (permission)
      ON CONFLICT DO NOTHING;
  SELECT x.id INTO STRICT v_role FROM public.roles x WHERE x.tenant_id = p_tenant AND x.builtin = 'owner';

  IF EXISTS (SELECT 1 FROM public.users u
              WHERE u.tenant_id = p_tenant AND u.role_id = v_role AND u.status = 'active'
                AND (u.last_seen_at IS NOT NULL OR u.invited_at IS NULL)) THEN
    RAISE EXCEPTION 'invite_owner: байгууллага эзэнтэй' USING ERRCODE = '55000';
  END IF;
  WITH gone AS (
    DELETE FROM public.users u
     WHERE u.tenant_id = p_tenant AND u.role_id = v_role AND u.last_seen_at IS NULL AND u.invited_at IS NOT NULL
    RETURNING u.idp_subject
  )
  SELECT coalesce(array_agg(g.idp_subject) FILTER (WHERE g.idp_subject IS NOT NULL), '{}') INTO stale FROM gone g;

  INSERT INTO public.users (tenant_id, email, display_name, role_id, unit_access, invited_at)
  VALUES (p_tenant, p_email, btrim(p_name), v_role, 'all', now()) RETURNING id INTO user_id;
  PERFORM platform.audit(p_staff, 'tenant.invite_owner', p_tenant, 'user', user_id::text, btrim(p_reason), NULL,
                         jsonb_build_object('email', p_email, 'name', btrim(p_name)));
  RETURN NEXT;
END $$;

-- Keycloak-д үүссэн бүртгэлийг холбоно. Энэ хооронд урилга солигдсон бол false.
CREATE FUNCTION platform.link_owner(p_staff uuid, p_tenant uuid, p_user uuid, p_subject text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin']) THEN
    RAISE EXCEPTION 'link_owner: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  UPDATE public.users u SET idp_subject = p_subject
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.idp_subject IS NULL AND u.last_seen_at IS NULL
     AND u.invited_at IS NOT NULL AND u.kind = 'staff';
  RETURN FOUND;
END $$;

ALTER FUNCTION platform.invite_owner(uuid, uuid, text, text, jsonb, text) OWNER TO gps_platform_owner;
ALTER FUNCTION platform.link_owner(uuid, uuid, uuid, text) OWNER TO gps_platform_owner;
REVOKE EXECUTE ON FUNCTION platform.invite_owner(uuid, uuid, text, text, jsonb, text),
  platform.link_owner(uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.invite_owner(uuid, uuid, text, text, jsonb, text),
  platform.link_owner(uuid, uuid, uuid, text) TO gps_platform;

-- Хэрэглэгч, үүргийн дэлгэцэд харагдах нэр.
UPDATE roles SET name = 'Байгууллагын эзэн' WHERE builtin = 'owner' AND name = 'Tenant эзэн';

-- migrate:down
UPDATE roles SET name = 'Tenant эзэн' WHERE builtin = 'owner' AND name = 'Байгууллагын эзэн';
DROP FUNCTION platform.link_owner(uuid, uuid, uuid, text);
DROP FUNCTION platform.invite_owner(uuid, uuid, text, text, jsonb, text);
DROP POLICY platform_owner_all ON role_permissions;
DROP POLICY platform_owner_all ON roles;
DROP POLICY platform_owner_all ON users;
REVOKE SELECT, INSERT ON roles, role_permissions FROM gps_platform_owner;
REVOKE SELECT, INSERT, UPDATE, DELETE ON users FROM gps_platform_owner;
ALTER TABLE users DROP COLUMN link_sent_at, DROP COLUMN last_seen_at, DROP COLUMN invited_at;
