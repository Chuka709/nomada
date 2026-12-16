-- GPRS командын үр дүн (M08, ADR-0015 3/4): gateway → Kafka `device.command.results` → stream-ийн
-- `command-status` sink → app.apply_command_result() → device_commands.
--
-- Role-ууд (NOLOGIN; login-ийг орчин бүр тусад нь өгнө — local: db-migrate.sh `gps_command_status_sink`):
--   gps_command_status — sink-ийн login үүний гишүүн. ЗӨВХӨН функцийг дуудна (хүснэгтэд шууд эрхгүй).
--   gps_command_writer — функцийн эзэн (SECURITY DEFINER). Бүх tenant-ийн мөрийг (тусдаа policy) уншиж,
--                        зөвхөн үр дүнгийн баганыг шинэчилнэ. Хэн ч энэ role-оор нэвтрэхгүй.
-- Ингэснээр функц хүснэгтийн эзнээс (FORCE RLS, production-д superuser биш) хамаарахгүй, эрх нь хамгийн бага.
--
-- Төлөвийн шилжилт — зөвхөн «урагш» (зэрэглэл ихсэх үед), хуучин төлөв рүү буцахгүй:
--   queued (0) < cancelled, expired (1) < sent (2) < responded, failed (3)
-- • Kafka at-least-once: ижил үр дүн давтагдвал юу ч өөрчлөхгүй (idempotent).
-- • Цуцалсан/хугацаа дууссан командын дараа SENT/RESPONDED ирвэл (gateway цуцлалтаас өмнө авч амжсан)
--   бодит байдлыг харуулна: команд төхөөрөмжид очсон.
-- • SENT-ийн дараа FAILED (сокет руу бичиж чадаагүй) → failed. RESPONDED ба FAILED хоёулаа эцсийнх —
--   эхэлж ирсэн нь үлдэнэ.
-- • RESPONDED SENT-ээс өмнө уншигдвал sent_at-ийг хариуны цагаар нөхнө.

-- migrate:up
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_command_status') THEN
    CREATE ROLE gps_command_status NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_command_writer') THEN
    CREATE ROLE gps_command_writer NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  -- Функцийн эзнийг солихын тулд migration-ий role нь gps_command_writer-т SET хийх эрхтэй байх ёстой
  -- (PG16+: CREATEROLE-оор үүсгэсэн role-д ADMIN байгаа ч SET алга). INHERIT FALSE — эрхийг нь өвлөхгүй.
  IF NOT pg_has_role(current_user, 'gps_command_writer', 'SET') THEN
    EXECUTE format('GRANT gps_command_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  END IF;
END
$$;

GRANT USAGE ON SCHEMA app TO gps_command_status, gps_command_writer;

CREATE POLICY command_writer_all ON device_commands TO gps_command_writer
  USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (status, sent_at, responded_at, response, error, updated_at)
  ON device_commands TO gps_command_writer;

-- Цуцлалтын trigger нь UPDATE бүрт ажилладаг. Цуцлалт байхгүй бол outbox руу бичих мөрийг огт
-- ажиллуулахгүй (plpgsql мөрийг анх ажиллуулахдаа л бэлддэг) — gps_command_writer-т outbox-ийн эрх хэрэггүй.
CREATE OR REPLACE FUNCTION app.tg_device_commands_cancelled() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM old_rows o JOIN new_rows n ON n.id = o.id
                  WHERE n.status = 'cancelled' AND o.status <> 'cancelled') THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
  SELECT n.tenant_id, 'device.commands', n.device_identifier, app.device_command_payload(n, true)
    FROM old_rows o JOIN new_rows n ON n.id = o.id
   WHERE n.status = 'cancelled' AND o.status <> 'cancelled'
   ORDER BY n.id;
  RETURN NULL;
END $$;

-- Буцаах утга: 'applied' (өөрчилсөн), 'stale' (давтагдсан эсвэл хуучирсан — өөрчлөөгүй),
-- 'unknown' (команд алга: өөр орчны эсвэл устгасан tenant). Буруу утга (статус, урт) — алдаа шиднэ.
CREATE FUNCTION app.apply_command_result(
  p_tenant_id uuid, p_command_id uuid, p_status text, p_at timestamptz, p_response text, p_error text)
  RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  cur  public.device_commands%ROWTYPE;
  rank_old integer;
  rank_new integer;
BEGIN
  IF p_status NOT IN ('sent', 'responded', 'failed') THEN
    RAISE EXCEPTION 'apply_command_result: буруу төлөв %', p_status USING ERRCODE = '22023';
  END IF;
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'apply_command_result: цаг алга' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO cur FROM public.device_commands
   WHERE tenant_id = p_tenant_id AND id = p_command_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'unknown';
  END IF;

  rank_old := CASE cur.status WHEN 'queued' THEN 0 WHEN 'cancelled' THEN 1 WHEN 'expired' THEN 1
                              WHEN 'sent' THEN 2 ELSE 3 END;
  rank_new := CASE p_status WHEN 'sent' THEN 2 ELSE 3 END;

  IF rank_new <= rank_old THEN
    -- Төлөв хэвээр, гэхдээ хариу SENT-ээс өмнө ирсэн бол илгээсэн цагийг нөхнө.
    IF p_status = 'sent' AND cur.sent_at IS NULL THEN
      UPDATE public.device_commands SET sent_at = p_at, updated_at = now()
       WHERE tenant_id = p_tenant_id AND id = p_command_id;
      RETURN 'applied';
    END IF;
    RETURN 'stale';
  END IF;

  UPDATE public.device_commands
     SET status       = p_status,
         sent_at      = coalesce(sent_at, p_at),
         responded_at = CASE WHEN p_status = 'responded' THEN p_at ELSE responded_at END,
         response     = CASE WHEN p_status = 'responded' THEN nullif(p_response, '') ELSE response END,
         error        = CASE WHEN p_status = 'failed' THEN coalesce(nullif(p_error, ''), 'алдаа') ELSE error END,
         updated_at   = now()
   WHERE tenant_id = p_tenant_id AND id = p_command_id;
  RETURN 'applied';
END $$;

ALTER FUNCTION app.apply_command_result(uuid, uuid, text, timestamptz, text, text) OWNER TO gps_command_writer;
REVOKE EXECUTE ON FUNCTION app.apply_command_result(uuid, uuid, text, timestamptz, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_command_result(uuid, uuid, text, timestamptz, text, text)
  TO gps_command_status;

-- migrate:down
DROP FUNCTION app.apply_command_result(uuid, uuid, text, timestamptz, text, text);
CREATE OR REPLACE FUNCTION app.tg_device_commands_cancelled() RETURNS trigger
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
REVOKE ALL ON device_commands FROM gps_command_writer;
DROP POLICY command_writer_all ON device_commands;
REVOKE USAGE ON SCHEMA app FROM gps_command_status, gps_command_writer;
DROP ROLE IF EXISTS gps_command_status;
DROP ROLE IF EXISTS gps_command_writer;
