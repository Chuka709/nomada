-- Диспетчер ба жолоочийн чат (ADR-0022 §6).
--
-- 1. Эрх `chat.use` — диспетчерийн тал. Жолооч зөвхөн өөрийн яриаг `/v1/my/*`-аар.
-- 2. chat_threads — жолооч бүрд нэг яриа. Талууд хоёр: жолооч ба диспетчерүүд (нэг тал), уншсан тэмдэг тус бүрд нэг.
-- 3. chat_messages — засахгүй, устгахгүй: маргаанд нотолгоо. `seq` яриа дотроо 1-ээс алгасалгүй өснө, `id`-г төхөөрөмж
--    үүсгэнэ: хариу нь алдагдаж дахин илгээхэд давхардахгүй. Жолоочийн мэдээллийг бүрэн устгахад яриа хамт арилна.

-- migrate:up
ALTER DOMAIN app.permission DROP CONSTRAINT permission_known;
ALTER DOMAIN app.permission ADD CONSTRAINT permission_known CHECK (VALUE IN (
  'positions.view', 'history.view', 'reports.view', 'geofences.edit', 'units.configure', 'commands.send',
  'orders.manage', 'orders.perform', 'drivers.view', 'drivers.manage',
  'chat.use',         -- харагдах жолоочтойгоо бичилцэх
  'users.manage', 'billing.manage'
));
INSERT INTO role_permissions (tenant_id, role_id, permission)
SELECT tenant_id, id, 'chat.use' FROM roles WHERE builtin IN ('owner', 'fleet_manager', 'dispatcher')
ON CONFLICT DO NOTHING;

CREATE TABLE chat_threads (
  tenant_id       uuid NOT NULL,
  driver_id       uuid NOT NULL,
  last_seq        bigint NOT NULL DEFAULT 0,
  last_at         timestamptz NOT NULL DEFAULT now(),
  -- Тал бүрийн сүүлийн мессеж: уншаагүй яриаг мессеж тоолохгүйгээр мэднэ.
  last_driver_seq bigint NOT NULL DEFAULT 0,
  last_staff_seq  bigint NOT NULL DEFAULT 0,
  driver_read_seq bigint NOT NULL DEFAULT 0,
  staff_read_seq  bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, driver_id),
  FOREIGN KEY (tenant_id, driver_id) REFERENCES drivers (tenant_id, id) ON DELETE CASCADE,
  CHECK (driver_read_seq <= last_seq AND staff_read_seq <= last_seq),
  CHECK (greatest(last_driver_seq, last_staff_seq) = last_seq)
);
CREATE INDEX chat_threads_recent_idx ON chat_threads (tenant_id, last_at DESC, driver_id DESC);

CREATE TABLE chat_messages (
  tenant_id   uuid NOT NULL,
  driver_id   uuid NOT NULL,
  seq         bigint NOT NULL CHECK (seq > 0),
  id          uuid NOT NULL,
  sender      text NOT NULL CHECK (sender IN ('driver', 'staff')),
  author_id   uuid,
  body        text CHECK (length(body) BETWEEN 1 AND 2000 AND body ~ '\S'),
  -- Файл объект санд: t/<tenant_id>/drivers/<driver_id>/chat/<photo_id>.
  photo_id    uuid,
  photo_type  text CHECK (photo_type IN ('image/jpeg', 'image/png', 'image/webp')),
  order_id    uuid,
  -- Бичсэн мөч (сүлжээгүй байсан бол эрт), сервер хүлээж авсан мөч.
  written_at  timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, driver_id, seq),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, driver_id) REFERENCES chat_threads (tenant_id, driver_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, author_id) REFERENCES users (tenant_id, id) ON DELETE SET NULL (author_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE SET NULL (order_id),
  CHECK ((body IS NULL) = (photo_id IS NOT NULL)),
  CHECK ((photo_id IS NULL) = (photo_type IS NULL)),
  CHECK (written_at <= received_at)
);
CREATE INDEX chat_messages_author_idx ON chat_messages (tenant_id, author_id) WHERE author_id IS NOT NULL;
CREATE INDEX chat_messages_order_idx ON chat_messages (tenant_id, order_id) WHERE order_id IS NOT NULL;

ALTER TABLE chat_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_threads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON chat_threads TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON chat_messages TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE (last_seq, last_at, last_driver_seq, last_staff_seq, driver_read_seq, staff_read_seq)
  ON chat_threads TO gps_app;
GRANT SELECT, INSERT ON chat_messages TO gps_app;

-- Нэг ярианы бичилтүүд дараалж явна (chat_threads-ийн мөрийн түгжээ): `seq`-ээр нөхөж уншихад мессеж алгасагдахгүй.
-- ok — бичсэн; duplicate — ижил илгээгчийн ижил id; conflict — id-г өөр мессежид ашигласан.
CREATE FUNCTION app.post_chat_message(
  p_driver uuid, p_id uuid, p_sender text, p_author uuid, p_body text, p_photo uuid, p_photo_type text, p_order uuid,
  p_written timestamptz, OUT result text, OUT message_seq bigint)
  LANGUAGE plpgsql AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  m        record;
BEGIN
  INSERT INTO public.chat_threads (tenant_id, driver_id) VALUES (v_tenant, p_driver) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.chat_threads t WHERE t.tenant_id = v_tenant AND t.driver_id = p_driver FOR UPDATE;
  SELECT x.driver_id, x.sender, x.author_id, x.seq INTO m FROM public.chat_messages x
   WHERE x.tenant_id = v_tenant AND x.id = p_id;
  IF FOUND THEN
    message_seq := m.seq;
    result := CASE WHEN m.driver_id = p_driver AND m.sender = p_sender AND m.author_id IS NOT DISTINCT FROM p_author
                   THEN 'duplicate' ELSE 'conflict' END;
    RETURN;
  END IF;
  UPDATE public.chat_threads t
     SET last_seq = t.last_seq + 1, last_at = now(),
         last_driver_seq = CASE WHEN p_sender = 'driver' THEN t.last_seq + 1 ELSE t.last_driver_seq END,
         last_staff_seq  = CASE WHEN p_sender = 'staff' THEN t.last_seq + 1 ELSE t.last_staff_seq END
   WHERE t.tenant_id = v_tenant AND t.driver_id = p_driver
  RETURNING t.last_seq INTO message_seq;
  INSERT INTO public.chat_messages
    (tenant_id, driver_id, seq, id, sender, author_id, body, photo_id, photo_type, order_id, written_at)
  VALUES (v_tenant, p_driver, message_seq, p_id, p_sender, p_author, p_body, p_photo, p_photo_type, p_order,
          least(p_written, now()));
  result := 'ok';
END $$;
REVOKE EXECUTE ON FUNCTION app.post_chat_message(uuid, uuid, text, uuid, text, uuid, text, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_chat_message(uuid, uuid, text, uuid, text, uuid, text, uuid, timestamptz) TO gps_app;

-- migrate:down
DROP FUNCTION app.post_chat_message(uuid, uuid, text, uuid, text, uuid, text, uuid, timestamptz);
DROP TABLE chat_messages;
DROP TABLE chat_threads;
DELETE FROM role_permissions WHERE permission = 'chat.use';
ALTER DOMAIN app.permission DROP CONSTRAINT permission_known;
ALTER DOMAIN app.permission ADD CONSTRAINT permission_known CHECK (VALUE IN (
  'positions.view', 'history.view', 'reports.view', 'geofences.edit', 'units.configure', 'commands.send',
  'orders.manage', 'orders.perform', 'drivers.view', 'drivers.manage', 'users.manage', 'billing.manage'
));
