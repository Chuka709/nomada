-- Машины харагдах байдал ба асаалтын мэдрэгч (M01, Шат 1; батлагдсан дизайн систем — UnitBadge, IconPicker).
--
-- icon: дизайн системийн icon-ы түлхүүр (web/src/ui/unit-visuals.ts UNIT_ICONS, жишээ нь `excavator`). Каталог
--   өсөх тул сан зөвхөн хэлбэрийг шалгана; API мэдэгдэх түлхүүрийг шалгана. NULL → `type`-аас анхдагч icon.
-- color: машины өөрийн өнгө (UNIT_COLORS, 14). Газрын зураг/жагсаалтад «шар экскаватор» гэж танихад. NULL → саарал.
-- ignition_sensor: асаалтын утас холбогдсон эсэх. Олон машинд `ign` холбогдоогүй (байнга 0) — `none` бол API
--   асаалтыг харуулахгүй, аялал/зогсолтыг хөдөлгөөнөөр тооцно. Түүхий параметр ClickHouse-д хэвээр (дүрэм №2).

-- migrate:up
ALTER TABLE units
  ADD COLUMN icon text CHECK (length(icon) <= 32 AND icon ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  ADD COLUMN color text CHECK (color IN ('white', 'silver', 'black', 'red', 'orange', 'yellow', 'green', 'teal',
                                         'blue', 'navy', 'purple', 'pink', 'brown', 'beige')),
  ADD COLUMN ignition_sensor text NOT NULL DEFAULT 'connected' CHECK (ignition_sensor IN ('connected', 'none'));

-- migrate:down
ALTER TABLE units DROP COLUMN ignition_sensor, DROP COLUMN color, DROP COLUMN icon;
