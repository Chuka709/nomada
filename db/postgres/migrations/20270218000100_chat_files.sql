-- Чатаар зургаас бусад файл: PDF, Word (.docx), Excel (.xlsx) (M07 [P1], Шат 1).
-- Объект нь зурагтай ижил түлхүүртэй: t/<tenant_id>/drivers/<driver_id>/chat/<photo_id>. Тиймээс жолоочийг устгах, нөөцлөлтийн
-- тулгалт өөрчлөгдөхгүй. `file_name` хоосон биш бол зураг биш файл.

-- migrate:up
ALTER TABLE chat_messages DROP CONSTRAINT chat_messages_photo_type_check;
ALTER TABLE chat_messages
  ADD COLUMN file_name text CHECK (length(file_name) BETWEEN 1 AND 200 AND file_name !~ '[[:cntrl:]/\\]'),
  ADD COLUMN file_size integer CHECK (file_size BETWEEN 1 AND 10485760),
  ADD CONSTRAINT chat_messages_photo_type_check CHECK (photo_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')),
  ADD CONSTRAINT chat_messages_file_check CHECK (
    (file_name IS NULL) = (file_size IS NULL)
    AND (file_name IS NOT NULL) = coalesce(photo_type NOT LIKE 'image/%', false));

CREATE FUNCTION app.post_chat_message(
  p_driver uuid, p_id uuid, p_sender text, p_author uuid, p_body text, p_photo uuid, p_photo_type text, p_order uuid,
  p_written timestamptz, p_file_name text, p_file_size integer, OUT result text, OUT message_seq bigint)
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
    (tenant_id, driver_id, seq, id, sender, author_id, body, photo_id, photo_type, order_id, written_at, file_name, file_size)
  VALUES (v_tenant, p_driver, message_seq, p_id, p_sender, p_author, p_body, p_photo, p_photo_type, p_order,
          least(p_written, now()), p_file_name, p_file_size);
  result := 'ok';
END $$;
REVOKE EXECUTE ON FUNCTION app.post_chat_message(uuid, uuid, text, uuid, text, uuid, text, uuid, timestamptz, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_chat_message(uuid, uuid, text, uuid, text, uuid, text, uuid, timestamptz, text, integer) TO gps_app;

-- Өмнөх хувилбарын API шинэчлэгдэж дуустал ажиллана.
CREATE OR REPLACE FUNCTION app.post_chat_message(
  p_driver uuid, p_id uuid, p_sender text, p_author uuid, p_body text, p_photo uuid, p_photo_type text, p_order uuid,
  p_written timestamptz, OUT result text, OUT message_seq bigint)
  LANGUAGE sql AS $$
  SELECT r.result, r.message_seq
    FROM app.post_chat_message(p_driver, p_id, p_sender, p_author, p_body, p_photo, p_photo_type, p_order, p_written, NULL, NULL) r;
$$;

-- migrate:down
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM chat_messages WHERE file_name IS NOT NULL) THEN
    RAISE EXCEPTION 'chat_messages: файлтай мессеж байна, эхлээд шийднэ';
  END IF;
END $$;
CREATE OR REPLACE FUNCTION app.post_chat_message(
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
DROP FUNCTION app.post_chat_message(uuid, uuid, text, uuid, text, uuid, text, uuid, timestamptz, text, integer);
ALTER TABLE chat_messages DROP CONSTRAINT chat_messages_file_check, DROP CONSTRAINT chat_messages_photo_type_check,
  DROP COLUMN file_name, DROP COLUMN file_size,
  ADD CONSTRAINT chat_messages_photo_type_check CHECK (photo_type IN ('image/jpeg', 'image/png', 'image/webp'));
