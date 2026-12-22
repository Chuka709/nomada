-- Анхааруулга (M02, ADR-0019 2-р PR): дүрэм, геозон → outbox → stream; stream → alerts, хүлээн авалтын түүх.
--
-- 1. alert.rules, geofences (compacted) — stream alerts бүтэн хуулбарыг санах ойд барина. Дүрмийн мессежийг
--    хувилбарын мөр нэмэгдэхэд бичнэ: API дүрэм, холбоосыг өөрчилсний эцэст хувилбараа бичдэг тул завсрын төлөв
--    гарахгүй. Deferred trigger болохгүй: withTenant() COMMIT-ийн өмнө role-оо буцаадаг, эрх хүрэхгүй.
-- 2. unit.groups-д `ignition_disabled`: асаалтын утасгүй машинд асаалтын дүрэм ажиллахгүй (ADR-0019 §5).
-- 3. alerts, alert_actions — эхэлсэн цагаар сар бүр хуваасан, 13 сар. `id`-г stream дүрэм, машин, эхэлсэн цагаас гаргадаг
--    тул дахин илгээхэд давхардахгүй.
--
-- Role-ууд (NOLOGIN, 20261219000100-ийн загвар):
--   gps_alert_sink   — sink-ийн login үүний гишүүн. Зөвхөн доорх функцуудыг дуудна.
--   gps_alert_writer — функцийн эзэн (SECURITY DEFINER); хэн ч энэ role-оор нэвтрэхгүй.

-- migrate:up
ALTER TABLE outbox DROP CONSTRAINT outbox_topic_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_topic_check
  CHECK (topic IN ('device.registry', 'integration.events', 'unit.groups', 'device.commands', 'alert.rules',
                   'geofences'));

-- Урт string (16 KB-аас их: 1000 цэгтэй геозон). app.pb_string нь богино талбарт.
CREATE FUNCTION app.pb_text(p_field integer, p_value text) RETURNS bytea
  LANGUAGE sql IMMUTABLE STRICT
  AS $$
  SELECT set_byte('\x00'::bytea, 0, p_field * 8 + 2)
         -- pb_varint-ийн эхний байт нь tag: зөвхөн уртыг авна.
      || substring(app.pb_varint(1, octet_length(convert_to(p_value, 'UTF8'))) FROM 2)
      || convert_to(p_value, 'UTF8')
$$;

-- nomada.alert.v1.AlertRule. Идэвхгүй, архивласан эсвэл байхгүй дүрэм → tombstone.
CREATE FUNCTION app.emit_alert_rules(p_tenant uuid, p_rules uuid[]) RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  -- Зэрэгцээ өөрчлөлт: хоёр дахь нь эхнийхийг хүлээж, шинэ snapshot-оор бичнэ (app.emit_unit_groups-ийн адил).
  SELECT 1 FROM public.alert_rules WHERE tenant_id = p_tenant AND id = ANY (p_rules) ORDER BY id FOR NO KEY UPDATE;
  WITH ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'alert.rules', x.id::text,
           CASE WHEN r.id IS NULL THEN NULL ELSE
                app.pb_string(1, p_tenant::text)
             || app.pb_string(2, r.id::text)
             || app.pb_varint(3, r.version)
             || app.pb_string(4, r.name)
             || app.pb_string(5, r.severity)
             || app.pb_string(6, t.timezone)
             || app.pb_text(7, jsonb_build_object('match', r.match, 'conditions', r.conditions, 'schedule', r.schedule,
                                                  'min_duration_s', r.min_duration_s, 'cooldown_s', r.cooldown_s)::text)
             || app.pb_varint(8, r.all_units::integer)
             || coalesce((SELECT string_agg(app.pb_string(9, u.unit_id::text), ''::bytea ORDER BY u.unit_id)
                            FROM public.alert_rule_units u WHERE u.tenant_id = p_tenant AND u.rule_id = r.id), '')
             || coalesce((SELECT string_agg(app.pb_string(10, g.group_id::text), ''::bytea ORDER BY g.group_id)
                            FROM public.alert_rule_unit_groups g WHERE g.tenant_id = p_tenant AND g.rule_id = r.id), '')
             || coalesce((SELECT string_agg(app.pb_string(11, z.id::text), ''::bytea ORDER BY z.id)
                            FROM (SELECT f.geofence_id AS id FROM public.alert_rule_geofences f
                                   WHERE f.tenant_id = p_tenant AND f.rule_id = r.id
                                  UNION
                                  SELECT m.geofence_id FROM public.alert_rule_geofence_groups fg
                                    JOIN public.geofence_group_members m
                                      ON m.tenant_id = fg.tenant_id AND m.group_id = fg.group_id
                                   WHERE fg.tenant_id = p_tenant AND fg.rule_id = r.id) z), '')
             || app.pb_varint(12, coalesce((SELECT max(v.version) FROM public.alert_rule_versions v
                                             WHERE v.tenant_id = p_tenant AND v.rule_id = r.id
                                               AND v.rule ->> 'enabled' = 'false'), 0))
           END
      FROM (SELECT DISTINCT unnest(p_rules) AS id) x
      LEFT JOIN public.alert_rules r
        ON r.tenant_id = p_tenant AND r.id = x.id AND r.enabled AND r.archived_at IS NULL
      LEFT JOIN public.tenants t ON t.id = p_tenant
     ORDER BY x.id
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;

-- nomada.alert.v1.Geofence. Устгасан геозон → tombstone.
CREATE FUNCTION app.emit_geofences(p_tenant uuid, p_ids uuid[]) RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  WITH ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'geofences', x.id::text,
           CASE WHEN g.id IS NULL THEN NULL ELSE
                app.pb_string(1, p_tenant::text)
             || app.pb_string(2, g.id::text)
             || app.pb_text(3, json_build_object('kind', g.kind, 'geometry', public.ST_AsGeoJSON(g.geometry, 7)::json,
                                                 'radius_m', g.radius_m, 'width_m', g.width_m)::text)
           END
      FROM (SELECT DISTINCT unnest(p_ids) AS id) x
      LEFT JOIN public.geofences g ON g.tenant_id = p_tenant AND g.id = x.id
     ORDER BY x.id
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;

-- Одоогийн tenant-ийн бүх дүрэм, геозоныг дахин бичнэ (анхны ачаалал, topic сэргээх). withTenant()-ийн дор.
CREATE FUNCTION app.resync_alert_rules() RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  SELECT app.emit_geofences((SELECT app.current_tenant_id()),
                            (SELECT coalesce(array_agg(id), '{}') FROM public.geofences
                              WHERE tenant_id = (SELECT app.current_tenant_id())))
       + app.emit_alert_rules((SELECT app.current_tenant_id()),
                              (SELECT coalesce(array_agg(id), '{}') FROM public.alert_rules
                                WHERE tenant_id = (SELECT app.current_tenant_id())))
$$;

CREATE FUNCTION app.tg_alert_rule_versions_outbox() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_alert_rules(NEW.tenant_id, ARRAY[NEW.rule_id]);
  RETURN NULL;
END $$;
CREATE TRIGGER alert_rule_versions_outbox AFTER INSERT ON alert_rule_versions
  FOR EACH ROW EXECUTE FUNCTION app.tg_alert_rule_versions_outbox();

-- Геозоны бүлгийн бүрэлдэхүүн өөрчлөгдвөл тухайн бүлгийг ашигладаг дүрмүүд.
CREATE FUNCTION app.tg_geofence_group_members_rules() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_alert_rules(r.tenant_id, array_agg(r.rule_id))
     FROM (SELECT DISTINCT fg.tenant_id, fg.rule_id
             FROM changed c JOIN public.alert_rule_geofence_groups fg
               ON fg.tenant_id = c.tenant_id AND fg.group_id = c.group_id) r
    GROUP BY r.tenant_id;
  RETURN NULL;
END $$;
CREATE TRIGGER geofence_group_members_rules_ins AFTER INSERT ON geofence_group_members
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_geofence_group_members_rules();
CREATE TRIGGER geofence_group_members_rules_del AFTER DELETE ON geofence_group_members
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_geofence_group_members_rules();

CREATE FUNCTION app.tg_geofences_outbox() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_geofences(c.tenant_id, array_agg(c.id)) FROM changed c GROUP BY c.tenant_id;
  RETURN NULL;
END $$;
CREATE TRIGGER geofences_outbox_ins AFTER INSERT ON geofences
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_geofences_outbox();
CREATE TRIGGER geofences_outbox_upd AFTER UPDATE ON geofences
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_geofences_outbox();
CREATE TRIGGER geofences_outbox_del AFTER DELETE ON geofences
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_geofences_outbox();

-- nomada.unit.v1.UnitGroups + ignition_disabled (4). Бүлэггүй ч мэдрэгчгүй машин мөртэй болно; stream-ийн бүлгийн суваг
-- бүлэггүй мөрийг tombstone-той адил үздэг.
CREATE OR REPLACE FUNCTION app.emit_unit_groups(p_tenant uuid, p_units uuid[]) RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  SELECT 1 FROM public.units
   WHERE tenant_id = p_tenant AND id = ANY (p_units)
   ORDER BY id
     FOR NO KEY UPDATE;
  WITH x AS (
    SELECT u.id, un.id IS NOT NULL AND un.ignition_sensor = 'none' AS no_ignition,
           CASE WHEN un.id IS NOT NULL THEN app.unit_group_closure(p_tenant, u.id) ELSE '{}' END AS groups
      FROM (SELECT DISTINCT unnest(p_units) AS id) u
      LEFT JOIN public.units un ON un.tenant_id = p_tenant AND un.id = u.id AND un.status <> 'deleted'
  ), ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'unit.groups', x.id::text,
           CASE WHEN cardinality(x.groups) = 0 AND NOT x.no_ignition THEN NULL
                ELSE app.unit_groups_payload(p_tenant, x.id, x.groups)
                     || CASE WHEN x.no_ignition THEN app.pb_varint(4, 1) ELSE ''::bytea END END
      FROM x ORDER BY x.id
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;
-- Нэр хэвээр: units_outbox_deleted trigger ашигладаг.
CREATE OR REPLACE FUNCTION app.tg_units_deleted_changed() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_unit_groups(n.tenant_id, array_agg(n.id))
     FROM new_rows n JOIN old_rows o ON o.id = n.id
    WHERE (n.status = 'deleted') IS DISTINCT FROM (o.status = 'deleted')
       OR n.ignition_sensor IS DISTINCT FROM o.ignition_sensor
    GROUP BY n.tenant_id;
  RETURN NULL;
END $$;
-- Мэдрэгчгүйгээр шинээр бүртгэсэн, бүлэггүй машин (бүлэгт нэмэхэд unit_group_members-ийн trigger дахин бичнэ).
CREATE FUNCTION app.tg_units_no_ignition_added() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_unit_groups(n.tenant_id, array_agg(n.id))
     FROM new_rows n WHERE n.ignition_sensor = 'none' GROUP BY n.tenant_id;
  RETURN NULL;
END $$;
CREATE TRIGGER units_outbox_no_ignition AFTER INSERT ON units
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.tg_units_no_ignition_added();

CREATE TABLE alerts (
  tenant_id       uuid NOT NULL REFERENCES tenants (id),
  id              uuid NOT NULL,
  -- Нөхцөл биелж эхэлсэн цаг (төхөөрөмжийн цагаар). Хуваалтын түлхүүр.
  started_at      timestamptz NOT NULL,
  -- Мэдэгдэх цаг: хамгийн бага хугацаа, завсарлагын дараа.
  fired_at        timestamptz NOT NULL CHECK (fired_at >= started_at),
  ended_at        timestamptz,
  rule_id         uuid NOT NULL,
  rule_version    integer NOT NULL,
  -- Мэдэгдэх мөч дэх нэр, түвшин: дүрмийг дараа нь өөрчилсөн ч түүх хэвээр.
  rule_name       text NOT NULL CHECK (length(rule_name) BETWEEN 1 AND 200),
  severity        text NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  unit_id         uuid NOT NULL,
  latitude        double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude       double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  max_speed_kmh   real CHECK (max_speed_kmh >= 0),
  -- Хоцорч ирсэн (хар хайрцгийн) мэдээллээс: төвд орно, цонх, push явахгүй.
  late            boolean NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid,
  assignee_id     uuid,
  PRIMARY KEY (tenant_id, id, started_at),
  FOREIGN KEY (tenant_id, rule_id, rule_version) REFERENCES alert_rule_versions (tenant_id, rule_id, version),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id),
  FOREIGN KEY (tenant_id, acknowledged_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES users (tenant_id, id),
  CHECK ((acknowledged_at IS NULL) = (acknowledged_by IS NULL))
) PARTITION BY RANGE (started_at);
CREATE INDEX alerts_list_idx ON alerts (tenant_id, fired_at DESC, id DESC);
CREATE INDEX alerts_unit_idx ON alerts (tenant_id, unit_id, fired_at DESC);
CREATE INDEX alerts_new_idx ON alerts (tenant_id, fired_at DESC) WHERE acknowledged_at IS NULL;
CREATE INDEX alerts_open_idx ON alerts (tenant_id, rule_id) WHERE ended_at IS NULL;

-- Хэн, хэзээ хүлээн авсан, хэнд хариуцуулсан, юу бичсэн. Зөвхөн нэмнэ. alerts руу FK байхгүй: хуучин сарыг хоёр
-- хүснэгтээс зэрэг DROP хийнэ (FK нь DROP-ыг хориглоно); API анхааруулгын мөрийг түгжиж нэмдэг.
CREATE TABLE alert_actions (
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  alert_id         uuid NOT NULL,
  alert_started_at timestamptz NOT NULL,
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  type             text NOT NULL CHECK (type IN ('acknowledged', 'assigned', 'unassigned', 'commented')),
  user_id          uuid NOT NULL,
  assignee_id      uuid,
  comment          text CHECK (length(comment) BETWEEN 1 AND 1000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, alert_id, id, alert_started_at),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES users (tenant_id, id),
  CHECK ((type = 'assigned') = (assignee_id IS NOT NULL)),
  CHECK ((type = 'commented') = (comment IS NOT NULL))
) PARTITION BY RANGE (alert_started_at);

ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE alerts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alerts TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE alert_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_actions TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
-- Мөр нэмэх нь зөвхөн stream-ийн ажил. ended_at: дүрмийг унтраахад доорх trigger хаана.
GRANT SELECT, UPDATE (ended_at, acknowledged_at, acknowledged_by, assignee_id) ON alerts TO gps_app;
GRANT SELECT, INSERT ON alert_actions TO gps_app;

-- Өмнөх 13 сар ба дараагийн 2 сарын хуваалтыг үүсгэж, хуучныг устгана. Буцаах утга: өөрчилсөн хуваалтын тоо.
-- Sink эхлэхдээ ба өдөр бүр дуудна. Эзэн нь хүснэгтийн эзэн (migration-ий role).
CREATE FUNCTION app.maintain_alert_partitions() RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET timezone = 'UTC'
  AS $$
DECLARE
  base  text;
  m     timestamptz;
  part  text;
  old   record;
  n     integer := 0;
  first timestamptz := date_trunc('month', now()) - interval '13 months';
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('app.maintain_alert_partitions', 0));
  FOREACH base IN ARRAY ARRAY['alerts', 'alert_actions'] LOOP
    FOR m IN SELECT generate_series(first, date_trunc('month', now()) + interval '2 months', interval '1 month') LOOP
      part := base || '_' || to_char(m, 'YYYYMM');
      IF to_regclass('public.' || part) IS NULL THEN
        EXECUTE format('CREATE TABLE public.%I PARTITION OF public.%I FOR VALUES FROM (%L) TO (%L)',
                       part, base, m, m + interval '1 month');
        -- Хуваалт руу шууд хандах эрх хэнд ч байхгүй; бүтцийн шалгалт (db-check) эцгийнхтэй ижил хамгаалалт шаардана.
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', part);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', part);
        EXECUTE format('CREATE POLICY tenant_isolation ON public.%I TO gps_app '
                       'USING (tenant_id = (SELECT app.current_tenant_id())) '
                       'WITH CHECK (tenant_id = (SELECT app.current_tenant_id()))', part);
        n := n + 1;
      END IF;
    END LOOP;
    FOR old IN
      SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = to_regclass('public.' || base)
         AND c.relname ~ ('^' || base || '_\d{6}$')
         AND right(c.relname, 6) < to_char(first, 'YYYYMM')
    LOOP
      EXECUTE format('DROP TABLE public.%I', old.relname);
      n := n + 1;
    END LOOP;
  END LOOP;
  RETURN n;
END $$;
SELECT app.maintain_alert_partitions();

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_alert_sink') THEN
    CREATE ROLE gps_alert_sink NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_alert_writer') THEN
    CREATE ROLE gps_alert_writer NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT pg_has_role(current_user, 'gps_alert_writer', 'SET') THEN
    EXECUTE format('GRANT gps_alert_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  END IF;
END
$$;
GRANT USAGE ON SCHEMA app TO gps_alert_sink, gps_alert_writer;

CREATE POLICY alert_writer_all ON alerts TO gps_alert_writer USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE (ended_at, max_speed_kmh) ON alerts TO gps_alert_writer;
-- Хүлээн авагчийг тооцоход: зөвхөн уншина, зөвхөн хэрэгтэй багана (имэйл, нэр биш).
CREATE POLICY alert_writer_read ON units FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON unit_groups FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON unit_group_members FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON users FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON user_unit_groups FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON role_permissions FOR SELECT TO gps_alert_writer USING (true);
GRANT SELECT (tenant_id, id, name, status) ON units TO gps_alert_writer;
GRANT SELECT (tenant_id, id, parent_id) ON unit_groups TO gps_alert_writer;
GRANT SELECT (tenant_id, unit_id, group_id) ON unit_group_members TO gps_alert_writer;
GRANT SELECT (tenant_id, id, role_id, unit_access, status) ON users TO gps_alert_writer;
GRANT SELECT (tenant_id, user_id, group_id) ON user_unit_groups TO gps_alert_writer;
GRANT SELECT ON role_permissions TO gps_alert_writer;

-- Буцаах утга: 'created', 'ended' (дууссан цаг, дээд хурд нэмэгдсэн), 'stale' (давтагдсан).
CREATE FUNCTION app.apply_alert_event(
  p_tenant uuid, p_id uuid, p_rule uuid, p_version integer, p_rule_name text, p_severity text, p_unit uuid,
  p_started timestamptz, p_fired timestamptz, p_ended timestamptz, p_lat double precision, p_lon double precision,
  p_max_speed real, p_late boolean) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  INSERT INTO public.alerts (tenant_id, id, rule_id, rule_version, rule_name, severity, unit_id, started_at, fired_at,
                             ended_at, latitude, longitude, max_speed_kmh, late)
  VALUES (p_tenant, p_id, p_rule, p_version, p_rule_name, p_severity, p_unit, p_started, p_fired,
          p_ended, p_lat, p_lon, p_max_speed, p_late)
  ON CONFLICT (tenant_id, id, started_at) DO NOTHING;
  IF FOUND THEN
    RETURN 'created';
  END IF;
  IF p_ended IS NULL THEN
    RETURN 'stale';
  END IF;
  -- Дүрмийг унтраахад сан өөрөө хаасан байж болно: stream-ийн (бодит) цаг түүнээс өмнө бол түүнийг авна.
  UPDATE public.alerts
     SET ended_at = least(ended_at, p_ended), max_speed_kmh = greatest(max_speed_kmh, p_max_speed)
   WHERE tenant_id = p_tenant AND id = p_id AND started_at = p_started
     AND (ended_at IS NULL OR ended_at > p_ended OR max_speed_kmh < p_max_speed);
  RETURN CASE WHEN FOUND THEN 'ended' ELSE 'stale' END;
END $$;

-- Цонхоор мэдэгдэх хүмүүс: идэвхтэй, `positions.view` эрхтэй, тухайн машиныг харах (app.visible_unit_ids-тэй ижил дүрэм).
CREATE FUNCTION app.alert_recipients(p_tenant uuid, p_unit uuid) RETURNS TABLE (unit_name text, user_ids uuid[])
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  WITH RECURSIVE g AS (
    SELECT m.group_id AS id FROM public.unit_group_members m WHERE m.tenant_id = p_tenant AND m.unit_id = p_unit
    UNION
    SELECT ug.parent_id FROM public.unit_groups ug JOIN g ON ug.id = g.id
     WHERE ug.tenant_id = p_tenant AND ug.parent_id IS NOT NULL
  )
  SELECT un.name,
         ARRAY(SELECT u.id FROM public.users u
                WHERE u.tenant_id = p_tenant AND u.status = 'active'
                  AND EXISTS (SELECT 1 FROM public.role_permissions rp
                               WHERE rp.tenant_id = p_tenant AND rp.role_id = u.role_id
                                 AND rp.permission = 'positions.view')
                  AND (u.unit_access = 'all'
                       OR EXISTS (SELECT 1 FROM public.user_unit_groups x JOIN g ON g.id = x.group_id
                                   WHERE x.tenant_id = p_tenant AND x.user_id = u.id))
                ORDER BY u.id)
    FROM public.units un
   WHERE un.tenant_id = p_tenant AND un.id = p_unit AND un.status <> 'deleted'
$$;

-- Функцийн шинэ эзэн schema-д CREATE эрхтэй байхыг PostgreSQL шаарддаг: түр олгоод буцаана.
GRANT CREATE ON SCHEMA app TO gps_alert_writer;
ALTER FUNCTION app.apply_alert_event(uuid, uuid, uuid, integer, text, text, uuid, timestamptz, timestamptz, timestamptz,
  double precision, double precision, real, boolean) OWNER TO gps_alert_writer;
ALTER FUNCTION app.alert_recipients(uuid, uuid) OWNER TO gps_alert_writer;
REVOKE CREATE ON SCHEMA app FROM gps_alert_writer;

-- Дүрмийг унтраавал эсвэл архивлавал үргэлжилж буй анхааруулга дуусна: машин дахин мэдээ илгээхгүй байж болно.
CREATE FUNCTION app.tg_alert_rules_disabled() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  UPDATE public.alerts SET ended_at = greatest(now(), fired_at)
   WHERE tenant_id = NEW.tenant_id AND rule_id = NEW.id AND ended_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER alert_rules_disabled AFTER UPDATE ON alert_rules
  FOR EACH ROW WHEN (OLD.enabled AND NOT NEW.enabled) EXECUTE FUNCTION app.tg_alert_rules_disabled();

REVOKE EXECUTE ON FUNCTION
  app.pb_text(integer, text), app.emit_alert_rules(uuid, uuid[]), app.emit_geofences(uuid, uuid[]),
  app.resync_alert_rules(), app.tg_alert_rule_versions_outbox(), app.tg_geofence_group_members_rules(),
  app.tg_geofences_outbox(), app.tg_units_no_ignition_added(), app.tg_alert_rules_disabled(),
  app.maintain_alert_partitions(), app.alert_recipients(uuid, uuid),
  app.apply_alert_event(uuid, uuid, uuid, integer, text, text, uuid, timestamptz, timestamptz, timestamptz,
                        double precision, double precision, real, boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.pb_text(integer, text), app.emit_alert_rules(uuid, uuid[]), app.emit_geofences(uuid, uuid[]),
  app.resync_alert_rules() TO gps_app;
GRANT EXECUTE ON FUNCTION
  app.maintain_alert_partitions(), app.alert_recipients(uuid, uuid),
  app.apply_alert_event(uuid, uuid, uuid, integer, text, text, uuid, timestamptz, timestamptz, timestamptz,
                        double precision, double precision, real, boolean) TO gps_alert_sink;

-- migrate:down
DROP TRIGGER alert_rules_disabled ON alert_rules;
DROP FUNCTION app.tg_alert_rules_disabled();
DROP FUNCTION app.alert_recipients(uuid, uuid);
DROP FUNCTION app.apply_alert_event(uuid, uuid, uuid, integer, text, text, uuid, timestamptz, timestamptz, timestamptz,
  double precision, double precision, real, boolean);
DROP FUNCTION app.maintain_alert_partitions();
DROP TABLE alert_actions;
DROP TABLE alerts;
DROP POLICY alert_writer_read ON units;
DROP POLICY alert_writer_read ON unit_groups;
DROP POLICY alert_writer_read ON unit_group_members;
DROP POLICY alert_writer_read ON users;
DROP POLICY alert_writer_read ON user_unit_groups;
DROP POLICY alert_writer_read ON role_permissions;
REVOKE ALL ON units, unit_groups, unit_group_members, users, user_unit_groups, role_permissions FROM gps_alert_writer;
REVOKE ALL (tenant_id, id, name, status) ON units FROM gps_alert_writer;
REVOKE ALL (tenant_id, id, parent_id) ON unit_groups FROM gps_alert_writer;
REVOKE ALL (tenant_id, unit_id, group_id) ON unit_group_members FROM gps_alert_writer;
REVOKE ALL (tenant_id, id, role_id, unit_access, status) ON users FROM gps_alert_writer;
REVOKE ALL (tenant_id, user_id, group_id) ON user_unit_groups FROM gps_alert_writer;
REVOKE USAGE ON SCHEMA app FROM gps_alert_sink, gps_alert_writer;
DROP ROLE IF EXISTS gps_alert_sink;
DROP ROLE IF EXISTS gps_alert_writer;

DROP TRIGGER units_outbox_no_ignition ON units;
DROP FUNCTION app.tg_units_no_ignition_added();
CREATE OR REPLACE FUNCTION app.tg_units_deleted_changed() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_unit_groups(n.tenant_id, array_agg(n.id))
     FROM new_rows n JOIN old_rows o ON o.id = n.id
    WHERE (n.status = 'deleted') IS DISTINCT FROM (o.status = 'deleted')
    GROUP BY n.tenant_id;
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION app.emit_unit_groups(p_tenant uuid, p_units uuid[]) RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  SELECT 1 FROM public.units
   WHERE tenant_id = p_tenant AND id = ANY (p_units)
   ORDER BY id
     FOR NO KEY UPDATE;
  WITH u AS (
    SELECT DISTINCT unnest(p_units) AS id
  ), x AS (
    SELECT u.id,
           CASE WHEN EXISTS (SELECT 1 FROM public.units un
                              WHERE un.tenant_id = p_tenant AND un.id = u.id AND un.status <> 'deleted')
                THEN app.unit_group_closure(p_tenant, u.id) ELSE '{}' END AS groups
      FROM u
  ), ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'unit.groups', x.id::text,
           CASE WHEN cardinality(x.groups) = 0 THEN NULL
                ELSE app.unit_groups_payload(p_tenant, x.id, x.groups) END
      FROM x ORDER BY x.id
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;
DROP TRIGGER geofences_outbox_del ON geofences;
DROP TRIGGER geofences_outbox_upd ON geofences;
DROP TRIGGER geofences_outbox_ins ON geofences;
DROP FUNCTION app.tg_geofences_outbox();
DROP TRIGGER geofence_group_members_rules_del ON geofence_group_members;
DROP TRIGGER geofence_group_members_rules_ins ON geofence_group_members;
DROP FUNCTION app.tg_geofence_group_members_rules();
DROP TRIGGER alert_rule_versions_outbox ON alert_rule_versions;
DROP FUNCTION app.tg_alert_rule_versions_outbox();
DROP FUNCTION app.resync_alert_rules();
DROP FUNCTION app.emit_geofences(uuid, uuid[]);
DROP FUNCTION app.emit_alert_rules(uuid, uuid[]);
DROP FUNCTION app.pb_text(integer, text);
DELETE FROM outbox WHERE topic IN ('alert.rules', 'geofences') AND published_at IS NULL;
ALTER TABLE outbox DROP CONSTRAINT outbox_topic_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_topic_check
  CHECK (topic IN ('device.registry', 'integration.events', 'unit.groups', 'device.commands')) NOT VALID;
