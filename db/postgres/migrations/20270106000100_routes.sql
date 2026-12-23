-- Маршрут (M07, ADR-0021 2-р PR; OpenAPI Route): нэг машин, нэг өдрийн ажил; дараалсан цэгүүд, төлөвлөсөн цаг.
--
-- 1. Захиалга нэг үед нэг л маршрутад: orders.route_id-г зөвхөн app.assign_order, app.transition_order өөрчилнө.
--    route_stop_orders-д амжилтгүй болсон оролдлогын мөр үлдэнэ (тэр үед orders.route_id өөр болсон байна).
-- 2. Цэгийн байршил нь хуулбар: бүртгэлтэй цэгийг (places) засахад маршрут өөрчлөгдөхгүй.
-- 3. plan_* нь `plan_version = version` үед л хүчинтэй: зам тооцох гадаад дуудлага transaction-ы гадна явна.

-- migrate:up
CREATE TABLE routes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  unit_id          uuid NOT NULL,
  -- start_at-ийн өдөр, байгууллагын цагийн бүсээр.
  service_date     date NOT NULL,
  start_at         timestamptz NOT NULL,
  -- NULL — эхний цэгээс эхэлнэ.
  start_name       text CHECK (length(start_name) BETWEEN 1 AND 500),
  start_location   geometry(Point, 4326),
  return_to_start  boolean NOT NULL DEFAULT false,
  note             text CHECK (length(note) BETWEEN 1 AND 2000),
  version          integer NOT NULL DEFAULT 1,
  plan_version     integer,
  -- Зам тооцож чадаагүй шалтгаан.
  plan_error       text CHECK (plan_error IN ('unavailable', 'no_route')),
  plan_distance_m  double precision CHECK (plan_distance_m >= 0),
  -- Зөвхөн явах хугацаа.
  plan_drive_s     double precision CHECK (plan_drive_s >= 0),
  plan_end_at      timestamptz,
  plan_path        geometry(LineString, 4326),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by),
  CHECK ((start_name IS NULL) = (start_location IS NULL)),
  CHECK (start_location IS NOT NULL OR NOT return_to_start)
);
CREATE INDEX routes_date_idx ON routes (tenant_id, service_date, id);
CREATE INDEX routes_unit_idx ON routes (tenant_id, unit_id, service_date);
CREATE INDEX routes_created_by_idx ON routes (tenant_id, created_by);
CREATE TRIGGER routes_touch BEFORE UPDATE ON routes
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE route_stops (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL,
  route_id       uuid NOT NULL,
  position       integer NOT NULL CHECK (position >= 1),
  name           text CHECK (length(name) BETWEEN 1 AND 200),
  address        text NOT NULL CHECK (length(address) BETWEEN 1 AND 500),
  location       geometry(Point, 4326) NOT NULL,
  -- Ирсэнд тооцох зай (ADR-0021 §1).
  radius_m       double precision NOT NULL DEFAULT 200 CHECK (radius_m > 0 AND radius_m <= 100000),
  service_s      integer NOT NULL DEFAULT 600 CHECK (service_s BETWEEN 0 AND 86400),
  plan_leg_m     double precision,
  plan_leg_s     double precision,
  plan_arrive_at timestamptz,
  plan_leave_at  timestamptz,
  UNIQUE (tenant_id, id),
  -- Дарааллыг солих үед түр давхцана.
  UNIQUE (tenant_id, route_id, position) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (tenant_id, route_id, id),
  FOREIGN KEY (tenant_id, route_id) REFERENCES routes (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE route_stop_orders (
  tenant_id uuid NOT NULL,
  route_id  uuid NOT NULL,
  stop_id   uuid NOT NULL,
  order_id  uuid NOT NULL,
  action    text NOT NULL CHECK (action IN ('pickup', 'dropoff')),
  PRIMARY KEY (tenant_id, route_id, order_id, action),
  FOREIGN KEY (tenant_id, route_id, stop_id) REFERENCES route_stops (tenant_id, route_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)
);
CREATE INDEX route_stop_orders_stop_idx ON route_stop_orders (tenant_id, route_id, stop_id);
CREATE INDEX route_stop_orders_order_idx ON route_stop_orders (tenant_id, order_id);

ALTER TABLE orders ADD COLUMN route_id uuid,
  ADD FOREIGN KEY (tenant_id, route_id) REFERENCES routes (tenant_id, id),
  ADD CONSTRAINT orders_route_status CHECK (
    CASE status WHEN 'new' THEN route_id IS NULL WHEN 'assigned' THEN route_id IS NOT NULL
                WHEN 'accepted' THEN route_id IS NOT NULL ELSE true END);
CREATE INDEX orders_route_idx ON orders (tenant_id, route_id) WHERE route_id IS NOT NULL;

ALTER TABLE routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE routes FORCE ROW LEVEL SECURITY;
ALTER TABLE route_stops ENABLE ROW LEVEL SECURITY;
ALTER TABLE route_stops FORCE ROW LEVEL SECURITY;
ALTER TABLE route_stop_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE route_stop_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON routes TO gps_app, gps_order_writer
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON route_stops TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON route_stop_orders TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON routes, route_stops, route_stop_orders TO gps_app;
GRANT SELECT (tenant_id, id) ON routes TO gps_order_writer;
GRANT UPDATE (route_id) ON orders TO gps_order_writer;

-- Хэрэглэгчийн харж болох маршрут: машин нь харагддаг. Устгасан машиныг хэн ч «хардаггүй» тул түүний маршрут, захиалга
-- бүх машиныг хардаг хүнд үлдэнэ: эс бөгөөс оноосон захиалга хэнд ч харагдахгүй алга болно.
CREATE FUNCTION app.visible_route_ids(p_user_id uuid) RETURNS TABLE (route_id uuid)
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT r.id FROM public.routes r
   WHERE r.tenant_id = (SELECT app.current_tenant_id())
     AND (r.unit_id IN (SELECT v.unit_id FROM app.visible_unit_ids(p_user_id) v)
          OR EXISTS (SELECT 1 FROM public.units un, public.users u
                      WHERE un.tenant_id = r.tenant_id AND un.id = r.unit_id AND un.status = 'deleted'
                        AND u.tenant_id = r.tenant_id AND u.id = p_user_id AND u.status = 'active'
                        AND u.unit_access = 'all'))
$$;
REVOKE EXECUTE ON FUNCTION app.visible_route_ids(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.visible_route_ids(uuid) TO gps_app;

-- Маршрутад оноох (p_route), эсвэл хасах (NULL). ok | not_found | invalid. p_info — түүхэнд үлдэх машин, өдөр.
-- Замд гарсан, дууссан захиалгыг хасахгүй; цуцалсныг хасахад төлөв нь хэвээр.
CREATE FUNCTION app.assign_order(p_order uuid, p_route uuid, p_actor uuid, p_info jsonb) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  o record;
  v_to text;
BEGIN
  SELECT x.tenant_id, x.status, x.attempt, x.route_id INTO o FROM public.orders x
   WHERE x.tenant_id = app.current_tenant_id() AND x.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF p_route IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.routes r WHERE r.tenant_id = o.tenant_id AND r.id = p_route) THEN
      RETURN 'not_found';
    END IF;
    IF o.status <> 'new' THEN
      RETURN 'invalid';
    END IF;
    v_to := 'assigned';
  ELSE
    IF o.route_id IS NULL OR o.status NOT IN ('assigned', 'accepted', 'cancelled') THEN
      RETURN 'invalid';
    END IF;
    v_to := CASE WHEN o.status = 'cancelled' THEN 'cancelled' ELSE 'new' END;
  END IF;
  UPDATE public.orders
     SET route_id = p_route, status = v_to, status_at = CASE WHEN v_to = o.status THEN status_at ELSE now() END
   WHERE tenant_id = o.tenant_id AND id = p_order;
  INSERT INTO public.order_events (tenant_id, order_id, kind, from_status, to_status, attempt, changes, actor_id)
  VALUES (o.tenant_id, p_order, CASE WHEN v_to = o.status THEN 'edited' ELSE 'status' END, o.status,
          CASE WHEN v_to = o.status THEN NULL ELSE v_to END, o.attempt,
          jsonb_build_object('route', CASE WHEN p_route IS NULL THEN jsonb_build_array(p_info, NULL)
                                           ELSE jsonb_build_array(NULL, p_info) END), p_actor);
  RETURN 'ok';
END $$;
ALTER FUNCTION app.assign_order(uuid, uuid, uuid, jsonb) OWNER TO gps_order_writer;
REVOKE EXECUTE ON FUNCTION app.assign_order(uuid, uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assign_order(uuid, uuid, uuid, jsonb) TO gps_app;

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
                                   source, actor_id, occurred_at)
  VALUES (o.tenant_id, p_order, 'status', p_action, o.status, v_to, v_attempt, p_reason, p_note, p_source, p_actor, v_at);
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
BEGIN
  SELECT x.tenant_id, x.status, x.attempt INTO o FROM public.orders x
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
  IF NOT v_allowed THEN
    RETURN 'invalid';
  END IF;
  IF (p_to = 'failed') <> (p_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'амжилтгүй захиалгад л шалтгаан' USING ERRCODE = '23514';
  END IF;
  -- Дахин оролдлого зөвхөн амжилтгүйн дараа: андуурч дарсныг буцаах нь оролдлого биш.
  v_attempt := o.attempt + CASE WHEN o.status = 'failed' AND p_to = 'new' THEN 1 ELSE 0 END;
  UPDATE public.orders SET status = p_to, status_at = v_at, attempt = v_attempt
   WHERE tenant_id = o.tenant_id AND id = p_order;
  INSERT INTO public.order_events (tenant_id, order_id, kind, action_id, from_status, to_status, attempt, reason, note,
                                   source, actor_id, occurred_at)
  VALUES (o.tenant_id, p_order, 'status', p_action, o.status, p_to, v_attempt, p_reason, p_note, p_source, p_actor, v_at);
  RETURN 'ok';
END $$;
DO $$ BEGIN
  EXECUTE format('GRANT gps_order_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $$;
DROP FUNCTION app.assign_order(uuid, uuid, uuid, jsonb);
DROP FUNCTION app.visible_route_ids(uuid);
ALTER TABLE orders DROP CONSTRAINT orders_route_status;
UPDATE orders SET status = 'new' WHERE status IN ('assigned', 'accepted');
ALTER TABLE orders DROP COLUMN route_id;
DROP TABLE route_stop_orders, route_stops, routes;
