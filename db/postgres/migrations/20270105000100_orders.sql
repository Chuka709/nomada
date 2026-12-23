-- Захиалга (M07, ADR-0021 1-р PR; OpenAPI Order). Маршрут, машинд оноох нь дараагийн migration-д.
--
-- 1. Төлөвийг зөвхөн app.transition_order өөрчилнө: gps_app-д orders.status-ийн UPDATE эрх байхгүй. Шилжилт бүр
--    order_events-д үлдэнэ; тэр хүснэгтийг засах, устгах эрх хэнд ч алга.
-- 2. Цэгтэй (places) холбосон захиалгын хаяг, байршил нь хуулбар: цэгийг засахад зөвхөн `new` захиалга дагана.
-- 3. «Жолооч» үүрэг `orders.manage`-ийн оронд `orders.perform`-той болно (ADR-0021 §7).
--
-- gps_order_writer — функцийн эзэн (SECURITY DEFINER); хэн ч энэ role-оор нэвтрэхгүй.

-- migrate:up
ALTER DOMAIN app.permission DROP CONSTRAINT permission_known;
ALTER DOMAIN app.permission ADD CONSTRAINT permission_known CHECK (VALUE IN (
  'positions.view', 'history.view', 'reports.view', 'geofences.edit', 'units.configure', 'commands.send',
  'orders.manage',    -- захиалга, маршрут төлөвлөх
  'orders.perform',   -- зөвхөн өөрт оноосон ажлыг гүйцэтгэх (жолооч)
  'users.manage', 'billing.manage'
));
INSERT INTO role_permissions (tenant_id, role_id, permission)
SELECT tenant_id, id, 'orders.perform' FROM roles WHERE builtin IN ('owner', 'driver')
ON CONFLICT DO NOTHING;
DELETE FROM role_permissions p USING roles r
 WHERE r.tenant_id = p.tenant_id AND r.id = p.role_id AND r.builtin = 'driver' AND p.permission = 'orders.manage';

CREATE TABLE order_counters (
  tenant_id uuid PRIMARY KEY REFERENCES tenants (id),
  last      bigint NOT NULL
);

CREATE TABLE orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  -- Байгууллага дотор дараалсан, хүнд хэлэхэд хялбар дугаар (trigger өгнө).
  number           bigint NOT NULL,
  external_id      text CHECK (length(external_id) BETWEEN 1 AND 128),
  status           text NOT NULL DEFAULT 'new'
                   CHECK (status IN ('new', 'assigned', 'accepted', 'in_progress', 'delivered', 'failed', 'cancelled')),
  status_at        timestamptz NOT NULL DEFAULT now(),
  attempt          integer NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  customer         text CHECK (length(customer) BETWEEN 1 AND 200),
  phone            text CHECK (length(phone) BETWEEN 1 AND 64),
  goods            text CHECK (length(goods) BETWEEN 1 AND 1000),
  weight_kg        double precision CHECK (weight_kg > 0 AND weight_kg <= 1000000),
  volume_m3        double precision CHECK (volume_m3 > 0 AND volume_m3 <= 10000),
  note             text CHECK (length(note) BETWEEN 1 AND 2000),
  -- Ачих цэг заавал биш.
  pickup_place_id  uuid,
  pickup_name      text CHECK (length(pickup_name) BETWEEN 1 AND 200),
  pickup_address   text CHECK (length(pickup_address) BETWEEN 1 AND 500),
  pickup_location  geometry(Point, 4326),
  pickup_from      timestamptz,
  pickup_to        timestamptz,
  dropoff_place_id uuid,
  dropoff_name     text CHECK (length(dropoff_name) BETWEEN 1 AND 200),
  dropoff_address  text NOT NULL CHECK (length(dropoff_address) BETWEEN 1 AND 500),
  -- NULL — хаяг газрын зураг дээр тэмдэглэгдээгүй.
  dropoff_location geometry(Point, 4326),
  dropoff_from     timestamptz,
  dropoff_to       timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by),
  FOREIGN KEY (tenant_id, pickup_place_id) REFERENCES places (tenant_id, id) ON DELETE SET NULL (pickup_place_id),
  FOREIGN KEY (tenant_id, dropoff_place_id) REFERENCES places (tenant_id, id) ON DELETE SET NULL (dropoff_place_id),
  CHECK (pickup_address IS NOT NULL
         OR num_nonnulls(pickup_place_id, pickup_name, pickup_location, pickup_from, pickup_to) = 0),
  CHECK (pickup_from <= pickup_to),
  CHECK (dropoff_from <= dropoff_to)
);
CREATE UNIQUE INDEX orders_external_id_key ON orders (tenant_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX orders_status_idx ON orders (tenant_id, status, number DESC);
CREATE INDEX orders_pickup_place_idx ON orders (tenant_id, pickup_place_id) WHERE pickup_place_id IS NOT NULL;
CREATE INDEX orders_dropoff_place_idx ON orders (tenant_id, dropoff_place_id) WHERE dropoff_place_id IS NOT NULL;
CREATE INDEX orders_created_by_idx ON orders (tenant_id, created_by);
CREATE TRIGGER orders_touch BEFORE UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE order_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  order_id    uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('created', 'edited', 'status')),
  -- Клиент дээр үүсгэсэн: давтан илгээхэд хоёр удаа хийгдэхгүй (ADR-0021 §3).
  action_id   uuid,
  from_status text,
  to_status   text,
  attempt     integer NOT NULL DEFAULT 1,
  reason      text CHECK (reason IN ('absent', 'refused', 'address', 'damaged', 'no_time', 'other')),
  note        text CHECK (length(note) BETWEEN 1 AND 1000),
  -- {"талбар": [өмнөх, дараах]}
  changes     jsonb CHECK (jsonb_typeof(changes) = 'object'),
  source      text NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'device', 'api')),
  actor_id    uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES users (tenant_id, id) ON DELETE SET NULL (actor_id),
  CHECK ((kind = 'status') = (to_status IS NOT NULL))
);
CREATE INDEX order_events_order_idx ON order_events (tenant_id, order_id, id);
CREATE UNIQUE INDEX order_events_action_key ON order_events (tenant_id, action_id) WHERE action_id IS NOT NULL;
CREATE INDEX order_events_actor_idx ON order_events (tenant_id, actor_id) WHERE actor_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_order_writer') THEN
    CREATE ROLE gps_order_writer NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT pg_has_role(current_user, 'gps_order_writer', 'SET') THEN
    EXECUTE format('GRANT gps_order_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  END IF;
END
$$;

ALTER TABLE order_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_counters FORCE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_events FORCE ROW LEVEL SECURITY;
-- Writer ч tenant-ийн context-оос гадагш гарахгүй. Тоолуурт gps_app-д эрх (GRANT) өгөхгүй.
CREATE POLICY tenant_isolation ON order_counters TO gps_app, gps_order_writer
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON orders TO gps_app, gps_order_writer
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON order_events TO gps_app, gps_order_writer
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
-- Төлөвийн мөрийг апп шууд бичихгүй.
CREATE POLICY app_no_status ON order_events AS RESTRICTIVE TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND kind <> 'status');

GRANT SELECT,
  INSERT (tenant_id, external_id, customer, phone, goods, weight_kg, volume_m3, note, pickup_place_id, pickup_name,
          pickup_address, pickup_location, pickup_from, pickup_to, dropoff_place_id, dropoff_name, dropoff_address,
          dropoff_location, dropoff_from, dropoff_to, created_by),
  UPDATE (external_id, customer, phone, goods, weight_kg, volume_m3, note, pickup_place_id, pickup_name,
          pickup_address, pickup_location, pickup_from, pickup_to, dropoff_place_id, dropoff_name, dropoff_address,
          dropoff_location, dropoff_from, dropoff_to)
  ON orders TO gps_app;
GRANT SELECT, INSERT (tenant_id, order_id, kind, changes, source, actor_id, attempt) ON order_events TO gps_app;

GRANT USAGE ON SCHEMA app TO gps_order_writer;
GRANT EXECUTE ON FUNCTION app.current_tenant_id() TO gps_order_writer;
GRANT SELECT, INSERT, UPDATE ON order_counters TO gps_order_writer;
GRANT SELECT, UPDATE (status, status_at, attempt, updated_at, pickup_name, pickup_address, pickup_location,
                      dropoff_name, dropoff_address, dropoff_location) ON orders TO gps_order_writer;
GRANT SELECT, INSERT ON order_events TO gps_order_writer;

-- Дугаарыг tenant-ийн тоолуурын мөрөөр дараалуулна.
CREATE FUNCTION app.tg_order_number() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  INSERT INTO public.order_counters AS c (tenant_id, last) VALUES (NEW.tenant_id, 1)
  ON CONFLICT (tenant_id) DO UPDATE SET last = c.last + 1
  RETURNING c.last INTO NEW.number;
  RETURN NEW;
END $$;

-- Цэгийн нэр, хаяг, байршил засагдахад хараахан оноогоогүй захиалга дагана.
CREATE FUNCTION app.tg_places_orders() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  UPDATE public.orders
     SET dropoff_name = NEW.name, dropoff_address = coalesce(NEW.address, NEW.name), dropoff_location = NEW.location
   WHERE tenant_id = NEW.tenant_id AND dropoff_place_id = NEW.id AND status = 'new';
  UPDATE public.orders
     SET pickup_name = NEW.name, pickup_address = coalesce(NEW.address, NEW.name), pickup_location = NEW.location
   WHERE tenant_id = NEW.tenant_id AND pickup_place_id = NEW.id AND status = 'new';
  RETURN NULL;
END $$;

-- Төлөв солих цорын ганц зам. Буцаах: ok | duplicate (энэ action_id хийгдсэн) | not_found | invalid (боломжгүй
-- шилжилт). `assigned` болгох нь маршрутын ажил: энд хориотой.
CREATE FUNCTION app.transition_order(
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

ALTER FUNCTION app.tg_order_number() OWNER TO gps_order_writer;
ALTER FUNCTION app.tg_places_orders() OWNER TO gps_order_writer;
ALTER FUNCTION app.transition_order(uuid, uuid, text, text, text, uuid, timestamptz, text) OWNER TO gps_order_writer;
REVOKE EXECUTE ON FUNCTION app.tg_order_number(), app.tg_places_orders(),
  app.transition_order(uuid, uuid, text, text, text, uuid, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.transition_order(uuid, uuid, text, text, text, uuid, timestamptz, text) TO gps_app;

CREATE TRIGGER orders_number BEFORE INSERT ON orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_order_number();
CREATE TRIGGER places_orders AFTER UPDATE ON places
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.address IS DISTINCT FROM NEW.address
                     OR OLD.location IS DISTINCT FROM NEW.location)
  EXECUTE FUNCTION app.tg_places_orders();

-- migrate:down
DROP TRIGGER places_orders ON places;
DROP FUNCTION app.transition_order(uuid, uuid, text, text, text, uuid, timestamptz, text);
DROP TABLE order_events, orders, order_counters;
DROP FUNCTION app.tg_places_orders();
DROP FUNCTION app.tg_order_number();
REVOKE EXECUTE ON FUNCTION app.current_tenant_id() FROM gps_order_writer;
REVOKE USAGE ON SCHEMA app FROM gps_order_writer;
INSERT INTO role_permissions (tenant_id, role_id, permission)
SELECT tenant_id, id, 'orders.manage' FROM roles WHERE builtin = 'driver'
ON CONFLICT DO NOTHING;
DELETE FROM role_permissions WHERE permission = 'orders.perform';
ALTER DOMAIN app.permission DROP CONSTRAINT permission_known;
ALTER DOMAIN app.permission ADD CONSTRAINT permission_known CHECK (VALUE IN (
  'positions.view', 'history.view', 'reports.view', 'geofences.edit', 'units.configure', 'commands.send',
  'orders.manage', 'users.manage', 'billing.manage'
));
