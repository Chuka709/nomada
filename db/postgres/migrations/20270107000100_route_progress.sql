-- Маршрутын явц (M07, ADR-0021 3-р PR): цэгт ирсэн/явсан, ирэх цаг, хоцролтын мэдэгдэл.
--
-- 1. Эхэлсэн маршрутыг хянана (routes.tracking): захиалгын төлөв өөрчлөгдөхөд доорх trigger тооцож, цэгүүдийг нь
--    outbox → `route.stops` (compacted) руу бичнэ. `stream routes` ирсэн/явсныг илрүүлж app.apply_route_event()-ээр буцаана.
-- 2. `dispatch` процесс (API-ийн код) 1 минут тутам ирэх цагийг тооцож app.save_route_eta()-ээр хадгална.
-- 3. Хоцролтын мэдэгдэл — `alerts`-ийн дүрэмгүй мөр (route_id-тай): төв, и-мэйл, Telegram, webhook бүгд ADR-0019-ийн замаар.
-- 4. Хүн гараар тэмдэглэснийг (source = 'user') GPS хэзээ ч дарж бичихгүй.
--
-- Role-ууд (NOLOGIN):
--   gps_route_sink   — `stream routes`-ийн login үүний гишүүн.
--   gps_dispatch     — `dispatch` процессын login үүний гишүүн.
--   gps_route_writer — функцуудын эзэн (SECURITY DEFINER); хэн ч энэ role-оор нэвтрэхгүй.

-- migrate:up
ALTER TABLE outbox DROP CONSTRAINT outbox_topic_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_topic_check
  CHECK (topic IN ('device.registry', 'integration.events', 'unit.groups', 'device.commands', 'alert.rules',
                   'geofences', 'route.stops'));

ALTER TABLE routes
  -- Эхний захиалга «замдаа» болсон, сүүлийнх нь дууссан мөч (захиалгын trigger).
  ADD COLUMN started_at       timestamptz,
  ADD COLUMN finished_at      timestamptz,
  ADD COLUMN tracking         boolean NOT NULL DEFAULT false,
  ADD COLUMN eta_claimed_at   timestamptz,
  -- Сүүлийн амжилттай тооцоо. eta_error — түүнээс хойшхи оролдлогын алдаа: хуучин цагийг шинэ гэж харуулахгүй.
  ADD COLUMN eta_at           timestamptz,
  ADD COLUMN eta_error        text CHECK (eta_error IN ('position', 'unavailable', 'no_route')),
  ADD COLUMN eta_end_at       timestamptz,
  ADD COLUMN late_notified_at timestamptz,
  ADD CONSTRAINT routes_tracking_started CHECK (NOT tracking OR started_at IS NOT NULL);
CREATE INDEX routes_tracking_idx ON routes (eta_claimed_at) WHERE tracking;

ALTER TABLE route_stops
  ADD COLUMN arrived_at       timestamptz,
  ADD COLUMN arrived_source   text CHECK (arrived_source IN ('gps', 'user')),
  ADD COLUMN departed_at      timestamptz,
  ADD COLUMN departed_source  text CHECK (departed_source IN ('gps', 'user')),
  ADD COLUMN eta_arrive_at    timestamptz,
  ADD COLUMN late_notified_at timestamptz,
  ADD CONSTRAINT route_stops_arrived CHECK ((arrived_at IS NULL) = (arrived_source IS NULL)),
  ADD CONSTRAINT route_stops_departed CHECK (
    (departed_at IS NULL) = (departed_source IS NULL)
    AND (departed_at IS NULL OR (arrived_at IS NOT NULL AND departed_at >= arrived_at)));

-- Valhalla-гийн хугацааг тухайн машины бодит аялалтай тулгасан үржүүлэгч (ADR-0021 §5). Мөргүй бол 1.2.
CREATE TABLE unit_drive_factors (
  tenant_id   uuid NOT NULL,
  unit_id     uuid NOT NULL,
  factor      double precision NOT NULL DEFAULT 1.2 CHECK (factor BETWEEN 1.0 AND 1.6),
  -- Тооцоонд орсон аялал; 10-аас цөөн бол factor нь анхдагч.
  trips       integer NOT NULL DEFAULT 0 CHECK (trips >= 0),
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, unit_id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE unit_drive_factors ENABLE ROW LEVEL SECURITY;
ALTER TABLE unit_drive_factors FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON unit_drive_factors TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT ON unit_drive_factors TO gps_app;

-- Дүрмээс биш, маршрутаас гарсан мэдэгдэл.
ALTER TABLE alerts
  ALTER COLUMN rule_id DROP NOT NULL,
  ALTER COLUMN rule_version DROP NOT NULL,
  ADD COLUMN route_id uuid,
  ADD CONSTRAINT alerts_source CHECK ((rule_id IS NULL) = (rule_version IS NULL) AND (rule_id IS NULL OR route_id IS NULL)),
  ADD FOREIGN KEY (tenant_id, route_id) REFERENCES routes (tenant_id, id) ON DELETE SET NULL (route_id);
CREATE INDEX alerts_route_idx ON alerts (tenant_id, route_id) WHERE route_id IS NOT NULL;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['gps_route_sink', 'gps_dispatch', 'gps_route_writer'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE', r);
    END IF;
  END LOOP;
  IF NOT pg_has_role(current_user, 'gps_route_writer', 'SET') THEN
    EXECUTE format('GRANT gps_route_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  END IF;
END
$$;
GRANT USAGE ON SCHEMA app TO gps_route_sink, gps_dispatch, gps_route_writer;

CREATE POLICY route_writer_all ON routes TO gps_route_writer USING (true) WITH CHECK (true);
CREATE POLICY route_writer_all ON route_stops TO gps_route_writer USING (true) WITH CHECK (true);
CREATE POLICY route_writer_all ON unit_drive_factors TO gps_route_writer USING (true) WITH CHECK (true);
CREATE POLICY route_writer_read ON route_stop_orders FOR SELECT TO gps_route_writer USING (true);
CREATE POLICY route_writer_read ON orders FOR SELECT TO gps_route_writer USING (true);
CREATE POLICY route_writer_read ON units FOR SELECT TO gps_route_writer USING (true);
CREATE POLICY route_writer_read ON tenants FOR SELECT TO gps_route_writer USING (true);
CREATE POLICY route_writer_insert ON outbox FOR INSERT TO gps_route_writer WITH CHECK (topic = 'route.stops');
CREATE POLICY route_writer_insert ON alerts FOR INSERT TO gps_route_writer WITH CHECK (rule_id IS NULL);
GRANT SELECT, UPDATE (started_at, finished_at, tracking, eta_claimed_at, eta_at, eta_error, eta_end_at, late_notified_at)
  ON routes TO gps_route_writer;
GRANT SELECT, UPDATE (arrived_at, arrived_source, departed_at, departed_source, eta_arrive_at, late_notified_at)
  ON route_stops TO gps_route_writer;
GRANT SELECT, INSERT, UPDATE ON unit_drive_factors TO gps_route_writer;
GRANT SELECT ON route_stop_orders TO gps_route_writer;
GRANT SELECT (tenant_id, id, route_id, status, pickup_from, pickup_to, dropoff_from, dropoff_to) ON orders TO gps_route_writer;
GRANT SELECT (tenant_id, id, status) ON units TO gps_route_writer;
GRANT SELECT (id, status, timezone) ON tenants TO gps_route_writer;
GRANT INSERT ON outbox, alerts TO gps_route_writer;

-- ---------- Хянах маршрут → route.stops ----------
-- nomada.route.v1.RouteStops. Хянахгүй, устгасан маршрут → tombstone.
CREATE FUNCTION app.emit_route_stops(p_tenant uuid, p_route uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
  AS $$
  INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
  SELECT p_tenant, 'route.stops', p_route::text,
         (SELECT app.pb_string(1, p_tenant::text) || app.pb_string(2, r.id::text) || app.pb_string(3, r.unit_id::text)
              || app.pb_text(4, json_build_object(
                   'from_ms', floor(extract(epoch FROM least(r.start_at, r.started_at)) * 1000)::bigint,
                   'stops', (SELECT json_agg(json_build_object('id', s.id, 'lat', round(public.ST_Y(s.location)::numeric, 7),
                                                               'lon', round(public.ST_X(s.location)::numeric, 7),
                                                               'radius_m', s.radius_m) ORDER BY s.position)
                               FROM public.route_stops s WHERE s.tenant_id = p_tenant AND s.route_id = r.id))::text)
            FROM public.routes r
           WHERE r.tenant_id = p_tenant AND r.id = p_route AND r.tracking
             AND EXISTS (SELECT 1 FROM public.route_stops s WHERE s.tenant_id = p_tenant AND s.route_id = r.id))
$$;

CREATE FUNCTION app.tg_routes_track() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  PERFORM app.emit_route_stops(OLD.tenant_id, OLD.id);
  RETURN NULL;
END $$;
CREATE TRIGGER routes_track AFTER UPDATE ON routes FOR EACH ROW
  WHEN (OLD.tracking IS DISTINCT FROM NEW.tracking
        OR (NEW.tracking AND least(OLD.start_at, OLD.started_at) IS DISTINCT FROM least(NEW.start_at, NEW.started_at)))
  EXECUTE FUNCTION app.tg_routes_track();
CREATE TRIGGER routes_untrack AFTER DELETE ON routes FOR EACH ROW WHEN (OLD.tracking)
  EXECUTE FUNCTION app.tg_routes_track();

-- Явж буй маршрутын цэг нэмэгдэх, хасагдах, дараалал өөрчлөгдөх. Ирсэн/явсан, ETA бичихэд ажиллахгүй.
CREATE FUNCTION app.tg_route_stops_track() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM app.emit_route_stops(r.tenant_id, r.id) FROM public.routes r
     WHERE r.tracking AND (r.tenant_id, r.id) IN (
       SELECT n.tenant_id, n.route_id FROM changed n JOIN before o ON o.id = n.id
        WHERE (n.position, n.radius_m) IS DISTINCT FROM (o.position, o.radius_m)
           OR public.ST_AsBinary(n.location) IS DISTINCT FROM public.ST_AsBinary(o.location));
  ELSE
    PERFORM app.emit_route_stops(r.tenant_id, r.id) FROM public.routes r
     WHERE r.tracking AND (r.tenant_id, r.id) IN (SELECT n.tenant_id, n.route_id FROM changed n);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER route_stops_track_ins AFTER INSERT ON route_stops
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_route_stops_track();
CREATE TRIGGER route_stops_track_upd AFTER UPDATE ON route_stops
  REFERENCING NEW TABLE AS changed OLD TABLE AS before FOR EACH STATEMENT EXECUTE FUNCTION app.tg_route_stops_track();
CREATE TRIGGER route_stops_track_del AFTER DELETE ON route_stops
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_route_stops_track();

-- Захиалгын төлөвөөс маршрут эхэлсэн, дууссаныг тооцно. Дууссаны дараа app.stop_tracking() унтраатал хянасаар: сүүлийн
-- цэгээс явсан цаг хүргэснийг тэмдэглэсний дараа ирдэг.
CREATE FUNCTION app.tg_orders_route_progress() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  r       record;
  v_begun boolean;
  v_open  boolean;
BEGIN
  FOR r IN SELECT x.id, x.tenant_id, x.started_at FROM public.routes x
            WHERE x.tenant_id = NEW.tenant_id AND x.id IN (OLD.route_id, NEW.route_id) ORDER BY x.id FOR UPDATE LOOP
    SELECT coalesce(bool_or(o.status IN ('in_progress', 'delivered', 'failed')), false),
           coalesce(bool_or(o.status IN ('assigned', 'accepted', 'in_progress')), false)
      INTO v_begun, v_open
      FROM public.orders o WHERE o.tenant_id = r.tenant_id AND o.route_id = r.id;
    -- Амжилтгүй болоод өөр маршрутад шилжсэн захиалга: маршрут эхэлсэн хэвээр.
    v_begun := v_begun OR (r.started_at IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.route_stop_orders i JOIN public.orders o ON o.tenant_id = i.tenant_id AND o.id = i.order_id
       WHERE i.tenant_id = r.tenant_id AND i.route_id = r.id AND o.route_id IS DISTINCT FROM r.id));
    UPDATE public.routes x
       SET started_at = CASE WHEN v_begun THEN coalesce(x.started_at, now()) END,
           finished_at = CASE WHEN NOT v_open THEN coalesce(x.finished_at, now()) END,
           tracking = v_begun AND (v_open OR x.tracking)
     WHERE x.tenant_id = r.tenant_id AND x.id = r.id;
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER orders_route_progress AFTER UPDATE ON orders FOR EACH ROW
  WHEN ((OLD.status, OLD.route_id) IS DISTINCT FROM (NEW.status, NEW.route_id)
        AND (OLD.route_id IS NOT NULL OR NEW.route_id IS NOT NULL))
  EXECUTE FUNCTION app.tg_orders_route_progress();

-- ---------- stream routes ----------
-- 'applied' | 'stale' (давтагдсан, хүн тэмдэглэсэн, цэг хасагдсан). Хоцорч ирсэн бичлэг ирсэн цагийг урагшлуулж болно.
CREATE FUNCTION app.apply_route_event(p_tenant uuid, p_route uuid, p_stop uuid, p_type text, p_at timestamptz) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF p_type = 'arrived' THEN
    UPDATE public.route_stops s SET arrived_at = p_at, arrived_source = 'gps', eta_arrive_at = NULL
     WHERE s.tenant_id = p_tenant AND s.route_id = p_route AND s.id = p_stop
       AND (s.arrived_at IS NULL OR (s.arrived_source = 'gps' AND s.arrived_at > p_at));
  ELSIF p_type = 'departed' THEN
    UPDATE public.route_stops s SET departed_at = p_at, departed_source = 'gps'
     WHERE s.tenant_id = p_tenant AND s.route_id = p_route AND s.id = p_stop
       AND s.departed_at IS NULL AND s.arrived_at <= p_at;
  ELSE
    RAISE EXCEPTION 'apply_route_event: төрөл %', p_type USING ERRCODE = '22023';
  END IF;
  RETURN CASE WHEN FOUND THEN 'applied' ELSE 'stale' END;
END $$;

-- ---------- dispatch ----------
-- Ирэх цаг нь тооцох болсон маршрутууд. Олон процесс зэрэг ажиллаж болно.
CREATE FUNCTION app.claim_route_etas(p_limit integer, p_every_s integer) RETURNS SETOF jsonb
  LANGUAGE sql VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  WITH due AS (
    SELECT r.tenant_id, r.id FROM public.routes r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
     WHERE r.tracking AND r.finished_at IS NULL
       AND (r.eta_claimed_at IS NULL OR r.eta_claimed_at <= now() - make_interval(secs => p_every_s))
     ORDER BY r.eta_claimed_at NULLS FIRST LIMIT p_limit FOR UPDATE OF r SKIP LOCKED
  ), hit AS (
    UPDATE public.routes r SET eta_claimed_at = now() FROM due d
     WHERE r.tenant_id = d.tenant_id AND r.id = d.id RETURNING r.*
  )
  SELECT jsonb_build_object(
           'tenant_id', h.tenant_id, 'route_id', h.id, 'unit_id', h.unit_id, 'version', h.version,
           'factor', coalesce(f.factor, 1.2),
           'back', CASE WHEN h.return_to_start THEN
             jsonb_build_object('lat', public.ST_Y(h.start_location), 'lon', public.ST_X(h.start_location)) END,
           'stops', (
             SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'id', s.id, 'lat', public.ST_Y(s.location), 'lon', public.ST_X(s.location), 'service_s', s.service_s,
                      'arrived_at', s.arrived_at, 'departed_at', s.departed_at, 'open', w.open, 'from', w.from_at,
                      'to', w.to_at) ORDER BY s.position), '[]')
               FROM public.route_stops s
               CROSS JOIN LATERAL (
                 SELECT coalesce(bool_or(o.status IN ('assigned', 'accepted', 'in_progress')), false) AS open,
                        max(CASE i.action WHEN 'pickup' THEN o.pickup_from ELSE o.dropoff_from END) AS from_at,
                        min(CASE i.action WHEN 'pickup' THEN o.pickup_to ELSE o.dropoff_to END) AS to_at
                   FROM public.route_stop_orders i
                   JOIN public.orders o ON o.tenant_id = i.tenant_id AND o.id = i.order_id AND o.route_id = i.route_id
                                       AND o.status <> 'cancelled'
                  WHERE i.tenant_id = s.tenant_id AND i.route_id = s.route_id AND i.stop_id = s.id) w
              WHERE s.tenant_id = h.tenant_id AND s.route_id = h.id))
    FROM hit h
    LEFT JOIN public.unit_drive_factors f ON f.tenant_id = h.tenant_id AND f.unit_id = h.unit_id
$$;

-- Үр дүн. p_stops: [{id, arrive_at, to, late}] — үлдсэн цэгүүд. Буцаах: 'ok' | 'notified' | 'stale'.
-- Хоцрох цэгийг нэг л удаа мэдэгдэнэ; маршрутын мэдэгдэл хооронд ≥ 30 мин: замын саатал бүх цэгт дараалан хүрдэг.
CREATE FUNCTION app.save_route_eta(p_tenant uuid, p_route uuid, p_version integer, p_error text, p_end timestamptz,
                                   p_stops jsonb, p_lat double precision, p_lon double precision) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  r      record;
  v_zone text;
  v_late uuid[];
  v_text text;
BEGIN
  SELECT x.unit_id, x.late_notified_at INTO r FROM public.routes x
   WHERE x.tenant_id = p_tenant AND x.id = p_route AND x.version = p_version AND x.tracking AND x.finished_at IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'stale';
  END IF;
  IF p_error IS NOT NULL THEN
    UPDATE public.routes x SET eta_error = p_error WHERE x.tenant_id = p_tenant AND x.id = p_route;
    RETURN 'ok';
  END IF;
  UPDATE public.routes x SET eta_at = now(), eta_error = NULL, eta_end_at = p_end
   WHERE x.tenant_id = p_tenant AND x.id = p_route;
  UPDATE public.route_stops s SET eta_arrive_at = n.arrive_at
    FROM public.route_stops o
    LEFT JOIN jsonb_to_recordset(p_stops) AS n(id uuid, arrive_at timestamptz) ON n.id = o.id
   WHERE o.tenant_id = p_tenant AND o.route_id = p_route AND s.tenant_id = p_tenant AND s.id = o.id
     AND s.arrived_at IS NULL AND s.eta_arrive_at IS DISTINCT FROM n.arrive_at;

  IF r.late_notified_at > now() - interval '30 minutes'
     OR EXISTS (SELECT 1 FROM public.units u WHERE u.tenant_id = p_tenant AND u.id = r.unit_id AND u.status = 'deleted') THEN
    RETURN 'ok';
  END IF;
  SELECT t.timezone INTO v_zone FROM public.tenants t WHERE t.id = p_tenant;
  -- Гадаад сувагт очдог: хаяг, харилцагчийн нэр бичихгүй (ADR-0019 §7).
  SELECT array_agg(s.id),
         format('Хоцрохоор байна: %s-р цэгт %s (%s хүртэл)', min(s.position),
                (array_agg(to_char(n.arrive_at AT TIME ZONE v_zone, 'HH24:MI') ORDER BY s.position))[1],
                (array_agg(to_char(n."to" AT TIME ZONE v_zone, 'HH24:MI') ORDER BY s.position))[1])
         || CASE WHEN count(*) > 1 THEN format(' ба өөр %s цэг', count(*) - 1) ELSE '' END
    INTO v_late, v_text
    FROM jsonb_to_recordset(p_stops) AS n(id uuid, arrive_at timestamptz, "to" timestamptz, late boolean)
    JOIN public.route_stops s ON s.tenant_id = p_tenant AND s.route_id = p_route AND s.id = n.id
   WHERE n.late AND s.arrived_at IS NULL AND s.late_notified_at IS NULL;
  IF v_late IS NULL THEN
    RETURN 'ok';
  END IF;
  INSERT INTO public.alerts (tenant_id, id, route_id, rule_name, severity, unit_id, started_at, fired_at, ended_at,
                             latitude, longitude, late)
  VALUES (p_tenant, gen_random_uuid(), p_route, v_text, 'warning', r.unit_id, now(), now(), now(), p_lat, p_lon, false);
  UPDATE public.route_stops s SET late_notified_at = now() WHERE s.tenant_id = p_tenant AND s.id = ANY (v_late);
  UPDATE public.routes x SET late_notified_at = now() WHERE x.tenant_id = p_tenant AND x.id = p_route;
  RETURN 'notified';
END $$;

-- Дууссанаас 2 цаг, эсвэл 7 хоног дуусаагүй орхисон маршрутыг хянахаа болино.
CREATE FUNCTION app.stop_tracking() RETURNS integer
  LANGUAGE sql VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  WITH upd AS (
    UPDATE public.routes r SET tracking = false
     WHERE r.tracking AND (r.finished_at < now() - interval '2 hours'
                           OR greatest(r.start_at, r.started_at) < now() - interval '7 days')
    RETURNING 1
  ) SELECT count(*)::integer FROM upd
$$;

-- Үржүүлэгчийг нь тооцох нэг машин (маршруттай, хоногт нэг удаа). Тооцоо бүтэлгүйтвэл маргааш дахин.
CREATE FUNCTION app.claim_drive_factor() RETURNS TABLE (tenant_id uuid, unit_id uuid)
  LANGUAGE sql VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  INSERT INTO public.unit_drive_factors AS f (tenant_id, unit_id)
  SELECT r.tenant_id, r.unit_id FROM public.routes r
    JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'active'
    LEFT JOIN public.unit_drive_factors x ON x.tenant_id = r.tenant_id AND x.unit_id = r.unit_id
   WHERE r.service_date >= current_date - 1 AND (x.computed_at IS NULL OR x.computed_at < now() - interval '1 day')
   ORDER BY x.computed_at NULLS FIRST LIMIT 1
  ON CONFLICT ON CONSTRAINT unit_drive_factors_pkey DO UPDATE SET computed_at = now()
   WHERE f.computed_at < now() - interval '1 day'
  RETURNING f.tenant_id, f.unit_id
$$;
CREATE FUNCTION app.save_drive_factor(p_tenant uuid, p_unit uuid, p_factor double precision, p_trips integer) RETURNS void
  LANGUAGE sql VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  UPDATE public.unit_drive_factors f SET factor = p_factor, trips = p_trips, computed_at = now()
   WHERE f.tenant_id = p_tenant AND f.unit_id = p_unit
$$;

-- Хяналт: явж буй маршрут, хамгийн удаан тооцоогүй нь (секунд).
CREATE FUNCTION app.dispatch_backlog() RETURNS TABLE (active bigint, oldest_s double precision)
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT count(*), coalesce(max(extract(epoch FROM now() - coalesce(r.eta_claimed_at, r.started_at))), 0)
    FROM public.routes r WHERE r.tracking AND r.finished_at IS NULL
$$;

GRANT CREATE ON SCHEMA app TO gps_route_writer;
ALTER FUNCTION app.emit_route_stops(uuid, uuid) OWNER TO gps_route_writer;
ALTER FUNCTION app.tg_routes_track() OWNER TO gps_route_writer;
ALTER FUNCTION app.tg_route_stops_track() OWNER TO gps_route_writer;
ALTER FUNCTION app.tg_orders_route_progress() OWNER TO gps_route_writer;
ALTER FUNCTION app.apply_route_event(uuid, uuid, uuid, text, timestamptz) OWNER TO gps_route_writer;
ALTER FUNCTION app.claim_route_etas(integer, integer) OWNER TO gps_route_writer;
ALTER FUNCTION app.save_route_eta(uuid, uuid, integer, text, timestamptz, jsonb, double precision, double precision)
  OWNER TO gps_route_writer;
ALTER FUNCTION app.stop_tracking() OWNER TO gps_route_writer;
ALTER FUNCTION app.claim_drive_factor() OWNER TO gps_route_writer;
ALTER FUNCTION app.save_drive_factor(uuid, uuid, double precision, integer) OWNER TO gps_route_writer;
ALTER FUNCTION app.dispatch_backlog() OWNER TO gps_route_writer;
REVOKE CREATE ON SCHEMA app FROM gps_route_writer;
GRANT EXECUTE ON FUNCTION app.pb_varint(integer, bigint), app.pb_string(integer, text), app.pb_text(integer, text)
  TO gps_route_writer;

SET LOCAL ROLE gps_route_writer;
REVOKE EXECUTE ON FUNCTION
  app.emit_route_stops(uuid, uuid), app.tg_routes_track(), app.tg_route_stops_track(), app.tg_orders_route_progress(),
  app.apply_route_event(uuid, uuid, uuid, text, timestamptz), app.claim_route_etas(integer, integer),
  app.save_route_eta(uuid, uuid, integer, text, timestamptz, jsonb, double precision, double precision),
  app.stop_tracking(), app.claim_drive_factor(), app.save_drive_factor(uuid, uuid, double precision, integer),
  app.dispatch_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_route_event(uuid, uuid, uuid, text, timestamptz) TO gps_route_sink;
GRANT EXECUTE ON FUNCTION
  app.claim_route_etas(integer, integer),
  app.save_route_eta(uuid, uuid, integer, text, timestamptz, jsonb, double precision, double precision),
  app.stop_tracking(), app.claim_drive_factor(), app.save_drive_factor(uuid, uuid, double precision, integer),
  app.dispatch_backlog() TO gps_dispatch;
RESET ROLE;

-- migrate:down
DROP TRIGGER orders_route_progress ON orders;
DROP TRIGGER route_stops_track_del ON route_stops;
DROP TRIGGER route_stops_track_upd ON route_stops;
DROP TRIGGER route_stops_track_ins ON route_stops;
DROP TRIGGER routes_untrack ON routes;
DROP TRIGGER routes_track ON routes;
DROP FUNCTION app.dispatch_backlog();
DROP FUNCTION app.save_drive_factor(uuid, uuid, double precision, integer);
DROP FUNCTION app.claim_drive_factor();
DROP FUNCTION app.stop_tracking();
DROP FUNCTION app.save_route_eta(uuid, uuid, integer, text, timestamptz, jsonb, double precision, double precision);
DROP FUNCTION app.claim_route_etas(integer, integer);
DROP FUNCTION app.apply_route_event(uuid, uuid, uuid, text, timestamptz);
DROP FUNCTION app.tg_orders_route_progress();
DROP FUNCTION app.tg_route_stops_track();
DROP FUNCTION app.tg_routes_track();
DROP FUNCTION app.emit_route_stops(uuid, uuid);
DROP TABLE unit_drive_factors;
DROP POLICY route_writer_all ON routes;
DROP POLICY route_writer_all ON route_stops;
DROP POLICY route_writer_read ON route_stop_orders;
DROP POLICY route_writer_read ON orders;
DROP POLICY route_writer_read ON units;
DROP POLICY route_writer_read ON tenants;
DROP POLICY route_writer_insert ON outbox;
DROP POLICY route_writer_insert ON alerts;
REVOKE ALL ON routes, route_stops, route_stop_orders, orders, units, tenants, outbox, alerts FROM gps_route_writer;
REVOKE EXECUTE ON FUNCTION app.pb_varint(integer, bigint), app.pb_string(integer, text), app.pb_text(integer, text)
  FROM gps_route_writer;
REVOKE USAGE ON SCHEMA app FROM gps_route_sink, gps_dispatch, gps_route_writer;
DROP ROLE IF EXISTS gps_route_sink;
DROP ROLE IF EXISTS gps_dispatch;
DROP ROLE IF EXISTS gps_route_writer;
DELETE FROM alert_deliveries d USING alerts a
 WHERE a.tenant_id = d.tenant_id AND a.id = d.alert_id AND a.rule_id IS NULL;
DELETE FROM alert_actions x USING alerts a WHERE a.tenant_id = x.tenant_id AND a.id = x.alert_id AND a.rule_id IS NULL;
DELETE FROM alerts WHERE rule_id IS NULL;
ALTER TABLE alerts DROP CONSTRAINT alerts_source, DROP COLUMN route_id, ALTER COLUMN rule_id SET NOT NULL,
  ALTER COLUMN rule_version SET NOT NULL;
ALTER TABLE route_stops DROP COLUMN arrived_at, DROP COLUMN arrived_source, DROP COLUMN departed_at,
  DROP COLUMN departed_source, DROP COLUMN eta_arrive_at, DROP COLUMN late_notified_at;
ALTER TABLE routes DROP COLUMN started_at, DROP COLUMN finished_at, DROP COLUMN tracking, DROP COLUMN eta_claimed_at,
  DROP COLUMN eta_at, DROP COLUMN eta_error, DROP COLUMN eta_end_at, DROP COLUMN late_notified_at;
DELETE FROM outbox WHERE topic = 'route.stops';
ALTER TABLE outbox DROP CONSTRAINT outbox_topic_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_topic_check
  CHECK (topic IN ('device.registry', 'integration.events', 'unit.groups', 'device.commands', 'alert.rules',
                   'geofences'));
