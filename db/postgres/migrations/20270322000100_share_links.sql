-- migrate:up
-- Байршил хуваалцах холбоос (M07, ADR-0054): нэг машин эсвэл нэг захиалга, хугацаатай. Санд зөвхөн token-ы SHA-256.

CREATE TABLE share_links (
  id         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  unit_id    uuid,
  order_id   uuid,
  -- Зочинд харагдах нэр: үүсгэсэн хүн өөрөө бичнэ.
  title      text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 100),
  token_hash bytea       NOT NULL CHECK (length(token_hash) = 32),
  created_by uuid        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  opened_at  timestamptz, -- сүүлд нээсэн
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT share_links_target_check CHECK (num_nonnulls(unit_id, order_id) = 1),
  CONSTRAINT share_links_expiry_check CHECK (expires_at > created_at AND expires_at <= created_at + interval '31 days')
);
CREATE INDEX share_links_list_idx ON share_links (tenant_id, created_at DESC, id DESC);
CREATE INDEX share_links_unit_idx ON share_links (tenant_id, unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX share_links_order_idx ON share_links (tenant_id, order_id) WHERE order_id IS NOT NULL;
CREATE INDEX share_links_created_by_idx ON share_links (tenant_id, created_by);

ALTER TABLE share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE share_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON share_links TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY purge_writer_read ON share_links FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON share_links FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON share_links TO gps_purge_writer;
GRANT SELECT, INSERT, UPDATE (revoked_at, opened_at) ON share_links TO gps_app;

CREATE TRIGGER share_links_audit_ins AFTER INSERT ON share_links FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('share_link', 'id', 'title', '', 'title,unit_id,expires_at', '');
CREATE TRIGGER share_links_audit_upd AFTER UPDATE OF revoked_at ON share_links FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('share_link', 'id', 'title', 'revoked_at', 'title,unit_id,expires_at', '');

CREATE OR REPLACE FUNCTION app.tenant_purge_tables()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT ARRAY[
    'share_links', 'announcement_reads', 'support_mails', 'tenant_flags', 'support_views', 'tenant_usage_days', 'support_messages', 'support_tickets', 'unit_template_units', 'unit_templates', 'alert_recomputes', 'alert_actions', 'alert_deliveries', 'alert_rule_geofence_groups', 'alert_rule_geofences', 'alert_rule_unit_groups', 'alert_rule_units',
    'alerts', 'api_key_groups', 'api_key_usage', 'api_key_reads', 'chat_messages', 'data_export_files', 'data_export_links', 'delivery_proof_files',
    'device_commands', 'driver_actions', 'driver_app_invites', 'driver_assignment_log', 'driver_assignments', 'driver_field_defs',
    'driver_pushes', 'driver_units', 'geofence_group_members', 'installation_devices', 'installation_events', 'installation_invites', 'installation_photos',
    'invoice_mails', 'login_events', 'module_requests', 'order_counters', 'place_field_defs', 'place_photos', 'report_runs',
    'report_schedule_recipients', 'role_permissions', 'route_stop_orders', 'unit_document_files', 'unit_document_mails',
    'unit_document_reminders', 'maintenance_mails', 'maintenance_reminders', 'maintenance_records', 'maintenance_plans',
    'unit_usage_days', 'unit_usage_state', 'unit_drive_factors', 'unit_field_defs', 'unit_group_members', 'unit_photos', 'unit_sensors', 'user_devices',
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
    'unit_document_reminders', 'maintenance_mails', 'maintenance_reminders', 'maintenance_records', 'maintenance_plans',
    'unit_usage_days', 'unit_usage_state', 'unit_drive_factors', 'unit_field_defs', 'unit_group_members', 'unit_photos', 'unit_sensors', 'user_devices',
    'user_login_mails', 'morning_briefs', 'user_notification_settings', 'user_push_devices', 'user_unit_groups', 'alert_rule_versions', 'chat_threads',
    'data_exports', 'delivery_proofs', 'devices', 'driver_push_devices', 'geofence_groups', 'geofences', 'installation_job_units',
    'order_files', 'report_schedules', 'route_stops', 'unit_documents', 'user_sessions', 'webhooks', 'alert_rules', 'drivers',
    'installation_jobs', 'order_events', 'report_templates', 'api_keys', 'orders', 'unit_groups', 'places', 'routes', 'units', 'users', 'roles',
    -- Дээрх устгал бүр мөр нэмдэг тул хамгийн сүүлд.
    'audit_log']
$function$;
DROP TABLE share_links;
