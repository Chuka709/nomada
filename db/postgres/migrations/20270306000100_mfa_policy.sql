-- Хоёр шатлалт нэвтрэлтийн бодлого (M09, ADR-0038): байгууллага бүх ажилтандаа заавал болгоно; утсаа гээсэн эзнийг манай ажилтан сэргээнэ.
-- Асаалттай эсэх нь зөвхөн Keycloak-д: энд хэнд шаардахыг л хадгална.

-- migrate:up
ALTER TABLE tenants ADD COLUMN mfa_everyone boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN tenants.mfa_everyone IS 'Бүх ажилтан хоёр шатлалтаар нэвтэрнэ. Унтраалттай бол зөвхөн users.manage, commands.send эрхтэй нь.';
GRANT UPDATE (mfa_everyone) ON tenants TO gps_app;
-- Бодлого асаахад хүн бүрийг Keycloak-д тэмдэглэнэ: хэсэг хэсгээр, тасарвал үргэлжилнэ.
ALTER TABLE users ADD COLUMN mfa_applied boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN users.mfa_applied IS 'tenants.mfa_everyone асааснаас хойш Keycloak-д шаардлагыг тавьсан.';

DROP TRIGGER tenants_audit_upd ON tenants;
CREATE TRIGGER tenants_audit_upd AFTER UPDATE OF name, status, unit_limit, timezone, mfa_everyone ON tenants FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('tenant', 'id', 'name', '', 'name,status,unit_limit,timezone,mfa_everyone', '');

-- Байгууллагын өөрийнх нь бүртгэлд үлдэнэ: манай ажилтан хэн, яагаад.
CREATE POLICY support_mfa_reset_write ON audit_log FOR INSERT TO gps_platform_owner
  WITH CHECK (actor_kind = 'support' AND object_type = 'user' AND action = 'update' AND changes ? 'mfa_reset');

-- Гээсэн утсыг мөн салгана: Keycloak-ийн logout access token, push-ийг зогсоохгүй.
GRANT SELECT (tenant_id, user_id, revoked_at), UPDATE (revoked_at) ON user_sessions TO gps_platform_owner;
GRANT SELECT (tenant_id, user_id), DELETE ON user_push_devices, user_devices TO gps_platform_owner;
CREATE POLICY platform_mfa_reset ON user_sessions TO gps_platform_owner USING (true);
CREATE POLICY platform_mfa_reset ON user_push_devices TO gps_platform_owner USING (true);
CREATE POLICY platform_mfa_reset ON user_devices TO gps_platform_owner USING (true);

-- Эзэнд өөрийг нь сэргээх хүн байхгүй байж болно. Бусад ажилтныг эзэн өөрөө сэргээнэ. → Keycloak-ийн `sub`.
CREATE FUNCTION platform.reset_owner_mfa(p_staff uuid, p_tenant uuid, p_email text, p_reason text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_user public.users;
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin']) THEN
    RAISE EXCEPTION 'reset_owner_mfa: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'reset_owner_mfa: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
  SELECT u.* INTO v_user FROM public.users u JOIN public.roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
   WHERE u.tenant_id = p_tenant AND u.email = p_email AND u.kind = 'staff' AND r.builtin = 'owner' AND u.status = 'active'
     AND u.idp_subject IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reset_owner_mfa: эзэн олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.user_sessions SET revoked_at = now() WHERE tenant_id = p_tenant AND user_id = v_user.id AND revoked_at IS NULL;
  DELETE FROM public.user_push_devices WHERE tenant_id = p_tenant AND user_id = v_user.id;
  DELETE FROM public.user_devices WHERE tenant_id = p_tenant AND user_id = v_user.id;
  PERFORM platform.audit(p_staff, 'tenant.reset_owner_mfa', p_tenant, 'user', v_user.id::text, btrim(p_reason), NULL,
                         jsonb_build_object('email', p_email));
  INSERT INTO public.audit_log (tenant_id, at, txid, actor_kind, actor_name, action, object_type, object_id, object_name, changes)
  SELECT p_tenant, clock_timestamp(), pg_current_xact_id()::text::bigint, 'support', s.display_name, 'update', 'user', v_user.id::text, v_user.display_name,
         jsonb_build_object('mfa_reset', jsonb_build_object('new', btrim(p_reason)))
    FROM platform.staff s WHERE s.id = p_staff;
  RETURN v_user.idp_subject;
END $$;
REVOKE EXECUTE ON FUNCTION platform.reset_owner_mfa(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.reset_owner_mfa(uuid, uuid, text, text) TO gps_platform;
GRANT CREATE ON SCHEMA platform TO gps_platform_owner;
ALTER FUNCTION platform.reset_owner_mfa(uuid, uuid, text, text) OWNER TO gps_platform_owner;
REVOKE CREATE ON SCHEMA platform FROM gps_platform_owner;

-- migrate:down
DROP FUNCTION platform.reset_owner_mfa(uuid, uuid, text, text);
DROP POLICY support_mfa_reset_write ON audit_log;
DROP POLICY platform_mfa_reset ON user_sessions;
DROP POLICY platform_mfa_reset ON user_push_devices;
DROP POLICY platform_mfa_reset ON user_devices;
REVOKE SELECT (tenant_id, user_id, revoked_at), UPDATE (revoked_at) ON user_sessions FROM gps_platform_owner;
REVOKE SELECT (tenant_id, user_id), DELETE ON user_push_devices, user_devices FROM gps_platform_owner;
DROP TRIGGER tenants_audit_upd ON tenants;
CREATE TRIGGER tenants_audit_upd AFTER UPDATE OF name, status, unit_limit, timezone ON tenants FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('tenant', 'id', 'name', '', 'name,status,unit_limit,timezone', '');
ALTER TABLE users DROP COLUMN mfa_applied;
REVOKE UPDATE (mfa_everyone) ON tenants FROM gps_app;
ALTER TABLE tenants DROP COLUMN mfa_everyone;
