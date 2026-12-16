-- M08 «Загварын сан (протокол, порт, параметрийн нэршил, командын загвар, мэдрэгчийн preset)» ба
-- «Загвар бүрийн стандарт тохиргооны профайл».
--
-- Нийтийн лавлах (бүх tenant-д ижил) тул tenant_id-гүй — `public`-ийн RLS-ийн дүрмээс (checks/rls.sql) гадуур
-- `app` schema-д. Шинэ schema үүсгэвэл gps_app-ийн USAGE-ийг API boot-ийн шалгалт (ADR-0008,
-- api/src/db/login-role.ts) зөвхөн pg_catalog/information_schema/public/app-д зөвшөөрдөг тул энд байрлуулсан.
-- Апп зөвхөн уншина; бичих нь migration (дараа нь M09-ийн платформын админ).
-- JSON талбаруудын бүтцийг API (zod) шалгана; энд зөвхөн төрлийг нь.
--
-- Анхны жагсаалт: gateway-ийн 8 протоколын түгээмэл загварууд. Портууд gateway/CLAUDE.md-тэй ижил.
-- Параметр, командыг зөвхөн баримтжуулсан түгээмэлийг оруулсан; бусдыг бодит төхөөрөмжөөр шалгаж нэмнэ.

-- migrate:up
CREATE TABLE app.device_models (
  -- Тогтвортой slug: `<үйлдвэрлэгч>-<загвар>` (CSV, API-д хүн бичнэ).
  id             text PRIMARY KEY CHECK (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(id) <= 64),
  vendor         text NOT NULL CHECK (length(vendor) BETWEEN 1 AND 100),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  -- devices.protocol-той ижил хэлбэр; gateway-ийн протокол.
  protocol       text NOT NULL CHECK (protocol ~ '^[a-z0-9_]+$'),
  -- Gateway-ийн TCP порт (төхөөрөмжид тохируулах).
  port           integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  -- Түүхий параметрийн түлхүүр → хүний уншихуйц нэр (жишээ нь Teltonika AVL ID).
  param_names    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(param_names) = 'object'),
  -- Командын нэр → төхөөрөмжид илгээх текст (GPRS/SMS).
  commands       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(commands) = 'object'),
  -- Мэдрэгчийн preset-үүд (M03-ын мэдрэгчийн тохиргооны хэлбэр).
  sensor_presets jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(sensor_presets) = 'array'),
  -- Стандарт тохиргоо: домэйн, нөөц сервер, keepalive г.м.
  config_profile jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(config_profile) = 'object'),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deprecated')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_models_protocol_idx ON app.device_models (protocol);
GRANT SELECT ON app.device_models TO gps_app;

-- Teltonika-гийн түгээмэл AVL ID (Teltonika wiki «FMB AVL ID») ба SMS/GPRS команд.
INSERT INTO app.device_models (id, vendor, name, protocol, port, param_names, commands) VALUES
  ('teltonika-fmb920', 'Teltonika', 'FMB920', 'teltonika', 5027,
   '{"1":"DIN1","16":"Total Odometer","21":"GSM Signal","66":"External Voltage","67":"Battery Voltage","69":"GNSS Status","179":"DOUT1","199":"Trip Odometer","239":"Ignition","240":"Movement"}',
   '{"location":"getgps","info":"getinfo","version":"getver","reboot":"cpureset"}'),
  ('teltonika-fmb120', 'Teltonika', 'FMB120', 'teltonika', 5027,
   '{"1":"DIN1","16":"Total Odometer","21":"GSM Signal","66":"External Voltage","67":"Battery Voltage","69":"GNSS Status","179":"DOUT1","199":"Trip Odometer","239":"Ignition","240":"Movement"}',
   '{"location":"getgps","info":"getinfo","version":"getver","reboot":"cpureset"}'),
  ('teltonika-fmb640', 'Teltonika', 'FMB640', 'teltonika', 5027,
   '{"1":"DIN1","16":"Total Odometer","21":"GSM Signal","66":"External Voltage","67":"Battery Voltage","69":"GNSS Status","179":"DOUT1","199":"Trip Odometer","239":"Ignition","240":"Movement"}',
   '{"location":"getgps","info":"getinfo","version":"getver","reboot":"cpureset"}'),
  ('teltonika-fmc130', 'Teltonika', 'FMC130', 'teltonika', 5027,
   '{"1":"DIN1","16":"Total Odometer","21":"GSM Signal","66":"External Voltage","67":"Battery Voltage","69":"GNSS Status","179":"DOUT1","199":"Trip Odometer","239":"Ignition","240":"Movement"}',
   '{"location":"getgps","info":"getinfo","version":"getver","reboot":"cpureset"}'),
  ('concox-gt06n', 'Concox', 'GT06N', 'gt06', 5023, '{}', '{"location":"WHERE#","reboot":"RESET#"}'),
  ('coban-tk103b', 'Coban', 'TK103B', 'gps103', 5001, '{}', '{}'),
  ('sinotrack-st901', 'SinoTrack', 'ST-901', 'h02', 5013, '{}', '{}'),
  ('meitrack-t366', 'Meitrack', 'T366', 'meitrack', 5020, '{}', '{}'),
  ('ruptela-fm-eco4', 'Ruptela', 'FM-Eco4', 'ruptela', 5046, '{}', '{}'),
  ('fifotrack-a300', 'Fifotrack', 'A300', 'fifotrack', 5124, '{}', '{}'),
  ('generic-wialon-ips', 'Generic', 'Wialon IPS', 'wialon', 5039, '{}', '{}');

-- migrate:down
DROP TABLE app.device_models;
