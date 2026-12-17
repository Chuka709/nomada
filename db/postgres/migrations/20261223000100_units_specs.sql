-- Машины үзүүлэлт (M06 [P1] «марк/загвар, он, ачааны даац, түлшний төрөл», Шат 1).
--
-- Хайлт, тайлан, шүүлтүүрт ордог тул custom_fields (jsonb) биш тусдаа багана: төрөл, хязгаарыг сан шалгана.
-- make/model: чөлөөт текст (каталог өсөх; «Toyota», «Land Cruiser 200»). year: үйлдвэрлэсэн он.
-- fuel_type: түлшний зарцуулалт (M05) ба CO₂ тайланд. capacity_kg: ачааны даац (логистик M07-д ачилт тааруулах).

-- migrate:up
ALTER TABLE units
  ADD COLUMN make        text CHECK (length(make) BETWEEN 1 AND 64),
  ADD COLUMN model       text CHECK (length(model) BETWEEN 1 AND 64),
  ADD COLUMN year        smallint CHECK (year BETWEEN 1950 AND 2100),
  ADD COLUMN fuel_type   text CHECK (fuel_type IN ('gasoline', 'diesel', 'lpg', 'cng', 'electric', 'hybrid', 'other')),
  ADD COLUMN capacity_kg integer CHECK (capacity_kg BETWEEN 0 AND 200000);

-- migrate:down
ALTER TABLE units DROP COLUMN capacity_kg, DROP COLUMN fuel_type, DROP COLUMN year, DROP COLUMN model,
  DROP COLUMN make;
