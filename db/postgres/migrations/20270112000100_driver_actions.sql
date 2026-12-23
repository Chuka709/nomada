-- Жолоочийн аппын үйлдэл (ADR-0022 §4–5; ADR-0021 §3).
--
-- 1. driver_actions — аппаас ирсэн үйлдэл бүр, төхөөрөмж дээр үүссэн id-аараа: давтан илгээхэд хоёр удаа хийгдэхгүй.
--    result: applied — хэрэгжсэн; skipped — маршрут, цэг нь өөрчлөгдсөн тул хийх зүйлгүй; review — диспетчер шийднэ.
--    `details` (шалтгаан, баталгаа) зөвхөн review-д: хэрэгжсэнийх нь order_events, delivery_proofs-д бий.
-- 2. app.transition_order: төхөөрөмжөөс хожуу ирсэн, цуцлахаас өмнөх хүргэлт хүчинтэй.

-- migrate:up
CREATE TABLE driver_actions (
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  id          uuid NOT NULL,
  -- NULL — жолоочийг устгасан.
  driver_id   uuid,
  kind        text NOT NULL CHECK (kind IN ('accept', 'start', 'arrive', 'depart', 'deliver', 'fail')),
  -- Маршрут, цэг нь устсан байж болно: FK-гүй.
  route_id    uuid,
  stop_id     uuid,
  order_id    uuid,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  result      text NOT NULL CHECK (result IN ('applied', 'skipped', 'review')),
  problem     text CHECK (problem IN ('gone', 'status', 'not_assigned', 'too_old', 'proof_exists')),
  details     jsonb CHECK (jsonb_typeof(details) = 'object'),
  resolution  text CHECK (resolution IN ('applied', 'dismissed')),
  resolved_at timestamptz,
  resolved_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, driver_id) REFERENCES drivers (tenant_id, id) ON DELETE SET NULL (driver_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, resolved_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (resolved_by),
  CHECK ((kind IN ('deliver', 'fail')) = (order_id IS NOT NULL)),
  CHECK ((kind IN ('deliver', 'fail')) = (route_id IS NULL)),
  CHECK ((kind IN ('arrive', 'depart')) = (stop_id IS NOT NULL)),
  CHECK ((result = 'applied') = (problem IS NULL)),
  CHECK (result <> 'review' OR order_id IS NOT NULL),
  CHECK (resolution IS NULL OR result = 'review'),
  CHECK ((resolution IS NULL) = (resolved_at IS NULL))
);
CREATE INDEX driver_actions_review_idx ON driver_actions (tenant_id, recorded_at)
  WHERE result = 'review' AND resolution IS NULL;
CREATE INDEX driver_actions_order_idx ON driver_actions (tenant_id, order_id) WHERE order_id IS NOT NULL;
CREATE INDEX driver_actions_driver_idx ON driver_actions (tenant_id, driver_id, recorded_at DESC);
CREATE INDEX driver_actions_resolved_by_idx ON driver_actions (tenant_id, resolved_by) WHERE resolved_by IS NOT NULL;
ALTER TABLE driver_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON driver_actions TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
-- Бүртгэл: устгахгүй, хэн юу хийснийг нь засахгүй.
GRANT SELECT, INSERT, UPDATE (result, problem, details, resolution, resolved_at, resolved_by) ON driver_actions TO gps_app;

-- Функцийн эзэн (gps_order_writer) хэвээр: солиход л эрхийг нь түр өвлөнө.
DO $$ BEGIN
  EXECUTE format('GRANT gps_order_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
END $$;
CREATE OR REPLACE FUNCTION app.transition_order(
  p_order uuid, p_actor uuid, p_to text, p_reason text, p_note text, p_action uuid, p_occurred timestamptz,
  p_source text) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  o record;
  v_at timestamptz := coalesce(p_occurred, now());
  v_attempt integer;
  v_allowed boolean;
  v_to text := p_to;
  v_route uuid;
BEGIN
  SELECT x.tenant_id, x.status, x.status_at, x.attempt, x.route_id INTO o FROM public.orders x
   WHERE x.tenant_id = app.current_tenant_id() AND x.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF p_action IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.order_events e
        WHERE e.tenant_id = o.tenant_id AND e.action_id = p_action AND e.order_id = p_order) THEN
    RETURN 'duplicate';
  END IF;
  v_allowed := CASE p_to
       WHEN 'accepted' THEN o.status = 'assigned'
       WHEN 'in_progress' THEN o.status IN ('new', 'assigned', 'accepted')
       WHEN 'delivered' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'failed' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'cancelled' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'new' THEN o.status IN ('delivered', 'failed', 'cancelled')
       ELSE false END;
  -- Цуцлахаас ӨМНӨ хүргэсэн нь сүлжээгүй байснаас хожуу ирсэн: хүргэлт хүчинтэй (ADR-0021 §3).
  v_allowed := v_allowed OR (p_source = 'device' AND p_to = 'delivered' AND o.status = 'cancelled' AND v_at < o.status_at);
  -- API түлхүүр: зөвхөн цуцална. Хүргэснийг хүн баталгаажуулна, замд гарсныг диспетчер шийднэ (ADR-0021 §2, §8).
  IF p_source = 'api' AND (p_to <> 'cancelled' OR o.status = 'in_progress') THEN
    RETURN 'invalid';
  END IF;
  IF NOT v_allowed THEN
    RETURN 'invalid';
  END IF;
  IF (p_to = 'failed') <> (p_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'амжилтгүй захиалгад л шалтгаан' USING ERRCODE = '23514';
  END IF;
  -- Дахин оролдлого зөвхөн амжилтгүйн дараа: андуурч дарсныг буцаах нь оролдлого биш.
  v_attempt := o.attempt + CASE WHEN o.status = 'failed' AND p_to = 'new' THEN 1 ELSE 0 END;
  v_route := o.route_id;
  IF p_to = 'new' AND o.route_id IS NOT NULL THEN
    IF o.status = 'failed' THEN
      v_route := NULL;       -- дахин оролдлого: өөр маршрутад онооно, өмнөх нь тэр маршрутын түүхэнд үлдэнэ
    ELSE
      v_to := 'assigned';    -- андуурч дарсныг буцаахад маршрутдаа үлдэнэ
    END IF;
  END IF;
  UPDATE public.orders SET status = v_to, status_at = v_at, attempt = v_attempt, route_id = v_route
   WHERE tenant_id = o.tenant_id AND id = p_order;
  INSERT INTO public.order_events (tenant_id, order_id, kind, action_id, from_status, to_status, attempt, reason, note,
                                   source, actor_id, api_key_id, occurred_at)
  VALUES (o.tenant_id, p_order, 'status', p_action, o.status, v_to, v_attempt, p_reason, p_note, p_source,
          CASE WHEN p_source <> 'api' THEN p_actor END, CASE WHEN p_source = 'api' THEN p_actor END, v_at);
  RETURN 'ok';
END $$;
DO $$ BEGIN
  EXECUTE format('GRANT gps_order_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $$;

-- migrate:down
DO $$ BEGIN
  EXECUTE format('GRANT gps_order_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
END $$;
CREATE OR REPLACE FUNCTION app.transition_order(
  p_order uuid, p_actor uuid, p_to text, p_reason text, p_note text, p_action uuid, p_occurred timestamptz,
  p_source text) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  o record;
  v_at timestamptz := coalesce(p_occurred, now());
  v_attempt integer;
  v_allowed boolean;
  v_to text := p_to;
  v_route uuid;
BEGIN
  SELECT x.tenant_id, x.status, x.attempt, x.route_id INTO o FROM public.orders x
   WHERE x.tenant_id = app.current_tenant_id() AND x.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF p_action IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.order_events e
        WHERE e.tenant_id = o.tenant_id AND e.action_id = p_action AND e.order_id = p_order) THEN
    RETURN 'duplicate';
  END IF;
  v_allowed := CASE p_to
       WHEN 'accepted' THEN o.status = 'assigned'
       WHEN 'in_progress' THEN o.status IN ('new', 'assigned', 'accepted')
       WHEN 'delivered' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'failed' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'cancelled' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'new' THEN o.status IN ('delivered', 'failed', 'cancelled')
       ELSE false END;
  -- API түлхүүр: зөвхөн цуцална. Хүргэснийг хүн баталгаажуулна, замд гарсныг диспетчер шийднэ (ADR-0021 §2, §8).
  IF p_source = 'api' AND (p_to <> 'cancelled' OR o.status = 'in_progress') THEN
    RETURN 'invalid';
  END IF;
  IF NOT v_allowed THEN
    RETURN 'invalid';
  END IF;
  IF (p_to = 'failed') <> (p_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'амжилтгүй захиалгад л шалтгаан' USING ERRCODE = '23514';
  END IF;
  -- Дахин оролдлого зөвхөн амжилтгүйн дараа: андуурч дарсныг буцаах нь оролдлого биш.
  v_attempt := o.attempt + CASE WHEN o.status = 'failed' AND p_to = 'new' THEN 1 ELSE 0 END;
  v_route := o.route_id;
  IF p_to = 'new' AND o.route_id IS NOT NULL THEN
    IF o.status = 'failed' THEN
      v_route := NULL;       -- дахин оролдлого: өөр маршрутад онооно, өмнөх нь тэр маршрутын түүхэнд үлдэнэ
    ELSE
      v_to := 'assigned';    -- андуурч дарсныг буцаахад маршрутдаа үлдэнэ
    END IF;
  END IF;
  UPDATE public.orders SET status = v_to, status_at = v_at, attempt = v_attempt, route_id = v_route
   WHERE tenant_id = o.tenant_id AND id = p_order;
  INSERT INTO public.order_events (tenant_id, order_id, kind, action_id, from_status, to_status, attempt, reason, note,
                                   source, actor_id, api_key_id, occurred_at)
  VALUES (o.tenant_id, p_order, 'status', p_action, o.status, v_to, v_attempt, p_reason, p_note, p_source,
          CASE WHEN p_source <> 'api' THEN p_actor END, CASE WHEN p_source = 'api' THEN p_actor END, v_at);
  RETURN 'ok';
END $$;
DO $$ BEGIN
  EXECUTE format('GRANT gps_order_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $$;
DROP TABLE driver_actions;
