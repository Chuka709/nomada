-- Хүргэлтийн баталгаа, маршрутын биелэлтийн тайлан (M07 [P1], ADR-0021 §6, 4-р PR).
--
-- 1. order_files — захиалгад илгээсэн зураг, гарын үсгийн файл (S3: t/<tenant_id>/orders/<order_id>/<id>). Баталгаанд
--    ороогүй нь 7 хоногийн дараа устана (API).
-- 2. delivery_proofs — баталгааны хувилбар. Засахгүй, устгахгүй: gps_app-д UPDATE, DELETE эрхгүй. Залруулга — шинэ мөр.
--    Хувилбар бүр нэг удаагийн хүргэлтэд (order_events) хамаарна: дахин нээгээд хүргэвэл өмнөх баталгаа хүчинтэй биш.
-- 3. report_routes — тайлангийн «Маршрутын биелэлт», «Маршрутын цэг» хүснэгтийн эх өгөгдөл.

-- migrate:up
CREATE TABLE order_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  order_id     uuid NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes   integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  -- Баталгаанд орсон эсэх: ороогүйг нь хурдан олж цэвэрлэнэ.
  attached     boolean NOT NULL DEFAULT false,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, order_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by)
);
CREATE INDEX order_files_loose_idx ON order_files (tenant_id, created_at) WHERE NOT attached;
CREATE INDEX order_files_created_by_idx ON order_files (tenant_id, created_by) WHERE created_by IS NOT NULL;

CREATE TABLE delivery_proofs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  order_id        uuid NOT NULL,
  -- Доорх зургааг trigger тавина.
  version         integer NOT NULL,
  event_id        bigint NOT NULL REFERENCES order_events (id) ON DELETE CASCADE,
  attempt         integer NOT NULL,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  distance_m      double precision,
  radius_m        double precision NOT NULL,
  -- Клиент дээр үүсгэсэн: давтан илгээхэд хоёр удаа хадгалагдахгүй (ADR-0021 §3).
  action_id       uuid,
  recipient       text CHECK (length(recipient) BETWEEN 1 AND 200),
  note            text CHECK (length(note) BETWEEN 1 AND 1000),
  -- Өмнөх хувилбарыг яагаад зассан.
  reason          text CHECK (length(reason) BETWEEN 1 AND 500),
  location        geometry(Point, 4326),
  -- device — илгээсэн төхөөрөмжийнх; unit — тухайн үед машины GPS.
  location_source text CHECK (location_source IN ('device', 'unit')),
  accuracy_m      double precision CHECK (accuracy_m >= 0 AND accuracy_m <= 100000),
  actor_id        uuid,
  UNIQUE (tenant_id, order_id, version),
  UNIQUE (tenant_id, order_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, actor_id) REFERENCES users (tenant_id, id) ON DELETE SET NULL (actor_id),
  CHECK ((location IS NULL) = (location_source IS NULL)),
  CHECK (accuracy_m IS NULL OR location_source = 'device')
);
CREATE UNIQUE INDEX delivery_proofs_action_key ON delivery_proofs (tenant_id, action_id) WHERE action_id IS NOT NULL;
CREATE INDEX delivery_proofs_event_idx ON delivery_proofs (event_id);
CREATE INDEX delivery_proofs_actor_idx ON delivery_proofs (tenant_id, actor_id) WHERE actor_id IS NOT NULL;

CREATE TABLE delivery_proof_files (
  tenant_id uuid NOT NULL,
  order_id  uuid NOT NULL,
  proof_id  uuid NOT NULL,
  file_id   uuid NOT NULL,
  role      text NOT NULL CHECK (role IN ('photo', 'signature')),
  position  integer NOT NULL,
  PRIMARY KEY (tenant_id, proof_id, role, position),
  UNIQUE (tenant_id, proof_id, file_id),
  -- Өөр захиалгын файлыг хавсаргаж болохгүй.
  FOREIGN KEY (tenant_id, order_id, proof_id) REFERENCES delivery_proofs (tenant_id, order_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_id, file_id) REFERENCES order_files (tenant_id, order_id, id),
  CHECK (position BETWEEN 1 AND CASE role WHEN 'signature' THEN 1 ELSE 5 END)
);
CREATE INDEX delivery_proof_files_file_idx ON delivery_proof_files (tenant_id, order_id, file_id);

-- Зөвхөн хүргэсэн захиалгад. Хувилбар, аль хүргэлт болох, цэгээс хэр хол байсныг дуудагч зохиохгүй.
CREATE FUNCTION app.tg_delivery_proof() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  o record;
BEGIN
  SELECT x.status, x.attempt, x.route_id, x.dropoff_location INTO o FROM public.orders x
   WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.order_id FOR UPDATE;
  IF o.status IS DISTINCT FROM 'delivered' THEN
    RAISE EXCEPTION 'баталгаа: хүргээгүй захиалга' USING ERRCODE = '55000';
  END IF;
  SELECT max(e.id) INTO STRICT NEW.event_id FROM public.order_events e
   WHERE e.tenant_id = NEW.tenant_id AND e.order_id = NEW.order_id AND e.to_status = 'delivered';
  SELECT coalesce(max(p.version), 0) + 1 INTO NEW.version FROM public.delivery_proofs p
   WHERE p.tenant_id = NEW.tenant_id AND p.order_id = NEW.order_id;
  NEW.attempt := o.attempt;
  NEW.recorded_at := now();
  SELECT s.radius_m INTO NEW.radius_m FROM public.route_stop_orders i
    JOIN public.route_stops s ON s.tenant_id = i.tenant_id AND s.route_id = i.route_id AND s.id = i.stop_id
   WHERE i.tenant_id = NEW.tenant_id AND i.route_id = o.route_id AND i.order_id = NEW.order_id AND i.action = 'dropoff';
  NEW.radius_m := coalesce(NEW.radius_m, 200);
  NEW.distance_m := public.ST_Distance(o.dropoff_location::public.geography, NEW.location::public.geography);
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION app.tg_delivery_proof() FROM PUBLIC;
CREATE TRIGGER delivery_proofs_fill BEFORE INSERT ON delivery_proofs
  FOR EACH ROW EXECUTE FUNCTION app.tg_delivery_proof();

ALTER TABLE order_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_files FORCE ROW LEVEL SECURITY;
ALTER TABLE delivery_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_proofs FORCE ROW LEVEL SECURITY;
ALTER TABLE delivery_proof_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_proof_files FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_files TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON delivery_proofs TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON delivery_proof_files TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
-- Баталгаанд орсон файлыг устгахыг FK хориглоно.
GRANT SELECT, INSERT, DELETE, UPDATE (attached) ON order_files TO gps_app;
GRANT SELECT, INSERT (id, tenant_id, order_id, action_id, recipient, note, reason, location, location_source, accuracy_m, actor_id)
  ON delivery_proofs TO gps_app;
GRANT SELECT, INSERT ON delivery_proof_files TO gps_app;

-- ---------- Тайлан ----------
CREATE POLICY reports_writer_read ON routes FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON route_stops FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON route_stop_orders FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON orders FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON order_events FOR SELECT TO gps_reports_writer USING (true);
CREATE POLICY reports_writer_read ON delivery_proofs FOR SELECT TO gps_reports_writer USING (true);
GRANT SELECT ON routes, route_stops, route_stop_orders TO gps_reports_writer;
GRANT SELECT (tenant_id, id, status, route_id, pickup_from, pickup_to, dropoff_from, dropoff_to) ON orders TO gps_reports_writer;
GRANT SELECT (id, tenant_id, order_id, to_status) ON order_events TO gps_reports_writer;
GRANT SELECT (tenant_id, order_id, event_id) ON delivery_proofs TO gps_reports_writer;

-- Тайлангийн хугацаанд хамаарах маршрутууд, цэгүүдтэй нь. Цуцалсан захиалга тооцогдохгүй. Амжилтгүй болоод өөр маршрутад
-- шилжсэн захиалга энд «амжилтгүй» хэвээр.
CREATE FUNCTION app.report_routes(p_tenant uuid, p_id uuid, p_attempt integer, p_unit uuid) RETURNS SETOF jsonb
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT jsonb_build_object(
           'date', x.service_date, 'start_at', x.start_at, 'has_start', x.start_location IS NOT NULL,
           'started_at', x.started_at, 'finished_at', x.finished_at,
           'planned', coalesce(x.plan_version = x.version AND x.plan_error IS NULL, false),
           'stops', (
             SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'name', s.name, 'address', s.address, 'service_s', s.service_s, 'leg_m', s.plan_leg_m,
                      'plan_arrive', s.plan_arrive_at, 'arrived', s.arrived_at, 'departed', s.departed_at,
                      'manual', coalesce(s.arrived_source = 'user', false), 'to', w.to_at, 'orders', w.n, 'open', w.open,
                      'drops', w.drops, 'delivered', w.delivered, 'failed', w.failed, 'proofs', w.proofs)
                      ORDER BY s.position), '[]')
               FROM public.route_stops s
               CROSS JOIN LATERAL (
                 SELECT count(*) AS n, count(*) FILTER (WHERE k.status IN ('assigned', 'accepted', 'in_progress')) AS open,
                        count(*) FILTER (WHERE k.action = 'dropoff') AS drops,
                        count(*) FILTER (WHERE k.action = 'dropoff' AND k.status = 'delivered') AS delivered,
                        count(*) FILTER (WHERE k.action = 'dropoff' AND k.status = 'failed') AS failed,
                        count(*) FILTER (WHERE k.action = 'dropoff' AND k.status = 'delivered' AND k.proof) AS proofs,
                        min(k.to_at) AS to_at
                   FROM (
                     SELECT i.action, CASE WHEN o.route_id = i.route_id THEN o.status ELSE 'failed' END AS status,
                            CASE i.action WHEN 'pickup' THEN o.pickup_to ELSE o.dropoff_to END AS to_at,
                            EXISTS (SELECT 1 FROM public.delivery_proofs p
                                     WHERE p.tenant_id = o.tenant_id AND p.order_id = o.id AND p.event_id = (
                                             SELECT max(e.id) FROM public.order_events e WHERE e.tenant_id = o.tenant_id
                                                AND e.order_id = o.id AND e.to_status = 'delivered')) AS proof
                       FROM public.route_stop_orders i
                       JOIN public.orders o ON o.tenant_id = i.tenant_id AND o.id = i.order_id
                      WHERE i.tenant_id = s.tenant_id AND i.route_id = s.route_id AND i.stop_id = s.id) k
                  WHERE k.status <> 'cancelled') w
              WHERE s.tenant_id = x.tenant_id AND s.route_id = x.id AND w.n > 0))
    FROM public.report_runs r
    JOIN public.routes x ON x.tenant_id = r.tenant_id AND x.unit_id = p_unit AND x.service_date BETWEEN r.from_date AND r.to_date
   WHERE r.tenant_id = p_tenant AND r.id = p_id AND r.status = 'running' AND r.attempts = p_attempt
     AND p_unit = ANY (r.unit_ids)
   ORDER BY x.start_at, x.id
$$;
GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.report_routes(uuid, uuid, integer, uuid) OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION app.report_routes(uuid, uuid, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_routes(uuid, uuid, integer, uuid) TO gps_reports;

-- Хуваарийн тайлан: захиалга харах эрхгүй хүнд маршрутын хүснэгт орохгүй (бусад хэсэг нь өөрчлөгдөөгүй).
CREATE OR REPLACE FUNCTION app.enqueue_scheduled_report(p_tenant uuid, p_schedule uuid, p_user uuid, p_from date, p_to date) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  tp       public.report_templates%ROWTYPE;
  v_perms  text[];
  v_tables text[];
  v_groups uuid[];
  v_picked uuid[];
  v_units  uuid[];
  v_names  text[];
BEGIN
  SELECT t.* INTO STRICT tp FROM public.report_templates t JOIN public.report_schedules s
      ON s.tenant_id = t.tenant_id AND s.template_id = t.id
   WHERE s.tenant_id = p_tenant AND s.id = p_schedule;
  SELECT array_agg(rp.permission::text) INTO v_perms
    FROM public.users u JOIN public.role_permissions rp ON rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.status = 'active';
  -- Байршил, захиалга харах эрхгүй бол тэдний хүснэгт орохгүй (api/src/reports/tables.ts TABLE_PERMISSION).
  SELECT array_agg(k ORDER BY n) INTO v_tables FROM unnest(tp.tables) WITH ORDINALITY x (k, n)
   WHERE ('positions.view' = ANY (v_perms) OR k NOT IN ('geofence_visits', 'events', 'last_data'))
     AND ('orders.manage' = ANY (v_perms) OR k NOT IN ('routes', 'route_stops'));
  IF ('reports.view' = ANY (v_perms)) IS NOT TRUE OR v_tables IS NULL THEN
    RETURN 'no_access';
  END IF;

  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_groups FROM jsonb_array_elements_text(tp.scope -> 'group_ids') v;
  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_picked FROM jsonb_array_elements_text(tp.scope -> 'unit_ids') v;
  -- app.visible_unit_ids-тай ижил эрх; тэр нь tenant-ийг session-ы тохиргооноос авдаг, энд солих эрхгүй (ADR-0008).
  WITH RECURSIVE g AS (
    SELECT x.id FROM public.unit_groups x WHERE x.tenant_id = p_tenant AND x.id = ANY (v_groups)
    UNION
    SELECT c.id FROM public.unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = p_tenant
  ), mine AS (
    SELECT ug.group_id AS id FROM public.user_unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.user_id = p_user
    UNION
    SELECT c.id FROM public.unit_groups c JOIN mine ON c.parent_id = mine.id WHERE c.tenant_id = p_tenant
  ), un AS (
    SELECT u.id, u.name FROM public.units u
     WHERE u.tenant_id = p_tenant AND u.status <> 'deleted'
       AND ((SELECT x.unit_access FROM public.users x WHERE x.tenant_id = p_tenant AND x.id = p_user) = 'all'
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN mine ON mine.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
       AND ((tp.scope ->> 'all')::boolean OR u.id = ANY (v_picked)
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN g ON g.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
     ORDER BY u.name, u.id LIMIT 501
  ) SELECT array_agg(un.id ORDER BY un.name, un.id), array_agg(un.name ORDER BY un.name, un.id) FILTER (WHERE un.id = ANY (v_picked))
      INTO v_units, v_names FROM un;
  IF v_units IS NULL THEN
    RETURN 'no_units';
  ELSIF cardinality(v_units) > 500 THEN
    RETURN 'too_many_units';
  END IF;
  -- Нэр: API-ийн гараар захиалсантай ижил («A, B, C +2»).
  SELECT array_agg(x.name) || v_names INTO v_names
    FROM (SELECT ug.name FROM public.unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.id = ANY (v_groups) ORDER BY ug.name) x;

  INSERT INTO public.report_runs (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, options,
                                  schedule_id, schedule_name)
  SELECT p_tenant, p_user, v_tables, v_units,
         CASE WHEN (tp.scope ->> 'all')::boolean THEN 'Бүх машин'
              ELSE coalesce(nullif(left(array_to_string(v_names[1:3], ', '), 180), ''), 'Машин')
                   || CASE WHEN cardinality(v_names) > 3 THEN format(' +%s', cardinality(v_names) - 3) ELSE '' END END,
         p_from, p_to, t.timezone,
         CASE WHEN 'speeding' = ANY (v_tables) THEN jsonb_build_object('speed_limit_kmh', tp.options -> 'speed_limit_kmh') ELSE '{}' END
         || CASE WHEN 'geofence_visits' = ANY (v_tables) THEN jsonb_build_object('geofence_ids', tp.options -> 'geofence_ids') ELSE '{}' END,
         p_schedule, tp.name
    FROM public.tenants t WHERE t.id = p_tenant;
  RETURN NULL;
END $$;

-- migrate:down
DELETE FROM report_runs WHERE tables && ARRAY['routes', 'route_stops'];
UPDATE report_templates SET tables = array_remove(array_remove(tables, 'routes'), 'route_stops')
 WHERE tables && ARRAY['routes', 'route_stops'] AND NOT tables <@ ARRAY['routes', 'route_stops'];
DELETE FROM report_templates WHERE tables && ARRAY['routes', 'route_stops'];
CREATE OR REPLACE FUNCTION app.enqueue_scheduled_report(p_tenant uuid, p_schedule uuid, p_user uuid, p_from date, p_to date) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  tp       public.report_templates%ROWTYPE;
  v_perms  text[];
  v_tables text[];
  v_groups uuid[];
  v_picked uuid[];
  v_units  uuid[];
  v_names  text[];
BEGIN
  SELECT t.* INTO STRICT tp FROM public.report_templates t JOIN public.report_schedules s
      ON s.tenant_id = t.tenant_id AND s.template_id = t.id
   WHERE s.tenant_id = p_tenant AND s.id = p_schedule;
  SELECT array_agg(rp.permission::text) INTO v_perms
    FROM public.users u JOIN public.role_permissions rp ON rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id
   WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.status = 'active';
  -- Байршил харах эрхгүй бол эдгээр хүснэгт орохгүй (api/src/reports/tables.ts POSITION_TABLES).
  SELECT array_agg(k ORDER BY n) INTO v_tables FROM unnest(tp.tables) WITH ORDINALITY x (k, n)
   WHERE 'positions.view' = ANY (v_perms) OR k NOT IN ('geofence_visits', 'events', 'last_data');
  IF ('reports.view' = ANY (v_perms)) IS NOT TRUE OR v_tables IS NULL THEN
    RETURN 'no_access';
  END IF;

  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_groups FROM jsonb_array_elements_text(tp.scope -> 'group_ids') v;
  SELECT coalesce(array_agg(v::uuid), '{}') INTO v_picked FROM jsonb_array_elements_text(tp.scope -> 'unit_ids') v;
  -- app.visible_unit_ids-тай ижил эрх; тэр нь tenant-ийг session-ы тохиргооноос авдаг, энд солих эрхгүй (ADR-0008).
  WITH RECURSIVE g AS (
    SELECT x.id FROM public.unit_groups x WHERE x.tenant_id = p_tenant AND x.id = ANY (v_groups)
    UNION
    SELECT c.id FROM public.unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = p_tenant
  ), mine AS (
    SELECT ug.group_id AS id FROM public.user_unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.user_id = p_user
    UNION
    SELECT c.id FROM public.unit_groups c JOIN mine ON c.parent_id = mine.id WHERE c.tenant_id = p_tenant
  ), un AS (
    SELECT u.id, u.name FROM public.units u
     WHERE u.tenant_id = p_tenant AND u.status <> 'deleted'
       AND ((SELECT x.unit_access FROM public.users x WHERE x.tenant_id = p_tenant AND x.id = p_user) = 'all'
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN mine ON mine.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
       AND ((tp.scope ->> 'all')::boolean OR u.id = ANY (v_picked)
            OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN g ON g.id = m.group_id
                        WHERE m.tenant_id = p_tenant AND m.unit_id = u.id))
     ORDER BY u.name, u.id LIMIT 501
  ) SELECT array_agg(un.id ORDER BY un.name, un.id), array_agg(un.name ORDER BY un.name, un.id) FILTER (WHERE un.id = ANY (v_picked))
      INTO v_units, v_names FROM un;
  IF v_units IS NULL THEN
    RETURN 'no_units';
  ELSIF cardinality(v_units) > 500 THEN
    RETURN 'too_many_units';
  END IF;
  -- Нэр: API-ийн гараар захиалсантай ижил («A, B, C +2»).
  SELECT array_agg(x.name) || v_names INTO v_names
    FROM (SELECT ug.name FROM public.unit_groups ug WHERE ug.tenant_id = p_tenant AND ug.id = ANY (v_groups) ORDER BY ug.name) x;

  INSERT INTO public.report_runs (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, options,
                                  schedule_id, schedule_name)
  SELECT p_tenant, p_user, v_tables, v_units,
         CASE WHEN (tp.scope ->> 'all')::boolean THEN 'Бүх машин'
              ELSE coalesce(nullif(left(array_to_string(v_names[1:3], ', '), 180), ''), 'Машин')
                   || CASE WHEN cardinality(v_names) > 3 THEN format(' +%s', cardinality(v_names) - 3) ELSE '' END END,
         p_from, p_to, t.timezone,
         CASE WHEN 'speeding' = ANY (v_tables) THEN jsonb_build_object('speed_limit_kmh', tp.options -> 'speed_limit_kmh') ELSE '{}' END
         || CASE WHEN 'geofence_visits' = ANY (v_tables) THEN jsonb_build_object('geofence_ids', tp.options -> 'geofence_ids') ELSE '{}' END,
         p_schedule, tp.name
    FROM public.tenants t WHERE t.id = p_tenant;
  RETURN NULL;
END $$;
DROP FUNCTION app.report_routes(uuid, uuid, integer, uuid);
DROP POLICY reports_writer_read ON routes;
DROP POLICY reports_writer_read ON route_stops;
DROP POLICY reports_writer_read ON route_stop_orders;
DROP POLICY reports_writer_read ON orders;
DROP POLICY reports_writer_read ON order_events;
REVOKE SELECT ON routes, route_stops, route_stop_orders FROM gps_reports_writer;
REVOKE SELECT (tenant_id, id, status, route_id, pickup_from, pickup_to, dropoff_from, dropoff_to) ON orders FROM gps_reports_writer;
REVOKE SELECT (id, tenant_id, order_id, to_status) ON order_events FROM gps_reports_writer;
DROP TABLE delivery_proof_files;
DROP TABLE delivery_proofs;
DROP FUNCTION app.tg_delivery_proof();
DROP TABLE order_files;
