-- M02 [P1]: өглөөний товч мэдээ (ADR-0050). Админ сонгосон хэрэглэгчдэдээ асаана, анхнаасаа хэнд ч асаалтгүй.
-- Дарааллаар: энэ migration → `reports`, `notify` процесс → API → вэб.

-- migrate:up
ALTER TABLE users
  ADD COLUMN morning_brief boolean NOT NULL DEFAULT false,
  -- Асаасан мөч: 07:30-аас хойш асаавал тэр өдрийнх нь явахгүй.
  ADD COLUMN morning_brief_at timestamptz;
DROP TRIGGER users_audit_upd ON users;
CREATE TRIGGER users_audit_upd AFTER UPDATE OF email, display_name, role_id, unit_access, status, morning_brief ON users
  FOR EACH ROW WHEN (new.kind = 'staff')
  EXECUTE FUNCTION app.tg_audit_row('user', 'id', 'display_name', '', 'email,display_name,role_id,unit_access,status,morning_brief', '');

CREATE TABLE morning_briefs (
  tenant_id  uuid        NOT NULL,
  user_id    uuid        NOT NULL,
  -- Хүлээн авагчийн цагаар.
  day        date        NOT NULL,
  -- skipped: анхаарах зүйл алга, эсвэл энэ хооронд хаасан, цуцалсан.
  state      text        NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed', 'skipped')),
  attempts   integer     NOT NULL DEFAULT 0,
  due_at     timestamptz DEFAULT now(),
  error      text        CHECK (length(error) <= 100),
  -- Нэг хоног мессеж ирүүлээгүй машинууд. NULL — шалгаж чадаагүй.
  silent     uuid[],
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  PRIMARY KEY (tenant_id, user_id, day),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX morning_briefs_due_idx ON morning_briefs (due_at) WHERE state = 'pending';
ALTER TABLE morning_briefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE morning_briefs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON morning_briefs TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY reports_writer_all ON morning_briefs TO gps_reports_writer USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON morning_briefs TO gps_reports_writer;

CREATE POLICY reports_writer_read ON devices FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON user_notification_settings FOR SELECT TO gps_reports_writer USING (true);
GRANT SELECT (tenant_id, unit_id, installed_at, removed_at) ON devices TO gps_reports_writer;
GRANT SELECT (tenant_id, user_id, telegram_enabled, telegram_chat_id, quiet_from, quiet_to) ON user_notification_settings TO gps_reports_writer;
GRANT SELECT (timezone, morning_brief, morning_brief_at) ON users TO gps_reports_writer;
GRANT SELECT (licence_expires_on) ON drivers TO gps_reports_writer;
GRANT SELECT (fired_at, assignee_id, recompute_id) ON alerts TO gps_reports_writer;

-- Одоо илгээх ёстой, өнөөдөр хараахан дараалалд ороогүй хүмүүс. `late` — эхлэх цагаас хойш өнгөрсөн.
CREATE FUNCTION app.morning_briefs_due() RETURNS TABLE (tenant_id uuid, user_id uuid, day date, late interval)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT x.tenant_id, x.id, x.day, x.local - x.start
    FROM (
      SELECT u.tenant_id, u.id, z.local, z.local::date AS day, u.morning_brief_at AT TIME ZONE coalesce(u.timezone, t.timezone) AS enabled,
             z.local::date + CASE
               WHEN s.quiet_from < s.quiet_to AND time '07:30' >= s.quiet_from AND time '07:30' < s.quiet_to THEN s.quiet_to
               WHEN s.quiet_from > s.quiet_to AND (time '07:30' >= s.quiet_from OR time '07:30' < s.quiet_to) THEN s.quiet_to
               ELSE time '07:30' END AS start
        FROM public.users u
        JOIN public.tenants t ON t.id = u.tenant_id AND t.status = 'active'
        LEFT JOIN public.user_notification_settings s ON s.tenant_id = u.tenant_id AND s.user_id = u.id
        CROSS JOIN LATERAL (SELECT now() AT TIME ZONE coalesce(u.timezone, t.timezone) AS local) z
       WHERE u.morning_brief AND u.status = 'active' AND u.email IS NOT NULL) x
   WHERE x.local >= x.start AND x.local < x.start + interval '2 hours 30 minutes' AND coalesce(x.enabled < x.start, true)
     -- Чимээгүй цаг нь үдээс хойш дуусвал «өглөөний» мэдээ биш болно.
     AND x.start < x.day + interval '12 hours'
     AND NOT EXISTS (SELECT 1 FROM public.morning_briefs b WHERE b.tenant_id = x.tenant_id AND b.user_id = x.id AND b.day = x.day)
$$;
CREATE FUNCTION app.morning_brief_tenants() RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT DISTINCT d.tenant_id FROM app.morning_briefs_due() d
$$;

-- p_heard: сүүлийн хоногт мессеж ирүүлсэн машинууд. NULL (ClickHouse хариу өгөөгүй) бол 15 минут хүлээнэ.
CREATE FUNCTION app.queue_morning_briefs(p_tenant uuid, p_heard uuid[]) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_silent uuid[];
  v_n      integer;
BEGIN
  DELETE FROM public.morning_briefs b WHERE b.tenant_id = p_tenant AND b.day < current_date - 30;
  IF p_heard IS NOT NULL THEN
    -- «Мэдээлэл ирээгүй машин» хуудастай ижил: идэвхтэй машин, хоногоос өмнө суурилуулсан төхөөрөмжтэй.
    SELECT coalesce(array_agg(un.id), '{}') INTO v_silent FROM public.units un
     WHERE un.tenant_id = p_tenant AND un.status = 'active'
       AND (SELECT max(d.installed_at) FROM public.devices d
             WHERE d.tenant_id = p_tenant AND d.unit_id = un.id AND d.removed_at IS NULL) < now() - interval '1 day'
       AND NOT EXISTS (SELECT 1 FROM unnest(p_heard) h (id) WHERE h.id = un.id);
  END IF;
  INSERT INTO public.morning_briefs (tenant_id, user_id, day, silent)
  SELECT d.tenant_id, d.user_id, d.day, v_silent FROM app.morning_briefs_due() d
   WHERE d.tenant_id = p_tenant AND (p_heard IS NOT NULL OR d.late >= interval '15 minutes')
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- Энэ хүний харах эрхтэй зүйлсээс анхаарах нь. Юу ч байхгүй бол `{}`.
CREATE FUNCTION app.morning_brief_content(p_tenant uuid, p_user uuid, p_silent uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_access text;
  v_role   uuid;
  v_today  date;
  v_units  uuid[];
  v_perms  text[];
  v_out    jsonb := '{}';
  v_part   jsonb;
BEGIN
  SELECT u.unit_access, u.role_id, (now() AT TIME ZONE t.timezone)::date INTO v_access, v_role, v_today
    FROM public.users u JOIN public.tenants t ON t.id = u.tenant_id AND t.status = 'active'
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.status = 'active';
  IF NOT FOUND THEN RETURN v_out; END IF;
  SELECT coalesce(array_agg(rp.permission::text), '{}') INTO v_perms FROM public.role_permissions rp
   WHERE rp.tenant_id = p_tenant AND rp.role_id = v_role;
  -- app.visible_unit_ids-тэй ижил дүрэм: энд байгууллагын session алга.
  WITH RECURSIVE grp AS (
    SELECT g.group_id AS id FROM public.user_unit_groups g WHERE g.tenant_id = p_tenant AND g.user_id = p_user
    UNION
    SELECT c.id FROM public.unit_groups c JOIN grp ON c.parent_id = grp.id WHERE c.tenant_id = p_tenant
  )
  SELECT coalesce(array_agg(un.id), '{}') INTO v_units FROM public.units un
   WHERE un.tenant_id = p_tenant AND un.status <> 'deleted'
     AND (v_access = 'all' OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN grp ON grp.id = m.group_id
                                       WHERE m.tenant_id = p_tenant AND m.unit_id = un.id));

  IF 'positions.view' = ANY (v_perms) AND app.module_active(p_tenant, 'alerts') THEN
    WITH a AS (
      SELECT x.severity, x.assignee_id FROM public.alerts x
       WHERE x.tenant_id = p_tenant AND x.fired_at > now() - interval '1 day' AND x.acknowledged_at IS NULL
         AND x.superseded_at IS NULL AND x.recompute_id IS NULL AND x.unit_id = ANY (v_units)
    ), o AS (
      SELECT u.display_name AS name, count(*)::integer AS n FROM a JOIN public.users u ON u.tenant_id = p_tenant AND u.id = a.assignee_id
       GROUP BY u.id, u.display_name
    )
    SELECT jsonb_build_object('total', count(*), 'critical', count(*) FILTER (WHERE a.severity = 'critical'),
             'unassigned', count(*) FILTER (WHERE a.assignee_id IS NULL),
             'owners', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'n', o.n) ORDER BY o.n DESC, o.name), '[]') FROM o))
      INTO v_part FROM a HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('alerts', v_part); END IF;
  END IF;

  IF 'orders.manage' = ANY (v_perms) AND app.module_active(p_tenant, 'delivery') THEN
    v_part := NULL;
    WITH late AS (
      SELECT un.id, un.name FROM public.orders o
        LEFT JOIN public.routes r ON r.tenant_id = o.tenant_id AND r.id = o.route_id
        LEFT JOIN public.units un ON un.tenant_id = r.tenant_id AND un.id = r.unit_id
       WHERE o.tenant_id = p_tenant AND o.status IN ('new', 'assigned', 'accepted', 'in_progress') AND o.dropoff_to < now()
         AND (o.route_id IS NULL OR un.id = ANY (v_units) OR (v_access = 'all' AND un.status = 'deleted'))
    )
    SELECT jsonb_build_object('total', count(*), 'machines', count(DISTINCT l.id),
             'units', (SELECT coalesce(jsonb_agg(z.name ORDER BY z.name), '[]') FROM (SELECT DISTINCT y.id, y.name FROM late y WHERE y.id IS NOT NULL ORDER BY y.name LIMIT 3) z))
      INTO v_part FROM late l HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('orders', v_part); END IF;
  END IF;

  IF 'positions.view' = ANY (v_perms) AND cardinality(v_units) > 0 THEN
    v_part := NULL;
    IF p_silent IS NULL THEN
      v_part := '{"unknown": true}';
    ELSE
      SELECT jsonb_build_object('total', count(*), 'machines', count(*), 'units', jsonb_agg(z.name ORDER BY z.name) FILTER (WHERE z.k <= 3)) INTO v_part
        FROM (SELECT un.name, row_number() OVER (ORDER BY un.name, un.id) AS k FROM public.units un
               WHERE un.tenant_id = p_tenant AND un.status = 'active' AND un.id = ANY (p_silent) AND un.id = ANY (v_units)) z HAVING count(*) > 0;
    END IF;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('silent', v_part); END IF;
  END IF;

  IF 'drivers.view' = ANY (v_perms) THEN
    v_part := NULL;
    SELECT jsonb_build_object('total', count(DISTINCT z.driver_id), 'machines', count(*), 'units', jsonb_agg(z.name ORDER BY z.name) FILTER (WHERE z.k <= 3)) INTO v_part
      FROM (SELECT a.driver_id, un.name, row_number() OVER (ORDER BY un.name, un.id) AS k
              FROM public.driver_assignments a
              JOIN public.drivers d ON d.tenant_id = a.tenant_id AND d.id = a.driver_id AND d.licence_expires_on < v_today
              JOIN public.units un ON un.tenant_id = a.tenant_id AND un.id = a.unit_id
             WHERE a.tenant_id = p_tenant AND a.ended_at IS NULL AND a.unit_id = ANY (v_units)) z HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('licences', v_part); END IF;
  END IF;

  IF 'units.configure' = ANY (v_perms) THEN
    v_part := NULL;
    WITH doc AS (
      SELECT un.id, un.name FROM public.unit_documents d JOIN public.units un ON un.tenant_id = d.tenant_id AND un.id = d.unit_id
       WHERE d.tenant_id = p_tenant AND d.unit_id = ANY (v_units) AND d.expires_on < v_today
         AND NOT EXISTS (SELECT 1 FROM public.unit_documents n
                          WHERE n.tenant_id = d.tenant_id AND n.unit_id = d.unit_id AND n.kind = d.kind
                            AND lower(coalesce(n.title, '')) = lower(coalesce(d.title, '')) AND (n.expires_on, n.id) > (d.expires_on, d.id))
    )
    SELECT jsonb_build_object('total', count(*), 'machines', count(DISTINCT c.id),
             'units', (SELECT jsonb_agg(z.name ORDER BY z.name) FROM (SELECT DISTINCT y.id, y.name FROM doc y ORDER BY y.name LIMIT 3) z))
      INTO v_part FROM doc c HAVING count(*) > 0;
    IF v_part IS NOT NULL THEN v_out := v_out || jsonb_build_object('documents', v_part); END IF;
  END IF;
  RETURN v_out;
END $$;

CREATE FUNCTION app.claim_morning_briefs(p_limit integer)
  RETURNS TABLE (tenant_id uuid, user_id uuid, day text, attempt integer, email text, name text, chat_id text, content jsonb)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  g record;
BEGIN
  -- Өдрийн дунд ирсэн «өглөөний» мэдээ хэрэггүй.
  UPDATE public.morning_briefs b SET state = 'failed', error = coalesce(b.error, 'email_service'), due_at = NULL
   WHERE b.state = 'pending' AND b.due_at <= now() AND b.created_at < now() - interval '3 hours';
  FOR g IN
    SELECT b.tenant_id, b.user_id, b.day, b.attempts, b.silent FROM public.morning_briefs b
     WHERE b.state = 'pending' AND b.due_at <= now() ORDER BY b.due_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  LOOP
    SELECT u.email, u.display_name, CASE WHEN s.telegram_enabled THEN s.telegram_chat_id::text END, app.morning_brief_content(g.tenant_id, g.user_id, g.silent)
      INTO email, name, chat_id, content
      FROM public.users u LEFT JOIN public.user_notification_settings s ON s.tenant_id = u.tenant_id AND s.user_id = u.id
     WHERE u.tenant_id = g.tenant_id AND u.id = g.user_id AND u.morning_brief AND u.email IS NOT NULL;
    IF NOT FOUND OR content = '{}' THEN
      UPDATE public.morning_briefs b SET state = 'skipped', due_at = NULL WHERE b.tenant_id = g.tenant_id AND b.user_id = g.user_id AND b.day = g.day;
      CONTINUE;
    END IF;
    UPDATE public.morning_briefs b SET attempts = b.attempts + 1, due_at = now() + interval '2 minutes'
     WHERE b.tenant_id = g.tenant_id AND b.user_id = g.user_id AND b.day = g.day;
    tenant_id := g.tenant_id; user_id := g.user_id; day := g.day::text; attempt := g.attempts + 1;
    RETURN NEXT;
  END LOOP;
END $$;

-- Бүтэлгүйтвэл 1, 4, 16, 60, 60 минутын дараа; 6 дахь оролдлого сүүлийнх (finish_document_mail-тай ижил).
CREATE FUNCTION app.finish_morning_brief(p_tenant uuid, p_user uuid, p_day date, p_attempt integer, p_ok boolean,
                                         p_permanent boolean, p_error text) RETURNS text
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.morning_briefs m
       SET state = CASE WHEN p_ok THEN 'sent' WHEN p_permanent OR m.attempts >= 6 THEN 'failed' ELSE 'pending' END,
           error = left(p_error, 100), sent_at = CASE WHEN p_ok THEN now() END,
           due_at = CASE WHEN NOT p_ok AND NOT p_permanent AND m.attempts < 6
                         THEN now() + least(interval '1 hour', interval '1 minute' * power(4, m.attempts - 1)) END
     WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.day = p_day AND m.state = 'pending' AND m.attempts = p_attempt
    RETURNING m.state
  ) SELECT coalesce((SELECT CASE state WHEN 'pending' THEN 'retry' ELSE state END FROM upd), 'stale')
$$;
CREATE FUNCTION app.morning_brief_backlog() RETURNS TABLE (pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*), coalesce(greatest(extract(epoch FROM now() - min(m.due_at)), 0), 0)::double precision
    FROM public.morning_briefs m WHERE m.state = 'pending'
$$;

GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.morning_briefs_due() OWNER TO gps_reports_writer;
ALTER FUNCTION app.morning_brief_tenants() OWNER TO gps_reports_writer;
ALTER FUNCTION app.queue_morning_briefs(uuid, uuid[]) OWNER TO gps_reports_writer;
ALTER FUNCTION app.morning_brief_content(uuid, uuid, uuid[]) OWNER TO gps_reports_writer;
ALTER FUNCTION app.claim_morning_briefs(integer) OWNER TO gps_reports_writer;
ALTER FUNCTION app.finish_morning_brief(uuid, uuid, date, integer, boolean, boolean, text) OWNER TO gps_reports_writer;
ALTER FUNCTION app.morning_brief_backlog() OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION app.morning_briefs_due(),
  app.morning_brief_tenants(),
  app.queue_morning_briefs(uuid, uuid[]),
  app.morning_brief_content(uuid, uuid, uuid[]),
  app.claim_morning_briefs(integer),
  app.finish_morning_brief(uuid, uuid, date, integer, boolean, boolean, text),
  app.morning_brief_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.morning_brief_tenants(), app.queue_morning_briefs(uuid, uuid[]) TO gps_reports;
GRANT EXECUTE ON FUNCTION app.claim_morning_briefs(integer), app.morning_brief_backlog(),
  app.finish_morning_brief(uuid, uuid, date, integer, boolean, boolean, text) TO gps_notify;

-- Гэрээ дуусахад хамт устана.
CREATE POLICY purge_writer_read ON morning_briefs FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON morning_briefs FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON morning_briefs TO gps_purge_writer;
CREATE OR REPLACE FUNCTION app.tenant_purge_tables()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT ARRAY[
    'announcement_reads', 'support_mails', 'tenant_flags', 'support_views', 'tenant_usage_days', 'support_messages', 'support_tickets', 'unit_template_units', 'unit_templates', 'alert_recomputes', 'alert_actions', 'alert_deliveries', 'alert_rule_geofence_groups', 'alert_rule_geofences', 'alert_rule_unit_groups', 'alert_rule_units',
    'alerts', 'api_key_groups', 'api_key_usage', 'api_key_reads', 'chat_messages', 'data_export_files', 'data_export_links', 'delivery_proof_files',
    'device_commands', 'driver_actions', 'driver_app_invites', 'driver_assignment_log', 'driver_assignments', 'driver_field_defs',
    'driver_pushes', 'driver_units', 'geofence_group_members', 'installation_devices', 'installation_events', 'installation_invites', 'installation_photos',
    'invoice_mails', 'login_events', 'module_requests', 'order_counters', 'place_field_defs', 'place_photos', 'report_runs',
    'report_schedule_recipients', 'role_permissions', 'route_stop_orders', 'unit_document_files', 'unit_document_mails',
    'unit_document_reminders', 'unit_drive_factors', 'unit_field_defs', 'unit_group_members', 'unit_photos', 'unit_sensors', 'user_devices',
    'user_login_mails', 'morning_briefs', 'user_notification_settings', 'user_push_devices', 'user_unit_groups', 'alert_rule_versions', 'chat_threads',
    'data_exports', 'delivery_proofs', 'devices', 'driver_push_devices', 'geofence_groups', 'geofences', 'installation_job_units',
    'order_files', 'report_schedules', 'route_stops', 'unit_documents', 'user_sessions', 'webhooks', 'alert_rules', 'drivers',
    'installation_jobs', 'order_events', 'report_templates', 'api_keys', 'orders', 'unit_groups', 'places', 'routes', 'units', 'users', 'roles',
    -- Дээрх устгал бүр мөр нэмдэг тул хамгийн сүүлд.
    'audit_log']
$function$;

-- migrate:down
CREATE OR REPLACE FUNCTION app.tenant_purge_tables()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT ARRAY[
    'announcement_reads', 'support_mails', 'tenant_flags', 'support_views', 'tenant_usage_days', 'support_messages', 'support_tickets', 'unit_template_units', 'unit_templates', 'alert_recomputes', 'alert_actions', 'alert_deliveries', 'alert_rule_geofence_groups', 'alert_rule_geofences', 'alert_rule_unit_groups', 'alert_rule_units',
    'alerts', 'api_key_groups', 'api_key_usage', 'api_key_reads', 'chat_messages', 'data_export_files', 'data_export_links', 'delivery_proof_files',
    'device_commands', 'driver_actions', 'driver_app_invites', 'driver_assignment_log', 'driver_assignments', 'driver_field_defs',
    'driver_pushes', 'driver_units', 'geofence_group_members', 'installation_devices', 'installation_events', 'installation_invites', 'installation_photos',
    'invoice_mails', 'login_events', 'module_requests', 'order_counters', 'place_field_defs', 'place_photos', 'report_runs',
    'report_schedule_recipients', 'role_permissions', 'route_stop_orders', 'unit_document_files', 'unit_document_mails',
    'unit_document_reminders', 'unit_drive_factors', 'unit_field_defs', 'unit_group_members', 'unit_photos', 'unit_sensors', 'user_devices',
    'user_login_mails', 'user_notification_settings', 'user_push_devices', 'user_unit_groups', 'alert_rule_versions', 'chat_threads',
    'data_exports', 'delivery_proofs', 'devices', 'driver_push_devices', 'geofence_groups', 'geofences', 'installation_job_units',
    'order_files', 'report_schedules', 'route_stops', 'unit_documents', 'user_sessions', 'webhooks', 'alert_rules', 'drivers',
    'installation_jobs', 'order_events', 'report_templates', 'api_keys', 'orders', 'unit_groups', 'places', 'routes', 'units', 'users', 'roles',
    -- Дээрх устгал бүр мөр нэмдэг тул хамгийн сүүлд.
    'audit_log']
$function$;
DROP FUNCTION app.morning_brief_backlog();
DROP FUNCTION app.finish_morning_brief(uuid, uuid, date, integer, boolean, boolean, text);
DROP FUNCTION app.claim_morning_briefs(integer);
DROP FUNCTION app.morning_brief_content(uuid, uuid, uuid[]);
DROP FUNCTION app.queue_morning_briefs(uuid, uuid[]);
DROP FUNCTION app.morning_brief_tenants();
DROP FUNCTION app.morning_briefs_due();
DROP TABLE morning_briefs;
REVOKE SELECT (fired_at, assignee_id, recompute_id) ON alerts FROM gps_reports_writer;
REVOKE SELECT (licence_expires_on) ON drivers FROM gps_reports_writer;
REVOKE SELECT (timezone, morning_brief, morning_brief_at) ON users FROM gps_reports_writer;
REVOKE SELECT (tenant_id, user_id, telegram_enabled, telegram_chat_id, quiet_from, quiet_to) ON user_notification_settings FROM gps_reports_writer;
REVOKE SELECT (tenant_id, unit_id, installed_at, removed_at) ON devices FROM gps_reports_writer;
DROP POLICY reports_writer_read ON user_notification_settings;
DROP POLICY reports_writer_read ON devices;
DROP TRIGGER users_audit_upd ON users;
CREATE TRIGGER users_audit_upd AFTER UPDATE OF email, display_name, role_id, unit_access, status ON users
  FOR EACH ROW WHEN (new.kind = 'staff')
  EXECUTE FUNCTION app.tg_audit_row('user', 'id', 'display_name', '', 'email,display_name,role_id,unit_access,status', '');
ALTER TABLE users DROP COLUMN morning_brief, DROP COLUMN morning_brief_at;
