-- Жолоочийн аппын push (ADR-0022 §7).
--
-- 1. driver_push_devices — хөтчийн өгсөн хаяг, шифрлэх түлхүүр. Хаяг нь Google, Apple, Mozilla, Microsoft-ийнх.
-- 2. driver_pushes — төхөөрөмж, төрөл бүрд нэг мөр: олон мессеж нэг мэдэгдэл болно. `wanted` үйл явдал бүрт өсөж,
--    `claimed` илгээхээр авсан үеийнх: илгээж байх хооронд шинэ нь ирвэл дараа нь дахин илгээнэ.
-- 3. Мөрийг trigger үүсгэнэ, notify процесс авч илгээнэ. Аппад аль хэдийн уншсан бол илгээхгүй.

-- migrate:up
CREATE TABLE driver_push_devices (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  driver_id  uuid NOT NULL,
  endpoint   text NOT NULL CHECK (endpoint ~ '^https?://' AND length(endpoint) <= 1000),
  p256dh     bytea NOT NULL CHECK (length(p256dh) = 65),
  auth       bytea NOT NULL CHECK (length(auth) = 16),
  created_at timestamptz NOT NULL DEFAULT now(),
  seen_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, endpoint),
  FOREIGN KEY (tenant_id, driver_id) REFERENCES drivers (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX driver_push_devices_driver_idx ON driver_push_devices (tenant_id, driver_id, seen_at DESC);
ALTER TABLE driver_push_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_push_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON driver_push_devices TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON driver_push_devices TO gps_app;

CREATE TABLE driver_pushes (
  tenant_id  uuid NOT NULL,
  device_id  uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('message', 'route')),
  wanted     bigint NOT NULL DEFAULT 1,
  claimed    bigint NOT NULL DEFAULT 0,
  -- NULL — илгээх зүйлгүй. Авсан мөрийнх нь түрээс дуусах мөч.
  due_at     timestamptz,
  expires_at timestamptz NOT NULL,
  claim_id   uuid,
  attempts   integer NOT NULL DEFAULT 0,
  sent_at    timestamptz,
  error      text CHECK (length(error) <= 100),
  PRIMARY KEY (tenant_id, device_id, kind),
  FOREIGN KEY (tenant_id, device_id) REFERENCES driver_push_devices (tenant_id, id) ON DELETE CASCADE,
  CHECK (claimed <= wanted)
);
CREATE INDEX driver_pushes_due_idx ON driver_pushes (due_at) WHERE due_at IS NOT NULL;
-- gps_app-д эрх (GRANT) байхгүй: зөвхөн доорх функцууд хандана.
ALTER TABLE driver_pushes ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_pushes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON driver_pushes TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

CREATE POLICY notify_writer_all ON driver_pushes TO gps_notify_writer USING (true) WITH CHECK (true);
CREATE POLICY notify_writer_all ON driver_push_devices TO gps_notify_writer USING (true) WITH CHECK (true);
CREATE POLICY notify_writer_read ON drivers FOR SELECT TO gps_notify_writer USING (true);
CREATE POLICY notify_writer_read ON driver_assignments FOR SELECT TO gps_notify_writer USING (true);
CREATE POLICY notify_writer_read ON routes FOR SELECT TO gps_notify_writer USING (true);
CREATE POLICY notify_writer_read ON chat_threads FOR SELECT TO gps_notify_writer USING (true);
GRANT SELECT, INSERT, UPDATE ON driver_pushes TO gps_notify_writer;
GRANT SELECT, DELETE ON driver_push_devices TO gps_notify_writer;
GRANT SELECT (tenant_id, id, status, user_id, app_activated_at) ON drivers TO gps_notify_writer;
GRANT SELECT (tenant_id, driver_id, unit_id, started_at, ended_at) ON driver_assignments TO gps_notify_writer;
GRANT SELECT (tenant_id, id, unit_id, service_date) ON routes TO gps_notify_writer;
GRANT SELECT (tenant_id, driver_id, last_staff_seq, driver_read_seq) ON chat_threads TO gps_notify_writer;

-- Аппад нээлттэй яриаг уншиж амжих 5 секунд; маршрутыг диспетчер засаж дуустал 30 секунд. Дараалсан мэдэгдлийн завсар 30 с.
CREATE FUNCTION app.tg_driver_push() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_tenant  uuid := coalesce(NEW.tenant_id, OLD.tenant_id);
  v_drivers uuid[];
  v_units   uuid[];
  v_dates   date[];
  v_kind    text := 'route';
  v_delay   interval := interval '30 seconds';
BEGIN
  IF TG_TABLE_NAME = 'chat_threads' THEN
    v_kind := 'message';
    v_delay := interval '5 seconds';
    v_drivers := ARRAY[NEW.driver_id];
  ELSE
    IF TG_TABLE_NAME = 'orders' THEN
      SELECT ARRAY[r.unit_id], ARRAY[r.service_date] INTO v_units, v_dates
        FROM public.routes r WHERE r.tenant_id = v_tenant AND r.id = NEW.route_id;
    ELSE
      -- Машин, өдөр нь солигдвол өмнөх жолоочид нь ч хэлнэ.
      v_units := ARRAY[OLD.unit_id, NEW.unit_id];
      v_dates := ARRAY[OLD.service_date, NEW.service_date];
    END IF;
    -- Аппад харагдах өдрүүдээс өнөөдөр, маргааш.
    SELECT array_agg(DISTINCT a.driver_id) INTO v_drivers
      FROM public.driver_assignments a JOIN public.tenants t ON t.id = a.tenant_id
     WHERE a.tenant_id = v_tenant AND a.unit_id = ANY (v_units) AND a.started_at <= now() AND a.ended_at IS NULL
       AND EXISTS (SELECT 1 FROM unnest(v_dates) d (day)
                    WHERE d.day - (now() AT TIME ZONE t.timezone)::date IN (0, 1));
  END IF;
  INSERT INTO public.driver_pushes AS p (tenant_id, device_id, kind, due_at, expires_at)
  SELECT d.tenant_id, d.id, v_kind, now() + v_delay, now() + interval '12 hours'
    FROM public.driver_push_devices d
   WHERE d.tenant_id = v_tenant AND d.driver_id = ANY (v_drivers)
   ORDER BY d.id
  ON CONFLICT (tenant_id, device_id, kind) DO UPDATE
    SET wanted = p.wanted + 1, expires_at = excluded.expires_at,
        attempts = CASE WHEN p.due_at IS NULL THEN 0 ELSE p.attempts END,
        due_at = coalesce(p.due_at, greatest(excluded.due_at, p.sent_at + interval '30 seconds'));
  RETURN NULL;
END $$;
CREATE TRIGGER chat_threads_push_ins AFTER INSERT ON chat_threads
  FOR EACH ROW WHEN (NEW.last_staff_seq > 0) EXECUTE FUNCTION app.tg_driver_push();
CREATE TRIGGER chat_threads_push AFTER UPDATE OF last_staff_seq ON chat_threads
  FOR EACH ROW WHEN (NEW.last_staff_seq > OLD.last_staff_seq) EXECUTE FUNCTION app.tg_driver_push();
CREATE TRIGGER routes_push_ins AFTER INSERT OR DELETE ON routes
  FOR EACH ROW EXECUTE FUNCTION app.tg_driver_push();
CREATE TRIGGER routes_push AFTER UPDATE OF version ON routes
  FOR EACH ROW WHEN (NEW.version > OLD.version) EXECUTE FUNCTION app.tg_driver_push();
-- Дэмий газар очуулахгүй: маршрутад явж буй захиалга цуцлагдсан.
CREATE TRIGGER orders_push AFTER UPDATE OF status ON orders
  FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND NEW.route_id IS NOT NULL)
  EXECUTE FUNCTION app.tg_driver_push();

-- Аппын эрх хаагдвал, шинэ холбоос гаргавал, ажлаас гарвал төхөөрөмжүүд нь бүртгэлээс гарна.
CREATE FUNCTION app.tg_driver_push_stop() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  DELETE FROM public.driver_push_devices WHERE tenant_id = NEW.tenant_id AND driver_id = NEW.id;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION app.tg_driver_push_stop() FROM PUBLIC;
CREATE TRIGGER drivers_push_stop AFTER UPDATE OF app_activated_at, status ON drivers
  FOR EACH ROW WHEN (NEW.app_activated_at IS NULL OR NEW.status = 'archived') EXECUTE FUNCTION app.tg_driver_push_stop();

-- 2 минут түрээслэнэ: процесс унавал дахин авагдана. Хугацаа нь дууссан, эрхгүй болсон, уншсан бол чимээгүй болино.
CREATE FUNCTION app.claim_driver_pushes(p_limit integer)
  RETURNS TABLE (tenant_id uuid, device_id uuid, kind text, claim_id uuid, endpoint text, p256dh text, auth text)
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  WITH due AS (
    SELECT p.tenant_id, p.device_id, p.kind FROM public.driver_pushes p
     WHERE p.due_at <= now() ORDER BY p.due_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), checked AS (
    SELECT x.*, v.endpoint, v.p256dh, v.auth,
           EXISTS (SELECT 1 FROM public.drivers d
                     JOIN public.users u ON u.tenant_id = d.tenant_id AND u.id = d.user_id AND u.status = 'active'
                     JOIN public.tenants t ON t.id = d.tenant_id AND t.status = 'active'
                    WHERE d.tenant_id = v.tenant_id AND d.id = v.driver_id AND d.status = 'active'
                      AND d.app_activated_at IS NOT NULL)
           AND (x.kind <> 'message' OR EXISTS (
                 SELECT 1 FROM public.chat_threads c WHERE c.tenant_id = v.tenant_id AND c.driver_id = v.driver_id
                    AND c.last_staff_seq > c.driver_read_seq)) AS needed
      FROM due x JOIN public.driver_push_devices v ON v.tenant_id = x.tenant_id AND v.id = x.device_id
  ), upd AS (
    UPDATE public.driver_pushes p
       SET claimed = p.wanted,
           claim_id = CASE WHEN c.needed THEN gen_random_uuid() END,
           attempts = CASE WHEN c.needed THEN p.attempts + 1 ELSE 0 END,
           due_at = CASE WHEN c.needed THEN now() + interval '2 minutes' END
      FROM checked c
     WHERE p.tenant_id = c.tenant_id AND p.device_id = c.device_id AND p.kind = c.kind AND p.expires_at > now()
    RETURNING p.tenant_id, p.device_id, p.kind, p.claim_id, c.endpoint, c.p256dh, c.auth
  ), expired AS (
    UPDATE public.driver_pushes p SET claimed = p.wanted, claim_id = NULL, attempts = 0, due_at = NULL, error = 'expired'
      FROM due x
     WHERE p.tenant_id = x.tenant_id AND p.device_id = x.device_id AND p.kind = x.kind AND p.expires_at <= now()
  )
  SELECT u.tenant_id, u.device_id, u.kind, u.claim_id, u.endpoint, encode(u.p256dh, 'base64'), encode(u.auth, 'base64')
    FROM upd u WHERE u.claim_id IS NOT NULL
$$;

-- Буцаах: sent, retry, failed, stale (түрээс дууссан, эсвэл төхөөрөмж хасагдсан). `p_gone` — push үйлчилгээ энэ хаягийг
-- байхгүй гэсэн: бүртгэлээс хасна. Завсар 10 с, 40 с, 160 с, 640 с; 5 оролдлого.
CREATE FUNCTION app.finish_driver_push(p_tenant uuid, p_device uuid, p_kind text, p_claim uuid, p_ok boolean,
                                       p_gone boolean, p_permanent boolean, p_error text, p_retry_after integer) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  p       record;
  v_more  timestamptz;
  v_delay interval;
BEGIN
  SELECT x.wanted > x.claimed AS more, x.attempts INTO p FROM public.driver_pushes x
   WHERE x.tenant_id = p_tenant AND x.device_id = p_device AND x.kind = p_kind AND x.claim_id = p_claim FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'stale';
  END IF;
  IF p_gone AND NOT p_ok THEN
    DELETE FROM public.driver_push_devices d WHERE d.tenant_id = p_tenant AND d.id = p_device;
    RETURN 'failed';
  END IF;
  v_more := CASE WHEN p.more THEN now() + interval '30 seconds' END;
  IF p_ok OR p_permanent OR p.attempts >= 5 THEN
    UPDATE public.driver_pushes x
       SET claim_id = NULL, attempts = 0, due_at = v_more, sent_at = CASE WHEN p_ok THEN now() ELSE x.sent_at END,
           error = CASE WHEN NOT p_ok THEN left(p_error, 100) END
     WHERE x.tenant_id = p_tenant AND x.device_id = p_device AND x.kind = p_kind;
    RETURN CASE WHEN p_ok THEN 'sent' ELSE 'failed' END;
  END IF;
  v_delay := CASE WHEN p_retry_after IS NULL THEN interval '10 seconds' * power(4, p.attempts - 1)
                  ELSE make_interval(secs => least(greatest(p_retry_after, 1), 3600)) END;
  UPDATE public.driver_pushes x SET claim_id = NULL, due_at = now() + v_delay, error = left(p_error, 100)
   WHERE x.tenant_id = p_tenant AND x.device_id = p_device AND x.kind = p_kind;
  RETURN 'retry';
END $$;

CREATE FUNCTION app.driver_push_backlog() RETURNS TABLE (pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT count(*), coalesce(max(extract(epoch FROM now() - p.due_at)) FILTER (WHERE p.due_at <= now()), 0)
    FROM public.driver_pushes p WHERE p.due_at IS NOT NULL
$$;

GRANT CREATE ON SCHEMA app TO gps_notify_writer;
ALTER FUNCTION app.tg_driver_push() OWNER TO gps_notify_writer;
ALTER FUNCTION app.claim_driver_pushes(integer) OWNER TO gps_notify_writer;
ALTER FUNCTION app.finish_driver_push(uuid, uuid, text, uuid, boolean, boolean, boolean, text, integer) OWNER TO gps_notify_writer;
ALTER FUNCTION app.driver_push_backlog() OWNER TO gps_notify_writer;
REVOKE CREATE ON SCHEMA app FROM gps_notify_writer;
SET LOCAL ROLE gps_notify_writer;
REVOKE EXECUTE ON FUNCTION
  app.tg_driver_push(), app.claim_driver_pushes(integer),
  app.finish_driver_push(uuid, uuid, text, uuid, boolean, boolean, boolean, text, integer),
  app.driver_push_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.claim_driver_pushes(integer),
  app.finish_driver_push(uuid, uuid, text, uuid, boolean, boolean, boolean, text, integer),
  app.driver_push_backlog() TO gps_notify;
RESET ROLE;

-- migrate:down
DROP TRIGGER drivers_push_stop ON drivers;
DROP TRIGGER orders_push ON orders;
DROP TRIGGER routes_push ON routes;
DROP TRIGGER routes_push_ins ON routes;
DROP TRIGGER chat_threads_push ON chat_threads;
DROP TRIGGER chat_threads_push_ins ON chat_threads;
DROP FUNCTION app.tg_driver_push_stop();
DROP FUNCTION app.driver_push_backlog();
DROP FUNCTION app.finish_driver_push(uuid, uuid, text, uuid, boolean, boolean, boolean, text, integer);
DROP FUNCTION app.claim_driver_pushes(integer);
DROP FUNCTION app.tg_driver_push();
DROP TABLE driver_pushes;
DROP TABLE driver_push_devices;
DROP POLICY notify_writer_read ON chat_threads;
DROP POLICY notify_writer_read ON routes;
DROP POLICY notify_writer_read ON driver_assignments;
DROP POLICY notify_writer_read ON drivers;
REVOKE ALL (tenant_id, driver_id, last_staff_seq, driver_read_seq) ON chat_threads FROM gps_notify_writer;
REVOKE ALL (tenant_id, id, unit_id, service_date) ON routes FROM gps_notify_writer;
REVOKE ALL (tenant_id, driver_id, unit_id, started_at, ended_at) ON driver_assignments FROM gps_notify_writer;
REVOKE ALL (tenant_id, id, status, user_id, app_activated_at) ON drivers FROM gps_notify_writer;
