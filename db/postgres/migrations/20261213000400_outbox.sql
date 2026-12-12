-- Transactional outbox (docs/16): бизнесийн өөрчлөлттэй нэг transaction-д бичиж,
-- relay нь Kafka руу (device.registry, integration.events) дамжуулна.
-- Мессежийн схем: schemas/ (topic бүрийн message).

-- migrate:up
CREATE TABLE outbox (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  topic        text NOT NULL CHECK (topic IN ('device.registry', 'integration.events')),
  message_key  text NOT NULL,
  -- Kafka-ийн утга, бэлэн сериалчилсан (Protobuf эсвэл JSON). NULL = tombstone (compacted topic).
  payload      bytea,
  headers      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(headers) = 'object'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
-- RLS шалгалтын шаардлага: tenant_id-аар эхэлсэн индекс.
CREATE INDEX outbox_tenant_idx ON outbox (tenant_id, id);
-- Relay: нийтлээгүйг дарааллаар.
CREATE INDEX outbox_pending_idx ON outbox (id) WHERE published_at IS NULL;

ALTER TABLE outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox FORCE ROW LEVEL SECURITY;
-- Апп зөвхөн өөрийн tenant-д бичнэ.
CREATE POLICY tenant_isolation ON outbox TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT ON outbox TO gps_app;

-- Relay бүх tenant-ийн мөрийг уншиж, published_at тавина. BYPASSRLS-ийн оронд тусдаа policy:
-- эрх нь зөвхөн энэ хүснэгтэд хязгаарлагдана.
CREATE POLICY relay_all ON outbox TO gps_relay
  USING (true)
  WITH CHECK (true);
GRANT SELECT, UPDATE (published_at) ON outbox TO gps_relay;

-- migrate:down
DROP TABLE outbox;
