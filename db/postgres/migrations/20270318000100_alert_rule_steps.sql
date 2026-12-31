-- M02: дүрэм бүрийн арга хэмжээний жагсаалт. Анхааруулга ирэхэд юу хийхээ алхмаар харж, тэмдэглэнэ.
-- Дарааллаар: энэ migration → API → вэб. Stream-д хамаагүй.

-- migrate:up
ALTER TABLE alert_rules ADD COLUMN steps text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(steps) <= 10 AND array_position(steps, NULL) IS NULL);

-- Алхам тэмдэглэх нь тайлбарын нэг төрөл: comment-д алхмын текст. true — хийсэн, false — тэмдэглэгээг авсан.
-- Шинэ type нэмбэл хувилбар буцаасан үед хуучин вэб тэр анхааруулгыг нээж чадахгүй.
ALTER TABLE alert_actions ADD COLUMN step_done boolean CHECK (step_done IS NULL OR type = 'commented');

-- Үйлдлийн бүртгэлд алхмын өөрчлөлтийг нэмнэ.
DROP TRIGGER alert_rules_audit_ins ON alert_rules;
DROP TRIGGER alert_rules_audit_upd ON alert_rules;
DROP TRIGGER alert_rules_audit_del ON alert_rules;
CREATE TRIGGER alert_rules_audit_ins AFTER INSERT ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units,message,steps', '');
CREATE TRIGGER alert_rules_audit_upd AFTER UPDATE OF name, severity, enabled, match, conditions, schedule, min_duration_s, cooldown_s, all_units, message, steps, archived_at ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units,message,steps', '');
CREATE TRIGGER alert_rules_audit_del AFTER DELETE ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units,message,steps', '');

-- migrate:down
DROP TRIGGER alert_rules_audit_ins ON alert_rules;
DROP TRIGGER alert_rules_audit_upd ON alert_rules;
DROP TRIGGER alert_rules_audit_del ON alert_rules;
CREATE TRIGGER alert_rules_audit_ins AFTER INSERT ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units,message', '');
CREATE TRIGGER alert_rules_audit_upd AFTER UPDATE OF name, severity, enabled, match, conditions, schedule, min_duration_s, cooldown_s, all_units, message, archived_at ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units,message', '');
CREATE TRIGGER alert_rules_audit_del AFTER DELETE ON alert_rules FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('alert_rule', 'id', 'name', 'archived_at', 'name,severity,enabled,match,conditions,schedule,min_duration_s,cooldown_s,all_units,message', '');
ALTER TABLE alert_actions DROP COLUMN step_done;
ALTER TABLE alert_rules DROP COLUMN steps;
