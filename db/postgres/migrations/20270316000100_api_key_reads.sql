-- API түлхүүрээр гадагш гарсан өгөгдлийн бүртгэл (M09, ADR-0047). Дарааллаар: энэ migration → notify → API → вэб.

-- migrate:up
CREATE TABLE api_key_reads (
  id         uuid        NOT NULL DEFAULT gen_random_uuid(),
  tenant_id  uuid        NOT NULL,
  api_key_id uuid        NOT NULL,
  day        date        NOT NULL,   -- байгууллагын цагийн бүсээр
  kind       text        NOT NULL CHECK (kind IN ('units', 'groups', 'states', 'tracks', 'trips', 'alerts', 'drivers', 'geofences', 'orders', 'order_files')),
  data_from  date,                   -- асуусан хугацаа; хугацаагүй өгөгдөлд NULL
  data_to    date,
  first_at   timestamptz NOT NULL,   -- өөрчлөгдөхгүй: жагсаалтын эрэмбэ
  last_at    timestamptz NOT NULL,
  requests   bigint      NOT NULL CHECK (requests > 0),
  records    bigint      NOT NULL CHECK (records >= 0),
  unit_ids   uuid[]      NOT NULL DEFAULT '{}',   -- буцаасан машинууд, давхардалгүй
  ips        inet[]      NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, api_key_id, day, kind, data_from, data_to),
  FOREIGN KEY (tenant_id, api_key_id) REFERENCES api_keys (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX api_key_reads_list_idx ON api_key_reads (tenant_id, day DESC, first_at DESC, id DESC);
CREATE INDEX api_key_reads_day_idx ON api_key_reads (day);

ALTER TABLE api_key_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_key_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON api_key_reads TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
REVOKE ALL ON api_key_reads FROM PUBLIC, gps_app;
-- DELETE байхгүй: апп бичсэнээ устгахгүй.
GRANT SELECT, INSERT, UPDATE (last_at, requests, records, unit_ids, ips) ON api_key_reads TO gps_app;

-- 1 жилээс хуучныг notify процесс цаг тутам устгана (`app.purge_audit_log`-той ижил).
CREATE POLICY notify_writer_expired_read ON api_key_reads FOR SELECT TO gps_notify_writer USING (day < (now() - interval '1 year')::date);
CREATE POLICY notify_writer_expired_delete ON api_key_reads FOR DELETE TO gps_notify_writer USING (day < (now() - interval '1 year')::date);
GRANT SELECT (ctid, day), DELETE ON api_key_reads TO gps_notify_writer;
CREATE FUNCTION app.purge_api_key_reads(p_limit integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_n integer;
BEGIN
  -- FOR UPDATE хэрэггүй: жилийн өмнөх өдрийн мөр өөрчлөгдөхгүй.
  DELETE FROM public.api_key_reads r WHERE r.ctid = ANY (ARRAY(
    SELECT o.ctid FROM public.api_key_reads o WHERE o.day < (now() - interval '1 year')::date ORDER BY o.day LIMIT p_limit));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
GRANT CREATE ON SCHEMA app TO gps_notify_writer;
ALTER FUNCTION app.purge_api_key_reads(integer) OWNER TO gps_notify_writer;
REVOKE CREATE ON SCHEMA app FROM gps_notify_writer;
REVOKE EXECUTE ON FUNCTION app.purge_api_key_reads(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_api_key_reads(integer) TO gps_notify;

-- Гэрээ дуусахад хамт устана.
CREATE POLICY purge_writer_read ON api_key_reads FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON api_key_reads FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON api_key_reads TO gps_purge_writer;
CREATE OR REPLACE FUNCTION app.tenant_purge_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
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
$$;

-- migrate:down
CREATE OR REPLACE FUNCTION app.tenant_purge_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY[
    'announcement_reads', 'support_mails', 'tenant_flags', 'support_views', 'tenant_usage_days', 'support_messages', 'support_tickets', 'unit_template_units', 'unit_templates', 'alert_recomputes', 'alert_actions', 'alert_deliveries', 'alert_rule_geofence_groups', 'alert_rule_geofences', 'alert_rule_unit_groups', 'alert_rule_units',
    'alerts', 'api_key_groups', 'api_key_usage', 'chat_messages', 'data_export_files', 'data_export_links', 'delivery_proof_files',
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
$$;
DROP FUNCTION app.purge_api_key_reads(integer);
DROP TABLE api_key_reads;
