-- Жолооч аппаасаа өөрөө сонгож болох машин (M04 [P1], M10). Мөргүй жолоочид зөвхөн диспетчер машин оноона.
-- Оноолт өөрөө `app.assign_driver(…, 'app')`-аар, түүх нь driver_assignment_log-д.

-- migrate:up
CREATE TABLE driver_units (
  tenant_id  uuid NOT NULL,
  driver_id  uuid NOT NULL,
  unit_id    uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, driver_id, unit_id),
  FOREIGN KEY (tenant_id, driver_id) REFERENCES drivers (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX driver_units_unit_idx ON driver_units (tenant_id, unit_id);

ALTER TABLE driver_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_units FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON driver_units TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, DELETE ON driver_units TO gps_app;

-- Аль машиныг авч болох нь маршрут, харилцагчийн мэдээлэл нээдэг эрх тул үйлдлийн бүртгэлд орно.
CREATE TRIGGER driver_units_audit_ins AFTER INSERT ON driver_units REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_link('driver', 'driver_id', 'choice_units', 'unit_id', 'unit');
CREATE TRIGGER driver_units_audit_del AFTER DELETE ON driver_units REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_link('driver', 'driver_id', 'choice_units', 'unit_id', 'unit');

-- Гэрээ дуусахад хамт устана.
CREATE POLICY purge_writer_read ON driver_units FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON driver_units FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, DELETE ON driver_units TO gps_purge_writer;
CREATE OR REPLACE FUNCTION app.tenant_purge_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY[
    'alert_actions', 'alert_deliveries', 'alert_rule_geofence_groups', 'alert_rule_geofences', 'alert_rule_unit_groups', 'alert_rule_units',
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

-- migrate:down
CREATE OR REPLACE FUNCTION app.tenant_purge_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY[
    'alert_actions', 'alert_deliveries', 'alert_rule_geofence_groups', 'alert_rule_geofences', 'alert_rule_unit_groups', 'alert_rule_units',
    'alerts', 'api_key_groups', 'api_key_usage', 'chat_messages', 'data_export_files', 'data_export_links', 'delivery_proof_files',
    'device_commands', 'driver_actions', 'driver_app_invites', 'driver_assignment_log', 'driver_assignments', 'driver_field_defs',
    'driver_pushes', 'geofence_group_members', 'installation_devices', 'installation_events', 'installation_invites', 'installation_photos',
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
DROP TABLE driver_units;
