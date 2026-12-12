-- Tenant, unit бүлэг, unit, төхөөрөмж (docs/07, OpenAPI Unit/Group, proto DeviceRegistryEntry).
--
-- Дүрэм (docs/14 «SQL ба migration»):
--   * tenant_id-тэй хүснэгт бүр ENABLE + FORCE RLS, policy нь USING + WITH CHECK.
--   * UNIQUE (tenant_id, id) — tenant_id-аар эхэлсэн индекс, мөн нийлмэл FK-ийн бай.
--     Хүснэгт хоорондын FK бүр (tenant_id, …) хэлбэртэй тул өөр tenant-ийн мөрийг заах боломжгүй.
--   * ID-г апп UUIDv7-оор үүсгэнэ; DEFAULT нь зөвхөн гар оруулгад.

-- migrate:up
CREATE TABLE tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Дилер/дэд tenant-д бэлдсэн, одоохондоо ашиглахгүй (docs/07, ADR 0005).
  parent_id   uuid REFERENCES tenants (id),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  status      text NOT NULL DEFAULT 'active'
              CHECK (status IN ('active', 'soft_blocked', 'suspended')),
  unit_limit  integer NOT NULL CHECK (unit_limit >= 0),
  timezone    text NOT NULL DEFAULT 'Asia/Ulaanbaatar',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE unit_groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  parent_id   uuid,
  external_id text CHECK (length(external_id) <= 128),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES unit_groups (tenant_id, id),
  CHECK (parent_id IS DISTINCT FROM id)
);
CREATE UNIQUE INDEX unit_groups_external_id_key ON unit_groups (tenant_id, external_id)
  WHERE external_id IS NOT NULL;
CREATE INDEX unit_groups_parent_idx ON unit_groups (tenant_id, parent_id);

CREATE TABLE units (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  external_id   text CHECK (length(external_id) <= 128),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  plate_number  text CHECK (length(plate_number) <= 20),
  vin           text CHECK (length(vin) <= 17),
  type          text NOT NULL DEFAULT 'car'
                CHECK (type IN ('car', 'truck', 'bus', 'special', 'trailer', 'motorcycle', 'other')),
  -- docs/07: идэвхтэй → түр зогсоосон → идэвхгүй (архив) → устгасан (30 хоног сагсанд).
  status        text NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'suspended', 'inactive', 'deleted')),
  custom_fields jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom_fields) = 'object'),
  deleted_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
);
CREATE UNIQUE INDEX units_external_id_key ON units (tenant_id, external_id)
  WHERE external_id IS NOT NULL;
-- GET /v1/units?updated_since= (синк), keyset хуудаслалт.
CREATE INDEX units_updated_idx ON units (tenant_id, updated_at, id);

CREATE TABLE unit_group_members (
  tenant_id  uuid NOT NULL,
  group_id   uuid NOT NULL,
  unit_id    uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, group_id, unit_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES unit_groups (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX unit_group_members_unit_idx ON unit_group_members (tenant_id, unit_id);

-- Төхөөрөмж ↔ unit. Солиход хуучин мөрийг removed_at-аар хаана (түүх хадгалагдана, docs/07).
-- device.registry topic-ийн эх сурвалж (outbox-оор, nomada.device.v1.DeviceRegistryEntry).
CREATE TABLE devices (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants (id),
  unit_id           uuid NOT NULL,
  -- Ихэвчлэн IMEI.
  device_identifier text NOT NULL CHECK (device_identifier ~ '^[0-9A-Za-z_-]{4,32}$'),
  -- RawPacket.protocol-тэй ижил утга ("teltonika", "gt06" …); хоосон бол аль ч порт.
  protocol          text NOT NULL DEFAULT '' CHECK (protocol ~ '^[a-z0-9_]*$'),
  model             text CHECK (length(model) <= 100),
  sim_phone         text CHECK (sim_phone ~ '^\+?[0-9]{6,15}$'),
  installed_at      timestamptz NOT NULL DEFAULT now(),
  removed_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id),
  CHECK (removed_at IS NULL OR removed_at >= installed_at)
);
-- Нэг танигч нэг л идэвхтэй суурилуулалттай — бүх tenant даяар (gateway IMEI-гээр таньдаг).
CREATE UNIQUE INDEX devices_identifier_active_key ON devices (device_identifier)
  WHERE removed_at IS NULL;
-- Нэг unit-д нэг идэвхтэй төхөөрөмж.
CREATE UNIQUE INDEX devices_unit_active_key ON devices (tenant_id, unit_id)
  WHERE removed_at IS NULL;

-- updated_at
CREATE TRIGGER tenants_touch BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER unit_groups_touch BEFORE UPDATE ON unit_groups
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER units_touch BEFORE UPDATE ON units
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER devices_touch BEFORE UPDATE ON devices
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- RLS
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
-- Tenant зөвхөн өөрийн мөрийг уншина; үүсгэх, тариф/лимит өөрчлөхийг платформын админ (өөр role) хийнэ.
CREATE POLICY tenant_isolation ON tenants TO gps_app
  USING (id = (SELECT app.current_tenant_id()))
  WITH CHECK (id = (SELECT app.current_tenant_id()));
GRANT SELECT ON tenants TO gps_app;

ALTER TABLE unit_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON unit_groups TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

ALTER TABLE units ENABLE ROW LEVEL SECURITY;
ALTER TABLE units FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON units TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

ALTER TABLE unit_group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_group_members FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON unit_group_members TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

ALTER TABLE devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE devices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON devices TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON unit_groups, units, unit_group_members, devices TO gps_app;

-- migrate:down
DROP TABLE devices;
DROP TABLE unit_group_members;
DROP TABLE units;
DROP TABLE unit_groups;
DROP TABLE tenants;
