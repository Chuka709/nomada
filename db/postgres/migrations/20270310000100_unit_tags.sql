-- migrate:up
-- Машины шошго (M01, M06): чөлөөт богино үг, шүүхэд. Урт, тэмдэгтийг API шалгана; энд зөвхөн тоо, NULL.
ALTER TABLE units
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 10 AND array_position(tags, NULL) IS NULL);

DROP TRIGGER units_audit_upd ON units;
CREATE TRIGGER units_audit_upd AFTER UPDATE OF name, plate_number, vin, type, status, external_id, icon, color, ignition_sensor,
    make, model, year, fuel_type, capacity_kg, custom_fields, deleted_at, archived_at, stop_min_minutes, stop_speed_kmh, tags ON units
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('unit', 'id', 'name', 'deleted_at',
    'name,plate_number,vin,type,status,external_id,icon,color,ignition_sensor,make,model,year,fuel_type,capacity_kg,custom_fields,archived_at,stop_min_minutes,stop_speed_kmh,tags', '');

-- migrate:down
DROP TRIGGER units_audit_upd ON units;
CREATE TRIGGER units_audit_upd AFTER UPDATE OF name, plate_number, vin, type, status, external_id, icon, color, ignition_sensor,
    make, model, year, fuel_type, capacity_kg, custom_fields, deleted_at, archived_at, stop_min_minutes, stop_speed_kmh ON units
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('unit', 'id', 'name', 'deleted_at',
    'name,plate_number,vin,type,status,external_id,icon,color,ignition_sensor,make,model,year,fuel_type,capacity_kg,custom_fields,archived_at,stop_min_minutes,stop_speed_kmh', '');
ALTER TABLE units DROP COLUMN tags;
