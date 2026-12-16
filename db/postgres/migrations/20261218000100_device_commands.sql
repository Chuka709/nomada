-- GPRS команд (M08, ADR-0015): дараалал + аудитын түүх. API мөр нэмэхэд (queued) ба цуцлахад (cancelled) trigger
-- outbox-д `device.commands` (nomada.device.v1.DeviceCommand, түлхүүр device_identifier) бичнэ → relay → Kafka →
-- gateway бүр. Илгээсэн/хариу/алдааны төлөвийг дараагийн PR-д stream SECURITY DEFINER функцээр бичнэ.
-- Мөр устгахгүй (аудит). Нэг төхөөрөмжид нэг идэвхтэй команд — API devices-ийн мөрийг түгжиж шалгана
-- («идэвхтэй» нь хугацаанаас хамаардаг тул partial unique index боломжгүй).

-- migrate:up
ALTER TABLE outbox DROP CONSTRAINT outbox_topic_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_topic_check
  CHECK (topic IN ('device.registry', 'integration.events', 'unit.groups', 'device.commands'));

CREATE TABLE device_commands (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants (id),
  unit_id           uuid NOT NULL,
  device_id         uuid NOT NULL,
  -- Илгээх үеийн танигч, протокол (төхөөрөмж дараа нь солигдсон ч түүх зөв).
  device_identifier text NOT NULL,
  protocol          text NOT NULL,
  -- Загварын сангийн командын түлхүүр (location, info, version).
  command           text NOT NULL CHECK (command ~ '^[a-z][a-z0-9_]{0,31}$'),
  type              text NOT NULL CHECK (type IN ('custom')),
  text              text NOT NULL CHECK (length(text) BETWEEN 1 AND 512),
  status            text NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued', 'sent', 'responded', 'failed', 'expired', 'cancelled')),
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  sent_at           timestamptz,
  responded_at      timestamptz,
  response          text CHECK (length(response) <= 4096),
  error             text CHECK (length(error) <= 500),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '7 days')
);
-- Машины түүх (шинээс хуучин), rate limit.
CREATE INDEX device_commands_unit_idx ON device_commands (tenant_id, unit_id, created_at DESC);
-- Төхөөрөмжийн идэвхтэй команд.
CREATE INDEX device_commands_device_open_idx ON device_commands (tenant_id, device_id)
  WHERE status IN ('queued', 'sent');

ALTER TABLE device_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_commands FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON device_commands TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
-- Апп зөвхөн шинээр нэмж, queued-ийг cancelled/expired болгоно (бусад төлөвийг gateway → stream бичнэ).
GRANT SELECT, INSERT, UPDATE (status, updated_at) ON device_commands TO gps_app;

CREATE FUNCTION app.pb_timestamp(p_field integer, p_at timestamptz) RETURNS bytea
  LANGUAGE sql IMMUTABLE STRICT
  AS $$
  SELECT app.pb_message(p_field, app.pb_varint(1, us / 1000000)
                                 || CASE WHEN us % 1000000 <> 0 THEN app.pb_varint(2, (us % 1000000) * 1000)
                                         ELSE ''::bytea END)
    FROM (SELECT (extract(epoch FROM p_at) * 1000000)::bigint AS us) t
$$;

-- nomada.device.v1.DeviceCommand (schemas/proto/nomada/device/v1/command.proto).
CREATE FUNCTION app.device_command_payload(c public.device_commands, p_cancelled boolean) RETURNS bytea
  LANGUAGE sql IMMUTABLE STRICT
  AS $$
  SELECT app.pb_string(1, c.id::text)
      || app.pb_string(2, c.tenant_id::text)
      || app.pb_string(3, c.unit_id::text)
      || app.pb_string(4, c.device_identifier)
      || app.pb_string(5, c.protocol)
      || app.pb_string(6, c.type)
      || app.pb_string(7, c.text)
      || app.pb_timestamp(8, c.expires_at)
      || CASE WHEN p_cancelled THEN app.pb_varint(9, 1) ELSE ''::bytea END
      || app.pb_timestamp(10, c.created_at)
$$;

CREATE FUNCTION app.tg_device_commands_inserted() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
  SELECT n.tenant_id, 'device.commands', n.device_identifier, app.device_command_payload(n, false)
    FROM new_rows n
   WHERE n.status = 'queued'
   ORDER BY n.created_at, n.id;
  RETURN NULL;
END $$;

CREATE FUNCTION app.tg_device_commands_cancelled() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
  SELECT n.tenant_id, 'device.commands', n.device_identifier, app.device_command_payload(n, true)
    FROM old_rows o JOIN new_rows n ON n.id = o.id
   WHERE n.status = 'cancelled' AND o.status <> 'cancelled'
   ORDER BY n.id;
  RETURN NULL;
END $$;

CREATE TRIGGER device_commands_outbox_ins AFTER INSERT ON device_commands
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.tg_device_commands_inserted();
CREATE TRIGGER device_commands_outbox_upd AFTER UPDATE ON device_commands
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_device_commands_cancelled();

REVOKE EXECUTE ON FUNCTION
  app.pb_timestamp(integer, timestamptz), app.device_command_payload(public.device_commands, boolean),
  app.tg_device_commands_inserted(), app.tg_device_commands_cancelled()
  FROM PUBLIC;
-- Trigger-ийн функц дуудагчийн (gps_app) эрхээр ажиллана — доторх дуудлагад EXECUTE хэрэгтэй.
GRANT EXECUTE ON FUNCTION
  app.pb_timestamp(integer, timestamptz), app.device_command_payload(public.device_commands, boolean)
  TO gps_app;

-- migrate:down
DROP TRIGGER device_commands_outbox_ins ON device_commands;
DROP TRIGGER device_commands_outbox_upd ON device_commands;
DROP FUNCTION app.tg_device_commands_inserted();
DROP FUNCTION app.tg_device_commands_cancelled();
DROP FUNCTION app.device_command_payload(public.device_commands, boolean);
DROP FUNCTION app.pb_timestamp(integer, timestamptz);
DROP TABLE device_commands;
DELETE FROM outbox WHERE topic = 'device.commands' AND published_at IS NULL;
ALTER TABLE outbox DROP CONSTRAINT outbox_topic_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_topic_check
  CHECK (topic IN ('device.registry', 'integration.events', 'unit.groups')) NOT VALID;
