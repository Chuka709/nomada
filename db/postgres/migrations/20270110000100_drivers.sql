-- Жолоочийн бүртгэл ба машинд оноолт (M04 [P1]). Чат, жолоочийн апп үүн дээр тулгуурлана.
--
-- 1. Эрх: `drivers.view` (хувь хүний мэдээлэл тул машин харахаас тусдаа), `drivers.manage` (бүртгэх, оноох).
-- 2. driver_assignments — нэг жолооч нэг үед нэг машинд, нэг машин нэг үед нэг жолоочтой: EXCLUDE мөрдүүлнэ.
--    Давхцвал сүүлд хийсэн оноолт хүчинтэй (app.assign_driver), өмнөх нь driver_assignment_log-д үлдэнэ.
-- 3. Харагдах жолооч — app.visible_driver_ids: бүх машин хардаг хүнд бүгд, бүлгээр хязгаарлагдсанд өөрийн бүлгийн
--    ба харагдах машинд одоо оноогдсон жолооч.
-- 4. Ажлаас гарсан жолооч `archived` болно (түүх үлдэнэ). Мөр устгахад оноолт, бүртгэл хамт арилна: хувь хүний
--    мэдээллээ устгуулах хүсэлтэд.

-- migrate:up
ALTER DOMAIN app.permission DROP CONSTRAINT permission_known;
ALTER DOMAIN app.permission ADD CONSTRAINT permission_known CHECK (VALUE IN (
  'positions.view', 'history.view', 'reports.view', 'geofences.edit', 'units.configure', 'commands.send',
  'orders.manage', 'orders.perform',
  'drivers.view',     -- жолоочийн нэр, утас, үнэмлэх
  'drivers.manage',   -- жолооч бүртгэх, машинд оноох
  'users.manage', 'billing.manage'
));
INSERT INTO role_permissions (tenant_id, role_id, permission)
SELECT r.tenant_id, r.id, p FROM roles r, unnest(ARRAY['drivers.view', 'drivers.manage']) AS p
 WHERE r.builtin IN ('owner', 'fleet_manager', 'dispatcher')
ON CONFLICT DO NOTHING;

CREATE TABLE driver_field_defs (
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label      text NOT NULL CHECK (length(label) BETWEEN 1 AND 100),
  type       text NOT NULL CHECK (type IN ('text', 'number', 'boolean', 'date', 'select')),
  options    text[] CHECK (cardinality(options) BETWEEN 1 AND 50 AND array_position(options, NULL) IS NULL),
  position   smallint NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 999),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key),
  CHECK ((type = 'select') = (options IS NOT NULL))
);
CREATE TRIGGER driver_field_defs_touch BEFORE UPDATE ON driver_field_defs
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE drivers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  external_id        text CHECK (length(external_id) BETWEEN 1 AND 128),
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  phone              text CHECK (length(phone) BETWEEN 1 AND 64),
  licence_number     text CHECK (length(licence_number) BETWEEN 1 AND 64),
  -- Ангилал: B, C, D, E … (дэд ангилал C1, BE).
  licence_classes    text[] NOT NULL DEFAULT '{}'
                     CHECK (cardinality(licence_classes) <= 16 AND array_position(licence_classes, NULL) IS NULL
                            AND array_to_string(licence_classes, ',') ~ '^([A-Z][A-Z0-9]{0,2}(,[A-Z][A-Z0-9]{0,2})*)?$'),
  licence_expires_on date,
  group_id           uuid,
  note               text CHECK (length(note) BETWEEN 1 AND 2000),
  custom_fields      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom_fields) = 'object'),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  -- Файл объект санд: t/<tenant_id>/drivers/<id>/<photo_id>.
  photo_id           uuid,
  photo_type         text CHECK (photo_type IN ('image/jpeg', 'image/png', 'image/webp')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES unit_groups (tenant_id, id) ON DELETE SET NULL (group_id),
  CHECK ((photo_id IS NULL) = (photo_type IS NULL))
);
CREATE UNIQUE INDEX drivers_external_id_key ON drivers (tenant_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX drivers_name_idx ON drivers (tenant_id, name, id);
CREATE INDEX drivers_group_idx ON drivers (tenant_id, group_id) WHERE group_id IS NOT NULL;
CREATE TRIGGER drivers_touch BEFORE UPDATE ON drivers FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE driver_assignments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  driver_id  uuid NOT NULL,
  unit_id    uuid NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at   timestamptz,
  source     text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'app')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, driver_id) REFERENCES drivers (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by),
  CHECK (ended_at > started_at),
  CONSTRAINT driver_assignments_one_unit
    EXCLUDE USING gist (tenant_id WITH =, driver_id WITH =, tstzrange(started_at, ended_at) WITH &&),
  CONSTRAINT driver_assignments_one_driver
    EXCLUDE USING gist (tenant_id WITH =, unit_id WITH =, tstzrange(started_at, ended_at) WITH &&)
);
CREATE INDEX driver_assignments_driver_idx ON driver_assignments (tenant_id, driver_id, started_at DESC);
CREATE INDEX driver_assignments_unit_idx ON driver_assignments (tenant_id, unit_id, started_at DESC);
CREATE INDEX driver_assignments_created_by_idx ON driver_assignments (tenant_id, created_by);

-- Оноолтын аудит: зөвхөн нэмнэ. `replaced` — дараагийн оноолт дарсан (богиноссон эсвэл бүтэн орлогдсон).
CREATE TABLE driver_assignment_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  action        text NOT NULL CHECK (action IN ('assigned', 'ended', 'replaced')),
  assignment_id uuid NOT NULL,
  driver_id     uuid NOT NULL,
  unit_id       uuid NOT NULL,
  started_at    timestamptz NOT NULL,
  -- Өөрчлөлтийн өмнөх ба дараах төгсгөл; `replaced`-д дараах нь эхлэлтэй тэнцвэл бүтэн орлогдсон.
  old_ended_at  timestamptz,
  new_ended_at  timestamptz,
  replaced_by   uuid,
  actor_id      uuid,
  FOREIGN KEY (tenant_id, driver_id) REFERENCES drivers (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, actor_id) REFERENCES users (tenant_id, id) ON DELETE SET NULL (actor_id)
);
CREATE INDEX driver_assignment_log_driver_idx ON driver_assignment_log (tenant_id, driver_id, at);
CREATE INDEX driver_assignment_log_unit_idx ON driver_assignment_log (tenant_id, unit_id, at);
CREATE INDEX driver_assignment_log_actor_idx ON driver_assignment_log (tenant_id, actor_id);

ALTER TABLE driver_field_defs ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_field_defs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON driver_field_defs TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE drivers ENABLE ROW LEVEL SECURITY;
ALTER TABLE drivers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON drivers TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE driver_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON driver_assignments TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE driver_assignment_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_assignment_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON driver_assignment_log TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

GRANT SELECT, INSERT, DELETE, UPDATE (label, options, position) ON driver_field_defs TO gps_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON drivers TO gps_app;
GRANT SELECT, INSERT, DELETE, UPDATE (ended_at) ON driver_assignments TO gps_app;
GRANT SELECT, INSERT ON driver_assignment_log TO gps_app;

-- SECURITY INVOKER: дуудагчийн RLS үйлчилнэ (app.visible_unit_ids-тэй ижил).
CREATE FUNCTION app.visible_driver_ids(p_user_id uuid) RETURNS TABLE (driver_id uuid)
  LANGUAGE sql STABLE
  AS $$
  WITH RECURSIVE u AS (
    SELECT id, tenant_id, unit_access FROM public.users
     WHERE id = p_user_id AND tenant_id = (SELECT app.current_tenant_id()) AND status = 'active'
  ), g AS (
    SELECT ug.group_id AS id
      FROM public.user_unit_groups ug JOIN u ON ug.tenant_id = u.tenant_id AND ug.user_id = u.id
     WHERE u.unit_access = 'groups'
    UNION
    SELECT c.id
      FROM public.unit_groups c JOIN g ON c.parent_id = g.id
     WHERE c.tenant_id = (SELECT app.current_tenant_id())
  )
  SELECT d.id FROM public.drivers d JOIN u ON d.tenant_id = u.tenant_id WHERE u.unit_access = 'all'
  UNION
  SELECT d.id FROM public.drivers d JOIN g ON d.group_id = g.id WHERE d.tenant_id = (SELECT app.current_tenant_id())
  UNION
  SELECT a.driver_id FROM public.driver_assignments a JOIN app.visible_unit_ids(p_user_id) v ON v.unit_id = a.unit_id
   WHERE a.tenant_id = (SELECT app.current_tenant_id()) AND a.ended_at IS NULL
$$;

-- Оноох: [p_started, ∞). Давхцсан оноолтыг (энэ жолоочийн ба энэ машины) p_started-аар дуусгана, түүнээс хойш эхэлснийг
-- орлуулна. Өөрчлөлт бүр log-д. Аль хэдийн яг ингэж оноосон бол шинээр үүсгэхгүй. Харагдах эрхийг дуудагч шалгана.
CREATE FUNCTION app.assign_driver(p_driver uuid, p_unit uuid, p_started timestamptz, p_actor uuid, p_source text)
  RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_tenant  uuid := app.current_tenant_id();
  v_id      uuid := gen_random_uuid();
  v_started timestamptz;
  r         record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('driver_assignments:' || v_tenant, 0));
  -- Түгжээний дараах цаг: зэрэг ирсэн хоёр оноолтын дараалал цагтайгаа нийцнэ.
  v_started := COALESCE(p_started, clock_timestamp());
  IF v_started > clock_timestamp() THEN
    RAISE EXCEPTION 'driver_assignment: ирээдүйн цаг' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.drivers WHERE tenant_id = v_tenant AND id = p_driver AND status = 'active' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'driver_assignment: идэвхтэй жолооч алга' USING ERRCODE = 'P0002';
  END IF;

  SELECT a.id INTO r FROM public.driver_assignments a
   WHERE a.tenant_id = v_tenant AND a.driver_id = p_driver AND a.unit_id = p_unit AND a.ended_at IS NULL
     AND a.started_at <= v_started;
  IF FOUND THEN
    RETURN r.id;
  END IF;

  FOR r IN
    SELECT * FROM public.driver_assignments a
     WHERE a.tenant_id = v_tenant AND (a.driver_id = p_driver OR a.unit_id = p_unit)
       AND (a.ended_at IS NULL OR a.ended_at > v_started)
     ORDER BY a.started_at
  LOOP
    IF r.started_at < v_started THEN
      UPDATE public.driver_assignments SET ended_at = v_started WHERE tenant_id = v_tenant AND id = r.id;
    ELSE
      DELETE FROM public.driver_assignments WHERE tenant_id = v_tenant AND id = r.id;
    END IF;
    INSERT INTO public.driver_assignment_log
      (tenant_id, action, assignment_id, driver_id, unit_id, started_at, old_ended_at, new_ended_at, replaced_by, actor_id)
    VALUES (v_tenant, 'replaced', r.id, r.driver_id, r.unit_id, r.started_at, r.ended_at,
            GREATEST(r.started_at, v_started), v_id, p_actor);
  END LOOP;

  INSERT INTO public.driver_assignments (id, tenant_id, driver_id, unit_id, started_at, source, created_by)
  VALUES (v_id, v_tenant, p_driver, p_unit, v_started, p_source, p_actor);
  INSERT INTO public.driver_assignment_log
    (tenant_id, action, assignment_id, driver_id, unit_id, started_at, actor_id)
  VALUES (v_tenant, 'assigned', v_id, p_driver, p_unit, v_started, p_actor);
  RETURN v_id;
END $$;

-- Одоогийн оноолтыг дуусгана. Дууссан эсвэл байхгүй бол false.
CREATE FUNCTION app.end_driver_assignment(p_id uuid, p_actor uuid) RETURNS boolean
  LANGUAGE plpgsql AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  r        record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('driver_assignments:' || v_tenant, 0));
  UPDATE public.driver_assignments SET ended_at = clock_timestamp()
   WHERE tenant_id = v_tenant AND id = p_id AND ended_at IS NULL
  RETURNING * INTO r;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO public.driver_assignment_log
    (tenant_id, action, assignment_id, driver_id, unit_id, started_at, new_ended_at, actor_id)
  VALUES (v_tenant, 'ended', r.id, r.driver_id, r.unit_id, r.started_at, r.ended_at, p_actor);
  RETURN true;
END $$;

REVOKE EXECUTE ON FUNCTION app.visible_driver_ids(uuid), app.assign_driver(uuid, uuid, timestamptz, uuid, text),
  app.end_driver_assignment(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.visible_driver_ids(uuid), app.assign_driver(uuid, uuid, timestamptz, uuid, text),
  app.end_driver_assignment(uuid, uuid) TO gps_app;

-- migrate:down
DROP FUNCTION app.end_driver_assignment(uuid, uuid);
DROP FUNCTION app.assign_driver(uuid, uuid, timestamptz, uuid, text);
DROP FUNCTION app.visible_driver_ids(uuid);
DROP TABLE driver_assignment_log;
DROP TABLE driver_assignments;
DROP TABLE drivers;
DROP TABLE driver_field_defs;
DELETE FROM role_permissions WHERE permission IN ('drivers.view', 'drivers.manage');
ALTER DOMAIN app.permission DROP CONSTRAINT permission_known;
ALTER DOMAIN app.permission ADD CONSTRAINT permission_known CHECK (VALUE IN (
  'positions.view', 'history.view', 'reports.view', 'geofences.edit', 'units.configure', 'commands.send',
  'orders.manage', 'orders.perform', 'users.manage', 'billing.manage'
));
