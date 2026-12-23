-- Машин архивлах, сэргээх, буруу нэмснийг устгах ба төлбөрийн сарын бүртгэл (M06, M09, ADR-0024 §1).
--
-- Архив = status 'deleted' + archived_at: жагсаалт, эрх, хязгаар, анхааруулга, төхөөрөмжийн бүртгэл бүгд 'deleted'-ийг
-- аль хэдийн хасдаг тул шинэ төлөв нэмж тэр бүх асуулгад цоорхой үүсгэхгүй. Сэргээж болдог нь зөвхөн архив;
-- archived_at-гүй 'deleted' бол эцсийн устгал.

-- migrate:up
ALTER TABLE units ADD COLUMN archived_at timestamptz,
  ADD CONSTRAINT units_archived_check CHECK (archived_at IS NULL OR status = 'deleted');
CREATE INDEX units_archived_idx ON units (tenant_id, archived_at DESC, id) WHERE archived_at IS NOT NULL;

-- Тухайн сард (байгууллагын цагаар) нэг ч мөч бүртгэлтэй байсан машин. Нэхэмжлэлийн тоо үүнээс гарна.
CREATE TABLE billing_unit_months (
  tenant_id  uuid        NOT NULL,
  month      date        NOT NULL CHECK (extract(day FROM month) = 1),
  unit_id    uuid        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, month, unit_id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX billing_unit_months_unit_idx ON billing_unit_months (tenant_id, unit_id);
ALTER TABLE billing_unit_months ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_unit_months FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON billing_unit_months FOR SELECT TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT ON billing_unit_months TO gps_app;  -- бичилт зөвхөн доорх функцүүдээр

CREATE FUNCTION app.tg_units_billing() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status = 'deleted' AND NEW.archived_at IS NULL THEN
    -- Буруу нэмснийг 24 цагт устгавал үнэгүй. Түүнээс хойшхи устгал бодогдсон сарыг хөндөхгүй.
    DELETE FROM public.billing_unit_months b
     WHERE b.tenant_id = NEW.tenant_id AND b.unit_id = NEW.id AND NEW.created_at > now() - interval '24 hours';
  ELSE
    -- Нэмсэн, сэргээсэн, эсвэл сар нээгдэхээс өмнө амжиж архивласан. Гэрээ зогссон байгууллагад сар нээхгүй.
    INSERT INTO public.billing_unit_months (tenant_id, month, unit_id)
    SELECT t.id, date_trunc('month', now() AT TIME ZONE t.timezone)::date, NEW.id
      FROM public.tenants t WHERE t.id = NEW.tenant_id AND t.status <> 'suspended'
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER units_billing_ins AFTER INSERT ON units
  FOR EACH ROW WHEN (NEW.status <> 'deleted') EXECUTE FUNCTION app.tg_units_billing();
CREATE TRIGGER units_billing_upd AFTER UPDATE OF status, archived_at ON units
  FOR EACH ROW WHEN ((OLD.status = 'deleted') <> (NEW.status = 'deleted')
                     OR (NEW.archived_at IS NULL AND OLD.archived_at IS NOT NULL AND NEW.status = 'deleted'))
  EXECUTE FUNCTION app.tg_units_billing();

-- Шинэ сарыг нээнэ: бүртгэлтэй машин бүрд мөр. Давтан дуудахад юу ч нэмэхгүй тул процесс унтарсан ч дараа нь нөхнө
-- (хооронд нь архивласан машиныг trigger бичсэн байна).
CREATE FUNCTION app.open_billing_month() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  INSERT INTO public.billing_unit_months (tenant_id, month, unit_id)
  SELECT u.tenant_id, m.month, u.id
    FROM public.tenants t
    CROSS JOIN LATERAL (SELECT date_trunc('month', now() AT TIME ZONE t.timezone)::date AS month) m
    JOIN public.units u ON u.tenant_id = t.id AND u.status <> 'deleted'
   WHERE t.status <> 'suspended'
     AND NOT EXISTS (SELECT 1 FROM public.billing_unit_months b
                      WHERE b.tenant_id = u.tenant_id AND b.month = m.month AND b.unit_id = u.id)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION app.tg_units_billing(), app.open_billing_month() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.open_billing_month() TO gps_reports;  -- хуваарьт ажлын процесс (reports-main)

-- Түүх эндээс эхэлнэ: өмнөх саруудыг нэхэмжлэхгүй.
SELECT app.open_billing_month();

-- Үйлдлийн бүртгэлд архив, устгал ялгарна.
DROP TRIGGER units_audit_upd ON units;
CREATE TRIGGER units_audit_upd AFTER UPDATE OF name, plate_number, vin, type, status, external_id, icon, color, ignition_sensor,
    make, model, year, fuel_type, capacity_kg, custom_fields, deleted_at, archived_at ON units
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('unit', 'id', 'name', 'deleted_at',
    'name,plate_number,vin,type,status,external_id,icon,color,ignition_sensor,make,model,year,fuel_type,capacity_kg,custom_fields,archived_at', '');

-- migrate:down
DROP TRIGGER units_audit_upd ON units;
CREATE TRIGGER units_audit_upd AFTER UPDATE OF name, plate_number, vin, type, status, external_id, icon, color, ignition_sensor,
    make, model, year, fuel_type, capacity_kg, custom_fields, deleted_at ON units
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_row('unit', 'id', 'name', 'deleted_at',
    'name,plate_number,vin,type,status,external_id,icon,color,ignition_sensor,make,model,year,fuel_type,capacity_kg,custom_fields', '');
DROP TRIGGER units_billing_upd ON units;
DROP TRIGGER units_billing_ins ON units;
DROP FUNCTION app.open_billing_month();
DROP FUNCTION app.tg_units_billing();
DROP TABLE billing_unit_months;
DROP INDEX units_archived_idx;
ALTER TABLE units DROP CONSTRAINT units_archived_check, DROP COLUMN archived_at;
