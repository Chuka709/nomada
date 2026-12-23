-- Үйлдлийн бүртгэл (M09, docs/05, docs/07): байгууллагын тохиргоонд хэн, хэзээ, юуг, ямар утгаас ямар болгож өөрчилсөн.
--
-- Апп-ын код биш trigger бичнэ: шинэ endpoint, импорт, платформын функц аль нь ч алгасахгүй, өөрчлөлттэйгээ нэг
-- transaction-д хадгалагдана. Хэн гэдгийг `app.actor` ({kind,id,name}; withTenant тавина) заана: gps_app set_config
-- дуудаж чадахгүй (ADR-0008) тул асуулгын дотроос хуурамчаар бичихгүй. Платформын ажилтныг харилцагчид нэрээр нь биш
-- `support` гэж харуулна (нэр, шалтгаан нь platform.audit_log-д).
--
-- Нэг transaction доторх нэг объектын өөрчлөлтүүд нэг мөр болно (үүргийн нэр + эрхүүд, машин + бүлгүүд).
-- Хувийн болон нууц утга (утас, үнэмлэх, жолоочийн нэмэлт талбар, түлхүүр, webhook хаяг, байршил) хадгалагдахгүй: зөвхөн «өөрчилсөн».
-- Захиалга, анхааруулга, чат, маршрутын явц өөрийн түүхтэй тул энд орохгүй.

-- migrate:up
CREATE TABLE audit_log (
  id           bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id    uuid        NOT NULL,   -- FK-гүй: бүртгэл объектоо, байгууллагаа дагаж устахгүй
  at           timestamptz NOT NULL DEFAULT now(),
  txid         bigint      NOT NULL,
  actor_kind   text        NOT NULL CHECK (actor_kind IN ('user', 'api_key', 'installer', 'support', 'system')),
  actor_id     uuid,
  actor_name   text,
  action       text        NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore')),
  object_type  text        NOT NULL,
  object_id    text        NOT NULL,
  object_name  text,
  -- {талбар: {old,new}} | {талбар: {added:[{id,name}],removed:[…]}} | {талбар: {changed:true}}
  changes      jsonb       NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, object_type, object_id, at, txid)
);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log FOR SELECT TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()));
REVOKE ALL ON audit_log FROM PUBLIC, gps_app;
GRANT SELECT ON audit_log TO gps_app;

-- Бичигдсэн мөрийг өөрчлөхгүй; нэгтгэх нь зөвхөн үүсгэсэн transaction дотроо.
CREATE FUNCTION app.tg_audit_log_append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP <> 'TRUNCATE' THEN
    IF OLD.txid = pg_current_xact_id()::text::bigint AND OLD.at = now() THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
  END IF;
  RAISE EXCEPTION 'audit_log: зөвхөн INSERT (%)', TG_OP USING ERRCODE = '42501';
END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_append_only();

-- Тухайн үеийн нэр: объект дараа нь устсан ч бүртгэл уншигдана.
CREATE FUNCTION app.audit_name(p_tenant uuid, p_kind text, p_id uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE p_kind
    WHEN 'unit' THEN (SELECT x.name FROM public.units x WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'unit_group' THEN (SELECT x.name FROM public.unit_groups x WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'user' THEN (SELECT coalesce(nullif(x.display_name, ''), x.email) FROM public.users x WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'role' THEN (SELECT x.name FROM public.roles x WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'driver' THEN (SELECT x.name FROM public.drivers x WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'geofence' THEN (SELECT x.name FROM public.geofences x WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'geofence_group' THEN (SELECT x.name FROM public.geofence_groups x WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'alert_rule' THEN (SELECT x.name FROM public.alert_rules x WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'api_key' THEN (SELECT x.name FROM public.api_keys x WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'report_template' THEN (SELECT x.name FROM public.report_templates x WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'report_schedule' THEN (SELECT t.name FROM public.report_schedules x
      JOIN public.report_templates t ON t.tenant_id = x.tenant_id AND t.id = x.template_id WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'route' THEN (SELECT u.name FROM public.routes x
      JOIN public.units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id WHERE x.tenant_id = p_tenant AND x.id = p_id)
    WHEN 'order' THEN (SELECT x.number::text FROM public.orders x WHERE x.tenant_id = p_tenant AND x.id = p_id)
  END $$;

-- Хоосон утга → NULL; холбоос → {id,name}; хэт том утгын агуулгыг хадгалахгүй.
CREATE FUNCTION app.audit_value(p_tenant uuid, p_col text, p_value jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_kind text := CASE p_col WHEN 'role_id' THEN 'role' WHEN 'unit_id' THEN 'unit' WHEN 'template_id' THEN 'report_template'
                            WHEN 'group_id' THEN 'unit_group' WHEN 'parent_id' THEN 'unit_group'
                            WHEN 'new_unit_group_id' THEN 'unit_group' END;
BEGIN
  IF p_value IS NULL OR p_value IN ('null', '""', '[]', '{}') THEN RETURN NULL; END IF;
  IF v_kind IS NOT NULL THEN
    RETURN jsonb_build_object('id', p_value, 'name', app.audit_name(p_tenant, v_kind, (p_value #>> '{}')::uuid));
  END IF;
  IF jsonb_typeof(p_value) = 'string' AND length(p_value #>> '{}') > 500 THEN
    RETURN to_jsonb(left(p_value #>> '{}', 500) || '…');
  END IF;
  RETURN CASE WHEN length(p_value::text) > 4000 THEN '"…"'::jsonb ELSE p_value END;
END $$;

-- Нэг transaction доторх хоёр өөрчлөлт: анхны old, сүүлийн new; хасаад буцааж нэмсэн холбоос өөрчлөлт биш.
CREATE FUNCTION app.audit_merge(a jsonb, b jsonb) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  k text;
  v jsonb;
  w jsonb;
  v_add jsonb;
  v_del jsonb;
BEGIN
  FOR k, v IN SELECT * FROM jsonb_each(b) LOOP
    w := a -> k;
    IF w IS NULL OR v ? 'changed' THEN
      a := a || jsonb_build_object(k, v);
    ELSIF v ? 'added' THEN
      v_add := (w -> 'added') || (v -> 'added');
      v_del := (w -> 'removed') || (v -> 'removed');
      SELECT jsonb_build_object(
        'added', coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(v_add) x
                            WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_del) y WHERE y -> 'id' = x -> 'id')), '[]'),
        'removed', coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(v_del) x
                              WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_add) y WHERE y -> 'id' = x -> 'id')), '[]'))
        INTO w;
      a := CASE WHEN w = '{"added": [], "removed": []}' THEN a - k ELSE a || jsonb_build_object(k, w) END;
    ELSE
      w := jsonb_strip_nulls(jsonb_build_object('old', w -> 'old', 'new', v -> 'new'));
      a := CASE WHEN w -> 'old' IS NOT DISTINCT FROM w -> 'new' THEN a - k ELSE a || jsonb_build_object(k, w) END;
    END IF;
  END LOOP;
  RETURN a;
END $$;

CREATE FUNCTION app.audit_write(p_tenant uuid, p_type text, p_id text, p_name text, p_action text, p_changes jsonb)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
END $$;

-- Аргумент: төрөл, id багана, нэр («багана» эсвэл «төрөл:багана»), «устсан» багана, талбарууд, утгыг нь хадгалахгүй талбарууд.
CREATE FUNCTION app.tg_audit_row() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_old     jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) ELSE '{}' END;
  v_new     jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) ELSE '{}' END;
  v_row     jsonb := CASE WHEN TG_OP = 'DELETE' THEN v_old ELSE v_new END;
  v_tenant  uuid := v_row ->> CASE WHEN TG_TABLE_NAME = 'tenants' THEN 'id' ELSE 'tenant_id' END;
  v_action  text := CASE TG_OP WHEN 'INSERT' THEN 'create' WHEN 'DELETE' THEN 'delete' ELSE 'update' END;
  v_name    text;
  v_changes jsonb := '{}';
  v_labels  jsonb;
  c         text;
  o         jsonb;
  n         jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND TG_ARGV[3] <> '' THEN
    IF v_old ->> TG_ARGV[3] IS NULL AND v_new ->> TG_ARGV[3] IS NOT NULL THEN v_action := 'delete';
    ELSIF v_old ->> TG_ARGV[3] IS NOT NULL AND v_new ->> TG_ARGV[3] IS NULL THEN v_action := 'restore'; END IF;
  END IF;
  FOREACH c IN ARRAY string_to_array(TG_ARGV[4], ',') LOOP
    CONTINUE WHEN v_old -> c IS NOT DISTINCT FROM v_new -> c;
    IF c = 'custom_fields' THEN
      v_labels := CASE TG_TABLE_NAME
        WHEN 'units' THEN (SELECT jsonb_object_agg(d.key, d.label) FROM public.unit_field_defs d WHERE d.tenant_id = v_tenant)
        WHEN 'drivers' THEN (SELECT jsonb_object_agg(d.key, d.label) FROM public.driver_field_defs d WHERE d.tenant_id = v_tenant)
        WHEN 'places' THEN (SELECT jsonb_object_agg(d.key, d.label) FROM public.place_field_defs d WHERE d.tenant_id = v_tenant) END;
      SELECT v_changes || coalesce(jsonb_object_agg('custom_fields.' || coalesce(v_labels ->> x.key, x.key),
               CASE WHEN TG_TABLE_NAME = 'drivers' THEN '{"changed": true}'  -- регистрийн дугаар зэрэг байж болно
                    ELSE jsonb_strip_nulls(jsonb_build_object('old', app.audit_value(v_tenant, '', v_old -> c -> x.key),
                                                              'new', app.audit_value(v_tenant, '', v_new -> c -> x.key))) END), '{}')
        INTO v_changes
        FROM (SELECT jsonb_object_keys(coalesce(v_old -> c, '{}') || coalesce(v_new -> c, '{}')) AS key) x
       WHERE v_old -> c -> x.key IS DISTINCT FROM v_new -> c -> x.key;
    ELSE
      o := app.audit_value(v_tenant, c, v_old -> c);
      n := app.audit_value(v_tenant, c, v_new -> c);
      IF o IS NOT NULL OR n IS NOT NULL THEN
        v_changes := v_changes || jsonb_build_object(c, jsonb_strip_nulls(jsonb_build_object('old', o, 'new', n)));
      END IF;
    END IF;
  END LOOP;
  IF TG_OP = 'UPDATE' THEN
    FOREACH c IN ARRAY string_to_array(TG_ARGV[5], ',') LOOP
      IF v_old -> c IS DISTINCT FROM v_new -> c THEN v_changes := v_changes || jsonb_build_object(c, '{"changed": true}'::jsonb); END IF;
    END LOOP;
  END IF;
  v_name := CASE WHEN position(':' IN TG_ARGV[2]) > 0
    THEN app.audit_name(v_tenant, split_part(TG_ARGV[2], ':', 1), (v_row ->> split_part(TG_ARGV[2], ':', 2))::uuid)
    ELSE v_row ->> TG_ARGV[2] END;
  PERFORM app.audit_write(v_tenant, TG_ARGV[0], v_row ->> TG_ARGV[1], v_name, v_action, v_changes);
  RETURN NULL;
END $$;

-- Холбоос хүснэгт (statement бүрт). Аргумент: эзэн төрөл, эзний багана, талбар, гишүүний багана, гишүүний төрөл ('' = утга өөрөө).
CREATE FUNCTION app.tg_audit_link() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT x.tenant, x.owner, jsonb_agg(jsonb_build_object('id', x.item, 'name',
             CASE WHEN TG_ARGV[4] = '' THEN x.item ELSE app.audit_name(x.tenant, TG_ARGV[4], x.item::uuid) END)) AS items
      FROM (SELECT DISTINCT (to_jsonb(c) ->> 'tenant_id')::uuid AS tenant, to_jsonb(c) ->> TG_ARGV[1] AS owner,
                   to_jsonb(c) ->> TG_ARGV[3] AS item FROM changed c) x
     GROUP BY x.tenant, x.owner
  LOOP
    PERFORM app.audit_write(r.tenant, TG_ARGV[0], r.owner, app.audit_name(r.tenant, TG_ARGV[0], r.owner::uuid), 'update',
      jsonb_build_object(TG_ARGV[2], jsonb_build_object(
        'added', CASE WHEN TG_OP = 'INSERT' THEN r.items ELSE '[]' END,
        'removed', CASE WHEN TG_OP = 'DELETE' THEN r.items ELSE '[]' END)));
  END LOOP;
  RETURN NULL;
END $$;

-- Жолоочийн оноолт: эхэлсэн = нэмсэн, дууссан = хассан.
CREATE FUNCTION app.tg_audit_assignment() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  a record;
  v_items jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN a := OLD; ELSE a := NEW; END IF;
  IF TG_OP <> 'INSERT' AND OLD.ended_at IS NOT NULL THEN RETURN NULL; END IF;
  IF TG_OP <> 'DELETE' AND (NEW.ended_at IS NULL) <> (TG_OP = 'INSERT') THEN RETURN NULL; END IF;
  v_items := jsonb_build_array(jsonb_build_object('id', a.unit_id, 'name', app.audit_name(a.tenant_id, 'unit', a.unit_id)));
  PERFORM app.audit_write(a.tenant_id, 'driver', a.driver_id::text, app.audit_name(a.tenant_id, 'driver', a.driver_id), 'update',
    jsonb_build_object('units', jsonb_build_object('added', CASE WHEN TG_OP = 'INSERT' THEN v_items ELSE '[]' END,
                                                   'removed', CASE WHEN TG_OP = 'INSERT' THEN '[]' ELSE v_items END)));
  RETURN NULL;
END $$;

REVOKE EXECUTE ON FUNCTION app.tg_audit_log_append_only(), app.audit_name(uuid, text, uuid), app.audit_value(uuid, text, jsonb),
  app.audit_merge(jsonb, jsonb), app.audit_write(uuid, text, text, text, text, jsonb), app.tg_audit_row(), app.tg_audit_link(),
  app.tg_audit_assignment() FROM PUBLIC;

DO $do$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    -- хүснэгт, төрөл, id, нэр, «устсан», талбарууд, утгагүй талбарууд, нөхцөл
    ('tenants', 'tenant', 'id', 'name', '', 'name,status,unit_limit,timezone', '', ''),
    ('users', 'user', 'id', 'display_name', '', 'email,display_name,role_id,unit_access,status', '', 'kind = ''staff'''),
    ('roles', 'role', 'id', 'name', '', 'name', '', ''),
    ('units', 'unit', 'id', 'name', 'deleted_at', 'name,plate_number,vin,type,status,external_id,icon,color,ignition_sensor,make,model,year,fuel_type,capacity_kg,custom_fields', '', ''),
    ('unit_groups', 'unit_group', 'id', 'name', '', 'name,parent_id,external_id', '', ''),
    ('unit_field_defs', 'unit_field', 'key', 'label', '', 'label,type,options', '', ''),
    ('devices', 'device', 'id', 'device_identifier', 'removed_at', 'device_identifier,unit_id,protocol,model,sim_operator', 'sim_phone,sim_iccid', ''),
    ('device_commands', 'device_command', 'id', 'unit:unit_id', '', 'command,status', '', 'status IN (''queued'', ''cancelled'')'),
    ('installation_jobs', 'installation_job', 'id', 'installer_name', '', 'status,installer_name,note,new_unit_limit,new_unit_group_id,expires_at', '', ''),
    ('drivers', 'driver', 'id', 'name', '', 'name,external_id,group_id,licence_classes,licence_expires_on,status,custom_fields', 'phone,licence_number,note,photo_id,app_login', ''),
    ('driver_field_defs', 'driver_field', 'key', 'label', '', 'label,type,options', '', ''),
    ('places', 'place', 'id', 'name', '', 'name,external_id,address,description,radius_m,color,custom_fields', 'phone,location', ''),
    ('place_field_defs', 'place_field', 'key', 'label', '', 'label,type,options', '', ''),
    ('geofences', 'geofence', 'id', 'name', '', 'name,external_id,kind,radius_m,width_m,color,description', 'geometry', ''),
    ('geofence_groups', 'geofence_group', 'id', 'name', '', 'name', '', ''),
    ('alert_rules', 'alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units', '', ''),
    ('api_keys', 'api_key', 'id', 'name', 'revoked_at', 'name,scopes,unit_access,allowed_ips,expires_at', 'renewed_at', ''),
    ('webhooks', 'webhook', 'id', 'name', '', 'name,enabled,events,min_severity,include_location', 'url,secret_encrypted', ''),
    ('report_templates', 'report_template', 'id', 'name', '', 'name,period,tables,scope,options', '', ''),
    ('report_schedules', 'report_schedule', 'id', 'report_template:template_id', '', 'template_id,frequency,weekday,month_day,hour,enabled', '', ''),
    ('routes', 'route', 'id', 'unit:unit_id', '', 'unit_id,service_date,start_at,start_name,return_to_start,note', '', '')
  ) v (tbl, typ, id, nam, gone, cols, opaque, cond) LOOP
    -- UPDATE OF: «сүүлд орсон», маршрутын явц зэрэг байнгын бичилтэд trigger огт ажиллахгүй.
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT ON public.%I FOR EACH ROW %s EXECUTE FUNCTION app.tg_audit_row(%L,%L,%L,%L,%L,%L)',
      t.tbl || '_audit_ins', t.tbl, CASE WHEN t.cond <> '' THEN 'WHEN (NEW.' || t.cond || ')' END, t.typ, t.id, t.nam, t.gone, t.cols, t.opaque);
    EXECUTE format('CREATE TRIGGER %I AFTER UPDATE OF %s ON public.%I FOR EACH ROW %s EXECUTE FUNCTION app.tg_audit_row(%L,%L,%L,%L,%L,%L)',
      t.tbl || '_audit_upd', concat_ws(',', t.cols, nullif(t.opaque, ''), nullif(t.gone, '')), t.tbl,
      CASE WHEN t.cond <> '' THEN 'WHEN (NEW.' || t.cond || ')' END, t.typ, t.id, t.nam, t.gone, t.cols, t.opaque);
    EXECUTE format('CREATE TRIGGER %I AFTER DELETE ON public.%I FOR EACH ROW %s EXECUTE FUNCTION app.tg_audit_row(%L,%L,%L,%L,%L,%L)',
      t.tbl || '_audit_del', t.tbl, CASE WHEN t.cond <> '' THEN 'WHEN (OLD.' || t.cond || ')' END, t.typ, t.id, t.nam, t.gone, t.cols, t.opaque);
  END LOOP;

  FOR t IN SELECT * FROM (VALUES
    ('role_permissions', 'role', 'role_id', 'permissions', 'permission', ''),
    ('user_unit_groups', 'user', 'user_id', 'groups', 'group_id', 'unit_group'),
    ('unit_group_members', 'unit_group', 'group_id', 'units', 'unit_id', 'unit'),
    ('geofence_group_members', 'geofence_group', 'group_id', 'geofences', 'geofence_id', 'geofence'),
    ('api_key_groups', 'api_key', 'api_key_id', 'groups', 'group_id', 'unit_group'),
    ('alert_rule_units', 'alert_rule', 'rule_id', 'units', 'unit_id', 'unit'),
    ('alert_rule_unit_groups', 'alert_rule', 'rule_id', 'groups', 'group_id', 'unit_group'),
    ('alert_rule_geofences', 'alert_rule', 'rule_id', 'geofences', 'geofence_id', 'geofence'),
    ('alert_rule_geofence_groups', 'alert_rule', 'rule_id', 'geofence_groups', 'group_id', 'geofence_group'),
    ('report_schedule_recipients', 'report_schedule', 'schedule_id', 'recipients', 'user_id', 'user'),
    ('route_stop_orders', 'route', 'route_id', 'orders', 'order_id', 'order')
  ) v (tbl, typ, owner, field, item, kind) LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT ON public.%I REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_link(%L,%L,%L,%L,%L)',
      t.tbl || '_audit_ins', t.tbl, t.typ, t.owner, t.field, t.item, t.kind);
    EXECUTE format('CREATE TRIGGER %I AFTER DELETE ON public.%I REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_link(%L,%L,%L,%L,%L)',
      t.tbl || '_audit_del', t.tbl, t.typ, t.owner, t.field, t.item, t.kind);
  END LOOP;
END $do$;

CREATE TRIGGER driver_assignments_audit AFTER INSERT OR DELETE OR UPDATE OF ended_at ON driver_assignments
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_assignment();

-- migrate:down
DROP FUNCTION app.tg_audit_assignment() CASCADE;
DROP FUNCTION app.tg_audit_link() CASCADE;
DROP FUNCTION app.tg_audit_row() CASCADE;
DROP TABLE audit_log;
DROP FUNCTION app.audit_write(uuid, text, text, text, text, jsonb);
DROP FUNCTION app.audit_merge(jsonb, jsonb);
DROP FUNCTION app.audit_value(uuid, text, jsonb);
DROP FUNCTION app.audit_name(uuid, text, uuid);
DROP FUNCTION app.tg_audit_log_append_only();
