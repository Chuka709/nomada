-- Үйлдлийн бүртгэл: нэг дор олон мөр нэмэх, устгахад хурдан.
-- Өмнө нь мөр бүрд «энэ transaction-д бичсэн үү» гэж хайдаг байсан бөгөөд planner `audit_log_at_idx`-ийг сонгодог: нэг
-- transaction-ий бүх мөр ижил `at`-тай тул хайлт бүр өмнөх бүгдийг уншина (квадрат). ON CONFLICT нь үргэлж unique
-- индексээр шалгадаг, planner-ийн сонголтоос хамаарахгүй. Бичигдэх зүйл өөрчлөгдөөгүй.

-- migrate:up
CREATE OR REPLACE FUNCTION app.audit_write(p_tenant uuid, p_type text, p_id text, p_name text, p_action text, p_changes jsonb)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tx    bigint := pg_current_xact_id()::text::bigint;
  v_actor jsonb := nullif(current_setting('app.actor', true), '')::jsonb;
  v_kind  text;
  v_name  text;
  r       record;
BEGIN
  IF p_action = 'update' AND p_changes = '{}' THEN RETURN; END IF;
  -- Байгууллагыг өөрийг нь устгахад дагаж устсан мөрүүд. Энэ transaction-д бичсэн мөр байвал түүнтэй нийлнэ.
  IF NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = p_tenant)
     AND NOT EXISTS (SELECT 1 FROM public.audit_log l
       WHERE l.tenant_id = p_tenant AND l.object_type = p_type AND l.object_id = p_id AND l.at = now() AND l.txid = v_tx) THEN RETURN; END IF;

  -- Админ API нь SET ROLE-гүй, эрхээ өвлөсөн login-оор ажиллана.
  v_kind := CASE WHEN current_setting('role', true) = 'gps_platform'
                   OR (current_setting('role', true) = 'none' AND pg_has_role(session_user, 'gps_platform', 'USAGE')
                       AND NOT (SELECT x.rolsuper FROM pg_roles x WHERE x.rolname = session_user)) THEN 'support' ELSE coalesce(v_actor ->> 'kind', 'system') END;
  v_name := CASE WHEN v_kind IN ('user', 'api_key') THEN v_actor ->> 'name'
                 WHEN v_kind = 'installer' THEN (SELECT j.installer_name FROM public.installation_jobs j
                   WHERE j.tenant_id = p_tenant AND j.installer_id = (v_actor ->> 'id')::uuid ORDER BY j.accepted_at DESC LIMIT 1) END;
  -- Нэг transaction-д нэг объект = нэг мөр. Үйлдэгч нь эхнийх хэвээр.
  INSERT INTO public.audit_log AS l (tenant_id, txid, actor_kind, actor_id, actor_name, action, object_type, object_id, object_name, changes)
  VALUES (p_tenant, v_tx, v_kind, CASE WHEN v_kind NOT IN ('support', 'system') THEN (v_actor ->> 'id')::uuid END, v_name,
          p_action, p_type, p_id, p_name, p_changes)
  ON CONFLICT (tenant_id, object_type, object_id, at, txid) DO UPDATE
    SET changes = app.audit_merge(l.changes, excluded.changes),
        action = CASE WHEN excluded.action <> 'update' THEN excluded.action ELSE l.action END,
        object_name = coalesce(excluded.object_name, l.object_name)
  RETURNING l.id, l.action, l.changes INTO r;
  IF r.action = 'update' AND r.changes = '{}' THEN
    DELETE FROM public.audit_log l WHERE l.tenant_id = p_tenant AND l.id = r.id;
  END IF;
END $$;

-- migrate:down
CREATE OR REPLACE FUNCTION app.audit_write(p_tenant uuid, p_type text, p_id text, p_name text, p_action text, p_changes jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_tx    bigint := pg_current_xact_id()::text::bigint;
  v_actor jsonb := nullif(current_setting('app.actor', true), '')::jsonb;
  v_kind  text;
  v_name  text;
  r       public.audit_log;
BEGIN
  IF p_action = 'update' AND p_changes = '{}' THEN RETURN; END IF;
  SELECT * INTO r FROM public.audit_log l
   WHERE l.tenant_id = p_tenant AND l.object_type = p_type AND l.object_id = p_id AND l.at = now() AND l.txid = v_tx;
  IF FOUND THEN
    r.changes := app.audit_merge(r.changes, p_changes);
    IF p_action <> 'update' THEN r.action := p_action; END IF;
    IF r.action = 'update' AND r.changes = '{}' THEN
      DELETE FROM public.audit_log l WHERE l.tenant_id = p_tenant AND l.id = r.id;
    ELSE
      UPDATE public.audit_log l SET changes = r.changes, action = r.action, object_name = coalesce(p_name, l.object_name)
       WHERE l.tenant_id = p_tenant AND l.id = r.id;
    END IF;
    RETURN;
  END IF;
  -- Байгууллагыг өөрийг нь устгахад дагаж устсан мөрүүд.
  IF NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = p_tenant) THEN RETURN; END IF;

  -- Админ API нь SET ROLE-гүй, эрхээ өвлөсөн login-оор ажиллана.
  v_kind := CASE WHEN current_setting('role', true) = 'gps_platform'
                   OR (current_setting('role', true) = 'none' AND pg_has_role(session_user, 'gps_platform', 'USAGE')
                       AND NOT (SELECT x.rolsuper FROM pg_roles x WHERE x.rolname = session_user)) THEN 'support' ELSE coalesce(v_actor ->> 'kind', 'system') END;
  v_name := CASE WHEN v_kind IN ('user', 'api_key') THEN v_actor ->> 'name'
                 WHEN v_kind = 'installer' THEN (SELECT j.installer_name FROM public.installation_jobs j
                   WHERE j.tenant_id = p_tenant AND j.installer_id = (v_actor ->> 'id')::uuid ORDER BY j.accepted_at DESC LIMIT 1) END;
  INSERT INTO public.audit_log (tenant_id, txid, actor_kind, actor_id, actor_name, action, object_type, object_id, object_name, changes)
  VALUES (p_tenant, v_tx, v_kind, CASE WHEN v_kind NOT IN ('support', 'system') THEN (v_actor ->> 'id')::uuid END, v_name,
          p_action, p_type, p_id, p_name, p_changes);
END $function$

;
