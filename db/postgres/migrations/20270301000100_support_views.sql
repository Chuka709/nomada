-- M09 [P1]: дэмжлэгийн ажилтан хэрэглэгчээр нэвтэрч харах (ADR-0030). Token хадгалахгүй, зөвхөн hash.
-- Дарааллаар: энэ migration → API, админ API → вэб, админ вэб.

-- migrate:up
CREATE TABLE support_views (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid        NOT NULL,
  user_id         uuid        NOT NULL,
  staff_id        uuid        NOT NULL REFERENCES platform.staff (id),
  reason          text        NOT NULL CHECK (length(reason) BETWEEN 3 AND 1000),
  link_hash       bytea       NOT NULL UNIQUE CHECK (length(link_hash) = 32),
  link_expires_at timestamptz NOT NULL,
  -- Холбоосыг нээхэд.
  session_hash    bytea       UNIQUE CHECK (length(session_hash) = 32),
  started_at      timestamptz,
  expires_at      timestamptz,
  ended_at        timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((session_hash IS NULL) = (started_at IS NULL) AND (started_at IS NULL) = (expires_at IS NULL)),
  CHECK (expires_at <= started_at + interval '1 hour'),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX support_views_user_idx ON support_views (tenant_id, user_id);
ALTER TABLE support_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_views FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON support_views FOR SELECT TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()));
-- Аппад хүснэгтийн эрх огт өгөхгүй: зөвхөн доорх функцууд.
CREATE POLICY platform_owner_all ON support_views TO gps_platform_owner USING (true) WITH CHECK (true);
CREATE POLICY purge_writer_read ON support_views FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON support_views FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
REVOKE ALL ON support_views FROM PUBLIC, gps_app;
GRANT SELECT, INSERT, UPDATE ON support_views TO gps_platform_owner;
GRANT SELECT, DELETE ON support_views TO gps_purge_writer;

-- Бүртгэлийг энэ функцийн эзэн зөвхөн энэ төрлөөр, дэмжлэгийн нэрээр бичнэ.
CREATE POLICY support_view_write ON audit_log FOR INSERT TO gps_platform_owner
  WITH CHECK (actor_kind = 'support' AND object_type = 'support_view');
GRANT INSERT ON audit_log TO gps_platform_owner;

CREATE FUNCTION platform.need_support_view_staff(p_staff uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support']) THEN
    RAISE EXCEPTION 'support_view: эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
END $$;

CREATE FUNCTION platform.support_view_users(p_staff uuid, p_tenant uuid) RETURNS TABLE (id uuid, name text, email text, role text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM platform.need_support_view_staff(p_staff);
  RETURN QUERY
  SELECT u.id, u.display_name, u.email, r.name
    FROM public.users u JOIN public.roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
   WHERE u.tenant_id = p_tenant AND u.status = 'active' AND u.kind = 'staff'
   ORDER BY (r.builtin IS DISTINCT FROM 'owner'), u.display_name, u.id;
END $$;

CREATE FUNCTION platform.create_support_view(p_staff uuid, p_tenant uuid, p_user uuid, p_reason text, p_link_hash bytea) RETURNS timestamptz
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_name text;
  v_until timestamptz := now() + interval '2 minutes';
BEGIN
  PERFORM platform.need_support_view_staff(p_staff);
  SELECT u.display_name INTO v_name FROM public.users u
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.status = 'active' AND u.kind = 'staff';
  IF NOT FOUND THEN RAISE EXCEPTION 'support_view: хэрэглэгч олдсонгүй' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO public.support_views (tenant_id, user_id, staff_id, reason, link_hash, link_expires_at)
  VALUES (p_tenant, p_user, p_staff, p_reason, p_link_hash, v_until);
  PERFORM platform.audit(p_staff, 'support_view.create', p_tenant, 'user', p_user::text, p_reason, NULL, jsonb_build_object('name', v_name));
  RETURN v_until;
END $$;

-- Холбоосыг нэг удаа session болгоно; байгууллагын бүртгэл нэг transaction-д. Хүчингүй бол мөр буцаахгүй.
CREATE FUNCTION app.open_support_view(p_link_hash bytea, p_session_hash bytea) RETURNS TABLE (expires_at timestamptz, user_id uuid, email text, name text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v public.support_views;
  v_staff text;
  v_email text;
  v_name text;
BEGIN
  UPDATE public.support_views s
     SET session_hash = p_session_hash, started_at = now(), expires_at = now() + interval '1 hour'
   WHERE s.tenant_id = app.current_tenant_id() AND s.link_hash = p_link_hash AND s.started_at IS NULL AND s.link_expires_at > now()
     AND platform.staff_role_in(s.staff_id, ARRAY['super_admin', 'support'])
     AND EXISTS (SELECT 1 FROM public.users u WHERE u.tenant_id = s.tenant_id AND u.id = s.user_id AND u.status = 'active')
  RETURNING s.* INTO v;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT st.display_name INTO v_staff FROM platform.staff st WHERE st.id = v.staff_id;
  SELECT u.email, u.display_name INTO v_email, v_name FROM public.users u WHERE u.tenant_id = v.tenant_id AND u.id = v.user_id;
  INSERT INTO public.audit_log (tenant_id, txid, actor_kind, actor_name, action, object_type, object_id, object_name, changes)
  VALUES (v.tenant_id, pg_current_xact_id()::text::bigint, 'support', v_staff, 'create', 'support_view', v.id::text, v_name,
          jsonb_build_object('reason', jsonb_build_object('new', v.reason), 'expires_at', jsonb_build_object('new', v.expires_at)));
  RETURN QUERY SELECT v.expires_at, v.user_id, v_email, v_name;
END $$;

-- Хүсэлт бүрд: ажилтны эрх хасагдвал шууд хаагдана.
CREATE FUNCTION app.support_view(p_session_hash bytea) RETURNS TABLE (id uuid, user_id uuid, staff_name text, expires_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.id, s.user_id, st.display_name, s.expires_at
    FROM public.support_views s JOIN platform.staff st ON st.id = s.staff_id
   WHERE s.tenant_id = app.current_tenant_id() AND s.session_hash = p_session_hash AND s.expires_at > now() AND s.ended_at IS NULL
     AND platform.staff_role_in(s.staff_id, ARRAY['super_admin', 'support'])
$$;

CREATE FUNCTION app.end_support_view(p_id uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.support_views s SET ended_at = now()
   WHERE s.tenant_id = app.current_tenant_id() AND s.id = p_id AND s.started_at IS NOT NULL AND s.ended_at IS NULL
$$;

GRANT CREATE ON SCHEMA platform, app TO gps_platform_owner;
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['platform.need_support_view_staff(uuid)', 'platform.support_view_users(uuid, uuid)',
    'platform.create_support_view(uuid, uuid, uuid, text, bytea)', 'app.open_support_view(bytea, bytea)', 'app.support_view(bytea)',
    'app.end_support_view(uuid)'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_platform_owner', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA platform, app FROM gps_platform_owner;
SET LOCAL ROLE gps_platform_owner;
GRANT EXECUTE ON FUNCTION platform.support_view_users(uuid, uuid), platform.create_support_view(uuid, uuid, uuid, text, bytea) TO gps_platform;
GRANT EXECUTE ON FUNCTION app.open_support_view(bytea, bytea), app.support_view(bytea), app.end_support_view(uuid) TO gps_app;
RESET ROLE;

-- Гэрээ дуусахад хамт устана.
DO $do$
DECLARE
  v_def text := pg_get_functiondef('app.tenant_purge_tables()'::regprocedure);
  v_old text := $q$'tenant_flags', $q$;
BEGIN
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'tenant_purge_tables: солих мөр яг нэг удаа олдсонгүй';
  END IF;
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(v_def, v_old, v_old || $q$'support_views', $q$);
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;

-- migrate:down
DO $do$
BEGIN
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(pg_get_functiondef('app.tenant_purge_tables()'::regprocedure), $q$'support_views', $q$, '');
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;
DROP FUNCTION app.end_support_view(uuid), app.support_view(bytea), app.open_support_view(bytea, bytea),
  platform.create_support_view(uuid, uuid, uuid, text, bytea), platform.support_view_users(uuid, uuid), platform.need_support_view_staff(uuid);
REVOKE INSERT ON audit_log FROM gps_platform_owner;
DROP POLICY support_view_write ON audit_log;
DROP TABLE support_views;
