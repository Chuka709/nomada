-- migrate:up
-- Гэрээ дуусах (M09, docs/07): төхөөрөмжийн өгөгдлийг зогсоох, байгууллага бүх өгөгдлөө татаж авах.

-- ---------- Гэрээ зогссон байгууллагын төхөөрөмж ----------
-- Gateway бүртгэлийн `active`-аар шийддэг. Өмнө нь зөвхөн машины төлөвийг хардаг байсан: гэрээ зогссон ч өгөгдөл орсоор байв.
CREATE OR REPLACE FUNCTION app.emit_device_registry(p_tenant uuid, p_devices uuid[]) RETURNS integer
  LANGUAGE sql AS $$
  SELECT 1 FROM public.units
   WHERE tenant_id = p_tenant
     AND id IN (SELECT unit_id FROM public.devices WHERE tenant_id = p_tenant AND id = ANY (p_devices))
   ORDER BY id
     FOR NO KEY UPDATE;
  WITH ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'device.registry', d.device_identifier,
           app.device_registry_payload(d.device_identifier, p_tenant, d.unit_id, d.protocol,
                                       u.status = 'active' AND t.status <> 'suspended', clock_timestamp())
      FROM public.devices d
      JOIN public.units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
      JOIN public.tenants t ON t.id = d.tenant_id
     WHERE d.tenant_id = p_tenant AND d.id = ANY (p_devices) AND d.removed_at IS NULL
     ORDER BY d.id
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;
-- Төлөв солигдоход бүх төхөөрөмжөө дахин зарлана. Дуудагч (platform.update_tenant) devices-ийг уншдаггүй тул эзний эрхээр.
CREATE FUNCTION app.tg_tenant_contract_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM app.emit_device_registry(NEW.id, array_agg(d.id))
     FROM public.devices d WHERE d.tenant_id = NEW.id AND d.removed_at IS NULL HAVING count(*) > 0;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION app.tg_tenant_contract_changed() FROM PUBLIC;
CREATE TRIGGER tenants_contract_registry AFTER UPDATE OF status ON tenants
  FOR EACH ROW WHEN ((NEW.status = 'suspended') IS DISTINCT FROM (OLD.status = 'suspended'))
  EXECUTE FUNCTION app.tg_tenant_contract_changed();
-- Одоо зогссон байгаа байгууллагынх.
SELECT app.emit_device_registry(t.id, array_agg(d.id)) FROM tenants t
  JOIN devices d ON d.tenant_id = t.id AND d.removed_at IS NULL
 WHERE t.status = 'suspended' GROUP BY t.id;

-- ---------- Өгөгдлийн багц ----------
CREATE TABLE data_exports (
  tenant_id    uuid        NOT NULL REFERENCES tenants (id),
  id           uuid        NOT NULL DEFAULT gen_random_uuid(),
  -- NULL: манай ажилтан захиалсан (platform.audit_log-д хэн гэдэг нь бий).
  requested_by uuid,
  -- Бэлэн болмогц эзэн бүрд холбоос и-мэйлээр.
  send_links   boolean     NOT NULL DEFAULT false,
  -- expired: 7 хоног өнгөрсөн. Файл нь cleaned_at-д устсан.
  status       text        NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed', 'expired')),
  -- Түрээсийн дугаар: хуучин процессын бичилтийг таслана. failures нь тусдаа: төлөвлөсөн дахин асаалт алдаа биш.
  attempt      integer     NOT NULL DEFAULT 0,
  failures     integer     NOT NULL DEFAULT 0,
  lease_until  timestamptz,
  due_at       timestamptz NOT NULL DEFAULT now(),
  units_done   integer     NOT NULL DEFAULT 0,
  units_total  integer     NOT NULL DEFAULT 0,
  bytes        bigint,
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  expires_at   timestamptz,
  cleaned_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (requested_by),
  CHECK ((status = 'ready') <= (bytes IS NOT NULL AND finished_at IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE UNIQUE INDEX data_exports_active_key ON data_exports (tenant_id) WHERE status IN ('queued', 'running');
CREATE INDEX data_exports_due_idx ON data_exports (due_at) WHERE status IN ('queued', 'running');
CREATE INDEX data_exports_clean_idx ON data_exports (expires_at) WHERE cleaned_at IS NULL;

-- Багцын файл бүр: шахсан хэсгүүд нь объект санд, ZIP-ийг татах үед угсарна. slot-оор үргэлжлүүлнэ.
CREATE TABLE data_export_files (
  tenant_id uuid     NOT NULL,
  export_id uuid     NOT NULL,
  slot      text     NOT NULL,
  name      text     NOT NULL CHECK (length(name) BETWEEN 1 AND 500),
  parts     text[]   NOT NULL CHECK (cardinality(parts) > 0),
  crc       bigint   NOT NULL,
  size      bigint   NOT NULL,
  packed    bigint   NOT NULL,
  PRIMARY KEY (tenant_id, export_id, slot),
  FOREIGN KEY (tenant_id, export_id) REFERENCES data_exports (tenant_id, id) ON DELETE CASCADE
);

-- Эзэнд очих холбоос. Token-ийг хадгалахгүй, зөвхөн hash.
CREATE TABLE data_export_links (
  tenant_id  uuid        NOT NULL,
  export_id  uuid        NOT NULL,
  user_id    uuid        NOT NULL,
  token_hash bytea       CHECK (length(token_hash) = 32),
  state      text        NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed', 'skipped')),
  attempts   integer     NOT NULL DEFAULT 0,
  due_at     timestamptz DEFAULT now(),
  error      text        CHECK (length(error) <= 100),
  queued_at  timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  PRIMARY KEY (tenant_id, export_id, user_id),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, export_id) REFERENCES data_exports (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX data_export_links_due_idx ON data_export_links (due_at) WHERE state = 'pending';

-- Багцыг бүрдүүлэх функцүүдийн эзэн: байгууллагын бизнесийн хүснэгтүүдийг зөвхөн уншина.
DO $$
DECLARE
  t text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_export_writer') THEN
    CREATE ROLE gps_export_writer NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT pg_has_role(current_user, 'gps_export_writer', 'SET') THEN
    EXECUTE format('GRANT gps_export_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  END IF;
  FOREACH t IN ARRAY ARRAY['data_exports', 'data_export_files', 'data_export_links'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY export_writer_all ON public.%I TO gps_export_writer USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO gps_export_writer', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['tenants', 'users', 'roles', 'units', 'unit_groups', 'unit_group_members', 'devices', 'unit_documents',
                           'drivers', 'driver_assignments', 'places', 'geofences', 'orders', 'routes', 'route_stops', 'alerts'] LOOP
    EXECUTE format('CREATE POLICY export_writer_read ON public.%I FOR SELECT TO gps_export_writer USING (true)', t);
  END LOOP;
END $$;
CREATE POLICY tenant_isolation ON data_exports FOR SELECT TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON data_export_files FOR SELECT TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON data_export_links FOR SELECT TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()));
-- Апп зөвхөн уншина; захиалга нь app.request_data_export-оор. Холбоосын хүснэгтэд эрхгүй.
GRANT SELECT ON data_exports, data_export_files TO gps_app;
GRANT SELECT ON tenants, users, roles, units, unit_groups, unit_group_members, devices, unit_documents, driver_assignments, places,
  geofences, orders, routes, route_stops, alerts TO gps_export_writer;
GRANT SELECT (tenant_id, id, external_id, name, phone, licence_number, licence_classes, licence_expires_on, note, custom_fields, status, created_at)
  ON drivers TO gps_export_writer;
GRANT USAGE ON SCHEMA app, platform TO gps_export_writer;

-- ---------- Захиалга ----------
CREATE FUNCTION app.queue_data_export(p_tenant uuid, p_user uuid, p_send boolean) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('data_export:' || p_tenant::text, 0));
  IF EXISTS (SELECT 1 FROM public.data_exports e WHERE e.tenant_id = p_tenant AND e.status IN ('queued', 'running')) THEN
    RAISE EXCEPTION 'data_export: багц бэлтгэгдэж байна' USING ERRCODE = '55000';
  END IF;
  -- Том байгууллагын багц хэдэн арван ГБ: хадгалагдаж буй нь 3-аас хэтрэхгүй.
  IF (SELECT count(*) FROM public.data_exports e WHERE e.tenant_id = p_tenant AND e.status = 'ready' AND e.expires_at > now()) >= 3 THEN
    RAISE EXCEPTION 'data_export: сүүлийн 7 хоногт 3 багц бэлдсэн' USING ERRCODE = '54000';
  END IF;
  INSERT INTO public.data_exports (tenant_id, requested_by, send_links, units_total)
  VALUES (p_tenant, p_user, p_send, (SELECT count(*) FROM public.units u WHERE u.tenant_id = p_tenant)) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
CREATE FUNCTION app.queue_data_export_links(p_tenant uuid, p_id uuid) RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  -- Дахин илгээвэл өмнөх холбоос хүчингүй болно.
  WITH ins AS (
    INSERT INTO public.data_export_links AS l (tenant_id, export_id, user_id)
    SELECT u.tenant_id, p_id, u.id FROM public.users u JOIN public.roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id AND r.builtin = 'owner'
     WHERE u.tenant_id = p_tenant AND u.status = 'active' AND u.kind = 'staff' AND u.email IS NOT NULL
    ON CONFLICT (tenant_id, export_id, user_id) DO UPDATE
      SET state = 'pending', attempts = 0, due_at = now(), queued_at = now(), sent_at = NULL, error = NULL, token_hash = NULL
    RETURNING 1
  ) SELECT count(*)::integer FROM ins
$$;
-- Эзэн өөрөө. Эзэн эсэхийг API-аас гадна энд давхар шалгана.
CREATE FUNCTION app.request_data_export(p_user uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_id     uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users u JOIN public.roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id AND r.builtin = 'owner'
                  WHERE u.tenant_id = v_tenant AND u.id = p_user AND u.status = 'active') THEN
    RAISE EXCEPTION 'data_export: зөвхөн эзэн' USING ERRCODE = '42501';
  END IF;
  v_id := app.queue_data_export(v_tenant, p_user, false);
  PERFORM app.audit_write(v_tenant, 'data_export', v_id::text, NULL, 'create', '{}');
  RETURN v_id;
END $$;
-- Манай ажилтан: бэлэн багц байвал холбоосыг нь илгээнэ, үгүй бол бэлдээд илгээнэ.
CREATE FUNCTION platform.send_data_export(p_staff uuid, p_tenant uuid, p_reason text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_id     uuid;
  v_status text;
  v_result text;
BEGIN
  PERFORM platform.need_support(p_staff, p_reason);
  IF NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = p_tenant) THEN
    RAISE EXCEPTION 'data_export: харилцагч олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u JOIN public.roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id AND r.builtin = 'owner'
                  WHERE u.tenant_id = p_tenant AND u.status = 'active' AND u.kind = 'staff' AND u.email IS NOT NULL) THEN
    RAISE EXCEPTION 'data_export: и-мэйлтэй идэвхтэй эзэн алга' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('data_export:' || p_tenant::text, 0));
  -- Хоёр хоногоос бага хугацаа үлдсэн багцыг илгээхгүй: эзэн амжихгүй байж магадгүй.
  SELECT e.id, e.status INTO v_id, v_status FROM public.data_exports e
   WHERE e.tenant_id = p_tenant AND (e.status IN ('queued', 'running') OR (e.status = 'ready' AND e.expires_at > now() + interval '2 days'))
   ORDER BY e.created_at DESC LIMIT 1;
  IF v_status = 'ready' THEN
    PERFORM app.queue_data_export_links(p_tenant, v_id);
    v_result := 'sent';
  ELSIF v_id IS NOT NULL THEN
    UPDATE public.data_exports e SET send_links = true WHERE e.tenant_id = p_tenant AND e.id = v_id;
    v_result := 'preparing';
  ELSE
    v_id := app.queue_data_export(p_tenant, NULL, true);
    v_result := 'preparing';
  END IF;
  PERFORM platform.audit(p_staff, 'data_export.send', p_tenant, 'data_export', v_id::text, btrim(p_reason), NULL, jsonb_build_object('result', v_result));
  RETURN v_result;
END $$;
CREATE FUNCTION platform.data_exports(p_staff uuid, p_tenant uuid)
  RETURNS TABLE (id uuid, by_staff boolean, status text, units_done integer, units_total integer, bytes bigint, created_at timestamptz,
                 finished_at timestamptz, expires_at timestamptz, links jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM platform.need_support(p_staff);
  RETURN QUERY
  SELECT e.id, e.requested_by IS NULL, CASE WHEN e.status = 'ready' AND e.expires_at <= now() THEN 'expired' ELSE e.status END,
         e.units_done, e.units_total, e.bytes, e.created_at, e.finished_at, e.expires_at,
         coalesce((SELECT jsonb_agg(jsonb_build_object('email', u.email, 'state', l.state) ORDER BY u.email)
                     FROM public.data_export_links l JOIN public.users u ON u.tenant_id = l.tenant_id AND u.id = l.user_id
                    WHERE l.tenant_id = e.tenant_id AND l.export_id = e.id), '[]')
    FROM public.data_exports e WHERE e.tenant_id = p_tenant ORDER BY e.created_at DESC LIMIT 5;
END $$;

-- ---------- Бүрдүүлэгч (`reports` процесс) ----------
CREATE FUNCTION app.claim_data_export() RETURNS TABLE (tenant_id uuid, id uuid, attempt integer, tenant_name text, timezone text, created_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  -- Процесс унасан: 5 удаа дараалан бол болино.
  UPDATE public.data_exports e
     SET failures = e.failures + 1, lease_until = NULL, status = CASE WHEN e.failures >= 4 THEN 'failed' ELSE 'queued' END,
         finished_at = CASE WHEN e.failures >= 4 THEN now() END
   WHERE e.status = 'running' AND e.lease_until <= now();
  RETURN QUERY
  WITH next AS (
    SELECT e.tenant_id, e.id FROM public.data_exports e WHERE e.status = 'queued' AND e.due_at <= now()
     ORDER BY e.created_at LIMIT 1 FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.data_exports e SET status = 'running', attempt = e.attempt + 1, lease_until = now() + interval '2 minutes'
      FROM next n WHERE e.tenant_id = n.tenant_id AND e.id = n.id RETURNING e.*
  )
  SELECT u.tenant_id, u.id, u.attempt, t.name, t.timezone, u.created_at FROM upd u JOIN public.tenants t ON t.id = u.tenant_id;
END $$;
CREATE FUNCTION app.data_export_live(p_tenant uuid, p_id uuid, p_attempt integer) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_exports e WHERE e.tenant_id = p_tenant AND e.id = p_id AND e.attempt = p_attempt AND e.status = 'running') THEN
    RAISE EXCEPTION 'data_export: түрээс дууссан' USING ERRCODE = '55000';
  END IF;
END $$;
CREATE FUNCTION app.data_export_progress(p_tenant uuid, p_id uuid, p_attempt integer, p_done integer) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.data_exports e SET lease_until = now() + interval '2 minutes', units_done = least(greatest(e.units_done, p_done), e.units_total)
     WHERE e.tenant_id = p_tenant AND e.id = p_id AND e.attempt = p_attempt AND e.status = 'running' RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM upd)
$$;
CREATE FUNCTION app.data_export_slots(p_tenant uuid, p_id uuid, p_attempt integer) RETURNS SETOF text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM app.data_export_live(p_tenant, p_id, p_attempt);
  RETURN QUERY SELECT f.slot FROM public.data_export_files f WHERE f.tenant_id = p_tenant AND f.export_id = p_id;
END $$;
CREATE FUNCTION app.add_data_export_file(p_tenant uuid, p_id uuid, p_attempt integer, p_slot text, p_name text, p_parts text[], p_crc bigint,
                                         p_size bigint, p_packed bigint) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM app.data_export_live(p_tenant, p_id, p_attempt);
  INSERT INTO public.data_export_files VALUES (p_tenant, p_id, p_slot, p_name, p_parts, p_crc, p_size, p_packed) ON CONFLICT DO NOTHING;
END $$;
-- Нэг хүснэгтийн дараагийн хуудас, id-аар. Багана нь гэрээ: api/src/data-exports/datasets.ts.
CREATE FUNCTION app.data_export_rows(p_tenant uuid, p_id uuid, p_attempt integer, p_set text, p_after uuid, p_limit integer)
  RETURNS TABLE (id uuid, data jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_after uuid := coalesce(p_after, '00000000-0000-0000-0000-000000000000');
BEGIN
  PERFORM app.data_export_live(p_tenant, p_id, p_attempt);
  CASE p_set
  WHEN 'units' THEN RETURN QUERY
    SELECT u.id, to_jsonb(u) || jsonb_build_object('groups',
             (SELECT string_agg(g.name, ', ' ORDER BY g.name) FROM public.unit_group_members m
                JOIN public.unit_groups g ON g.tenant_id = m.tenant_id AND g.id = m.group_id WHERE m.tenant_id = u.tenant_id AND m.unit_id = u.id))
      FROM public.units u WHERE u.tenant_id = p_tenant AND u.id > v_after ORDER BY u.id LIMIT p_limit;
  WHEN 'devices' THEN RETURN QUERY
    SELECT d.id, to_jsonb(d) || jsonb_build_object('unit', u.name)
      FROM public.devices d LEFT JOIN public.units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
     WHERE d.tenant_id = p_tenant AND d.id > v_after ORDER BY d.id LIMIT p_limit;
  WHEN 'unit_documents' THEN RETURN QUERY
    SELECT d.id, to_jsonb(d) || jsonb_build_object('unit', u.name)
      FROM public.unit_documents d JOIN public.units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
     WHERE d.tenant_id = p_tenant AND d.id > v_after ORDER BY d.id LIMIT p_limit;
  WHEN 'drivers' THEN RETURN QUERY
    SELECT d.id, jsonb_build_object('name', d.name, 'phone', d.phone, 'licence_number', d.licence_number, 'licence_classes', array_to_string(d.licence_classes, ', '),
             'licence_expires_on', d.licence_expires_on, 'external_id', d.external_id, 'note', d.note, 'custom_fields', d.custom_fields,
             'status', d.status, 'created_at', d.created_at)
      FROM public.drivers d WHERE d.tenant_id = p_tenant AND d.id > v_after ORDER BY d.id LIMIT p_limit;
  WHEN 'driver_assignments' THEN RETURN QUERY
    SELECT a.id, to_jsonb(a) || jsonb_build_object('unit', u.name, 'driver', d.name)
      FROM public.driver_assignments a JOIN public.units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
      JOIN public.drivers d ON d.tenant_id = a.tenant_id AND d.id = a.driver_id
     WHERE a.tenant_id = p_tenant AND a.id > v_after ORDER BY a.id LIMIT p_limit;
  WHEN 'places' THEN RETURN QUERY
    SELECT p.id, (to_jsonb(p) - 'location') || jsonb_build_object('lat', public.ST_Y(p.location), 'lon', public.ST_X(p.location))
      FROM public.places p WHERE p.tenant_id = p_tenant AND p.id > v_after ORDER BY p.id LIMIT p_limit;
  WHEN 'geofences' THEN RETURN QUERY
    -- KML-д тойрог байхгүй: олон өнцөгт болгоно. Замын өргөнийг тайлбарт.
    SELECT g.id, (to_jsonb(g) - 'geometry') || jsonb_build_object('kml', public.ST_AsKML(CASE WHEN g.kind = 'circle'
             THEN public.ST_Buffer(g.geometry::public.geography, g.radius_m)::public.geometry ELSE g.geometry END, 6))
      FROM public.geofences g WHERE g.tenant_id = p_tenant AND g.id > v_after ORDER BY g.id LIMIT p_limit;
  WHEN 'orders' THEN RETURN QUERY
    SELECT o.id, (to_jsonb(o) - 'pickup_location' - 'dropoff_location')
             || jsonb_build_object('pickup_lat', public.ST_Y(o.pickup_location), 'pickup_lon', public.ST_X(o.pickup_location),
                                   'dropoff_lat', public.ST_Y(o.dropoff_location), 'dropoff_lon', public.ST_X(o.dropoff_location),
                                   'service_date', r.service_date, 'unit', u.name)
      FROM public.orders o LEFT JOIN public.routes r ON r.tenant_id = o.tenant_id AND r.id = o.route_id
      LEFT JOIN public.units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
     WHERE o.tenant_id = p_tenant AND o.id > v_after ORDER BY o.id LIMIT p_limit;
  WHEN 'route_stops' THEN RETURN QUERY
    SELECT s.id, (to_jsonb(s) - 'location') || jsonb_build_object('lat', public.ST_Y(s.location), 'lon', public.ST_X(s.location),
             'service_date', r.service_date, 'unit', u.name)
      FROM public.route_stops s JOIN public.routes r ON r.tenant_id = s.tenant_id AND r.id = s.route_id
      LEFT JOIN public.units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
     WHERE s.tenant_id = p_tenant AND s.id > v_after ORDER BY s.id LIMIT p_limit;
  WHEN 'alerts' THEN RETURN QUERY
    SELECT a.id, to_jsonb(a) || jsonb_build_object('unit', u.name)
      FROM public.alerts a LEFT JOIN public.units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
     WHERE a.tenant_id = p_tenant AND a.id > v_after ORDER BY a.id LIMIT p_limit;
  ELSE RAISE EXCEPTION 'data_export: % гэсэн хүснэгт алга', p_set USING ERRCODE = '22023';
  END CASE;
END $$;
-- p_outcome: done | retry (түр саатал) | failed | release (процесс унтарч байна, алдаа биш).
CREATE FUNCTION app.finish_data_export(p_tenant uuid, p_id uuid, p_attempt integer, p_outcome text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  e public.data_exports%ROWTYPE;
BEGIN
  SELECT x.* INTO e FROM public.data_exports x
   WHERE x.tenant_id = p_tenant AND x.id = p_id AND x.attempt = p_attempt AND x.status = 'running' FOR UPDATE;
  IF NOT FOUND THEN RETURN 'stale'; END IF;
  IF p_outcome = 'done' THEN
    UPDATE public.data_exports x SET status = 'ready', lease_until = NULL, units_done = x.units_total, finished_at = now(),
           expires_at = now() + interval '7 days',
           bytes = (SELECT coalesce(sum(f.packed), 0) FROM public.data_export_files f WHERE f.tenant_id = p_tenant AND f.export_id = p_id)
     WHERE x.tenant_id = p_tenant AND x.id = p_id;
    IF e.send_links THEN PERFORM app.queue_data_export_links(p_tenant, p_id); END IF;
    RETURN 'done';
  ELSIF p_outcome = 'release' THEN
    UPDATE public.data_exports x SET status = 'queued', lease_until = NULL, due_at = now() WHERE x.tenant_id = p_tenant AND x.id = p_id;
    RETURN 'queued';
  ELSIF p_outcome = 'retry' AND e.failures < 4 THEN
    UPDATE public.data_exports x SET status = 'queued', lease_until = NULL, failures = x.failures + 1,
           due_at = now() + interval '1 minute' * power(4, x.failures) WHERE x.tenant_id = p_tenant AND x.id = p_id;
    RETURN 'queued';
  END IF;
  UPDATE public.data_exports x SET status = 'failed', lease_until = NULL, failures = x.failures + 1, finished_at = now()
   WHERE x.tenant_id = p_tenant AND x.id = p_id;
  RETURN 'failed';
END $$;
CREATE FUNCTION app.stale_data_exports(p_limit integer) RETURNS TABLE (tenant_id uuid, id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  -- Татаж эхэлсэн файл дундаа тасрахгүйн тулд 6 цаг хүлээнэ.
  SELECT e.tenant_id, e.id FROM public.data_exports e
   WHERE e.cleaned_at IS NULL AND (e.status = 'failed' OR (e.status = 'ready' AND e.expires_at < now() - interval '6 hours')) LIMIT p_limit
$$;
CREATE FUNCTION app.clean_data_export(p_tenant uuid, p_id uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM public.data_export_files f WHERE f.tenant_id = p_tenant AND f.export_id = p_id
     AND EXISTS (SELECT 1 FROM app.stale_data_exports(NULL) s WHERE s.tenant_id = p_tenant AND s.id = p_id);
  UPDATE public.data_exports e SET cleaned_at = now(), status = CASE WHEN e.status = 'ready' THEN 'expired' ELSE e.status END
   WHERE e.tenant_id = p_tenant AND e.id = p_id AND EXISTS (SELECT 1 FROM app.stale_data_exports(NULL) s WHERE s.tenant_id = p_tenant AND s.id = p_id);
$$;
CREATE FUNCTION app.data_export_backlog() RETURNS TABLE (queued bigint, running bigint, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*) FILTER (WHERE e.status = 'queued'), count(*) FILTER (WHERE e.status = 'running'),
         coalesce(greatest(extract(epoch FROM now() - min(e.created_at)), 0), 0)::double precision
    FROM public.data_exports e WHERE e.status IN ('queued', 'running')
$$;

-- ---------- Холбоосын и-мэйл (`notify` процесс) ----------
CREATE FUNCTION app.claim_data_export_mails(p_limit integer)
  RETURNS TABLE (tenant_id uuid, export_id uuid, user_id uuid, attempt integer, queued_at timestamptz, email text, name text,
                 organization text, timezone text, bytes bigint, expires_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  UPDATE public.data_export_links l SET state = 'skipped', due_at = NULL
   WHERE l.state = 'pending' AND l.due_at <= now()
     AND (NOT EXISTS (SELECT 1 FROM public.data_exports e WHERE e.tenant_id = l.tenant_id AND e.id = l.export_id AND e.status = 'ready' AND e.expires_at > now())
       OR NOT EXISTS (SELECT 1 FROM public.users u JOIN public.roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id AND r.builtin = 'owner'
                       WHERE u.tenant_id = l.tenant_id AND u.id = l.user_id AND u.status = 'active' AND u.email IS NOT NULL));
  RETURN QUERY
  WITH due AS (
    SELECT l.tenant_id, l.export_id, l.user_id FROM public.data_export_links l
     WHERE l.state = 'pending' AND l.due_at <= now() ORDER BY l.due_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.data_export_links l SET attempts = l.attempts + 1, due_at = now() + interval '2 minutes'
      FROM due d WHERE l.tenant_id = d.tenant_id AND l.export_id = d.export_id AND l.user_id = d.user_id RETURNING l.*
  )
  SELECT l.tenant_id, l.export_id, l.user_id, l.attempts, l.queued_at, u.email, u.display_name, t.name, t.timezone, e.bytes, e.expires_at
    FROM upd l JOIN public.users u ON u.tenant_id = l.tenant_id AND u.id = l.user_id JOIN public.tenants t ON t.id = l.tenant_id
    JOIN public.data_exports e ON e.tenant_id = l.tenant_id AND e.id = l.export_id;
END $$;
-- Илгээхийн өмнө: шинэ token. Дахин оролдлогод өмнөх нь хүчингүй болно.
CREATE FUNCTION app.arm_data_export_link(p_tenant uuid, p_export uuid, p_user uuid, p_attempt integer, p_hash bytea) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.data_export_links l SET token_hash = p_hash
     WHERE l.tenant_id = p_tenant AND l.export_id = p_export AND l.user_id = p_user AND l.state = 'pending' AND l.attempts = p_attempt RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM upd)
$$;
CREATE FUNCTION app.finish_data_export_mail(p_tenant uuid, p_export uuid, p_user uuid, p_attempt integer, p_ok boolean, p_permanent boolean,
                                            p_error text) RETURNS text
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.data_export_links l
       SET state = CASE WHEN p_ok THEN 'sent' WHEN p_permanent OR l.attempts >= 6 THEN 'failed' ELSE 'pending' END,
           error = left(p_error, 100), sent_at = CASE WHEN p_ok THEN now() END,
           due_at = CASE WHEN NOT p_ok AND NOT p_permanent AND l.attempts < 6
                         THEN now() + least(interval '1 hour', interval '1 minute' * power(4, l.attempts - 1)) END
     WHERE l.tenant_id = p_tenant AND l.export_id = p_export AND l.user_id = p_user AND l.state = 'pending' AND l.attempts = p_attempt
    RETURNING l.state
  ) SELECT coalesce((SELECT CASE state WHEN 'pending' THEN 'retry' ELSE state END FROM upd), 'stale')
$$;
CREATE FUNCTION app.data_export_mail_backlog() RETURNS TABLE (pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*), coalesce(greatest(extract(epoch FROM now() - min(l.due_at)), 0), 0)::double precision
    FROM public.data_export_links l WHERE l.state = 'pending'
$$;
-- Холбоосоор нээх (нэвтрэлтгүй): эрх нь 256 битийн token. Эзэн хэвээр, багц хүчинтэй байх ёстой.
CREATE FUNCTION app.data_export_link(p_hash bytea) RETURNS TABLE (export_id uuid, user_id uuid, user_name text, organization text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT l.export_id, l.user_id, u.display_name, t.name
    FROM public.data_export_links l
    JOIN public.data_exports e ON e.tenant_id = l.tenant_id AND e.id = l.export_id AND e.status = 'ready' AND e.expires_at > now()
    JOIN public.users u ON u.tenant_id = l.tenant_id AND u.id = l.user_id AND u.status = 'active'
    JOIN public.roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id AND r.builtin = 'owner'
    JOIN public.tenants t ON t.id = l.tenant_id
   WHERE l.tenant_id = app.current_tenant_id() AND l.token_hash = p_hash
$$;

-- Татсан бүртгэлд шинэ төрөл.
CREATE OR REPLACE FUNCTION app.audit_export(p_type text, p_id uuid, p_name text, p_details jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR p_id IS NULL OR p_type IS NULL OR p_type NOT IN ('report', 'unit_messages', 'data_export')
     OR jsonb_typeof(p_details) IS DISTINCT FROM 'object' OR length(p_details::text) > 2000 THEN
    RAISE EXCEPTION 'audit_export: буруу бичлэг' USING ERRCODE = '22023';
  END IF;
  PERFORM app.audit_write(v_tenant, p_type, p_id::text, left(p_name, 300), 'export',
    (SELECT coalesce(jsonb_object_agg(d.key, jsonb_build_object('new', d.value)), '{}') FROM jsonb_each(p_details) d));
END $$;

-- ---------- Эзэмшигч, эрх ----------
GRANT EXECUTE ON FUNCTION app.current_tenant_id(), app.audit_write(uuid, text, text, text, text, jsonb) TO gps_export_writer;
GRANT EXECUTE ON FUNCTION platform.need_support(uuid), platform.need_support(uuid, text),
  platform.audit(uuid, text, uuid, text, text, text, jsonb, jsonb) TO gps_export_writer;
GRANT CREATE ON SCHEMA app, platform TO gps_export_writer;
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('app', 'platform') AND (p.proname ~ 'data_export')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_export_writer', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA app, platform FROM gps_export_writer;
SET LOCAL ROLE gps_export_writer;
GRANT EXECUTE ON FUNCTION app.request_data_export(uuid), app.data_export_link(bytea) TO gps_app;
GRANT EXECUTE ON FUNCTION platform.send_data_export(uuid, uuid, text), platform.data_exports(uuid, uuid) TO gps_platform;
GRANT EXECUTE ON FUNCTION app.claim_data_export(), app.data_export_progress(uuid, uuid, integer, integer), app.data_export_slots(uuid, uuid, integer),
  app.add_data_export_file(uuid, uuid, integer, text, text, text[], bigint, bigint, bigint),
  app.data_export_rows(uuid, uuid, integer, text, uuid, integer), app.finish_data_export(uuid, uuid, integer, text),
  app.stale_data_exports(integer), app.clean_data_export(uuid, uuid), app.data_export_backlog() TO gps_reports;
GRANT EXECUTE ON FUNCTION app.claim_data_export_mails(integer), app.arm_data_export_link(uuid, uuid, uuid, integer, bytea),
  app.finish_data_export_mail(uuid, uuid, uuid, integer, boolean, boolean, text), app.data_export_mail_backlog() TO gps_notify;
RESET ROLE;

-- migrate:down
DO $$
DECLARE
  f regprocedure;
  t text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('app', 'platform') AND p.proname ~ 'data_export'
  LOOP
    EXECUTE format('DROP FUNCTION %s', f);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['tenants', 'users', 'roles', 'units', 'unit_groups', 'unit_group_members', 'devices', 'unit_documents',
                           'drivers', 'driver_assignments', 'places', 'geofences', 'orders', 'routes', 'route_stops', 'alerts'] LOOP
    EXECUTE format('DROP POLICY export_writer_read ON public.%I', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM gps_export_writer', t);
  END LOOP;
END $$;
REVOKE SELECT (tenant_id, id, external_id, name, phone, licence_number, licence_classes, licence_expires_on, note, custom_fields, status, created_at)
  ON drivers FROM gps_export_writer;
DROP TABLE data_export_links, data_export_files, data_exports;
REVOKE EXECUTE ON FUNCTION app.current_tenant_id(), app.audit_write(uuid, text, text, text, text, jsonb) FROM gps_export_writer;
REVOKE EXECUTE ON FUNCTION platform.need_support(uuid), platform.need_support(uuid, text),
  platform.audit(uuid, text, uuid, text, text, text, jsonb, jsonb) FROM gps_export_writer;
REVOKE USAGE ON SCHEMA app, platform FROM gps_export_writer;
CREATE OR REPLACE FUNCTION app.audit_export(p_type text, p_id uuid, p_name text, p_details jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR p_id IS NULL OR p_type IS NULL OR p_type NOT IN ('report', 'unit_messages')
     OR jsonb_typeof(p_details) IS DISTINCT FROM 'object' OR length(p_details::text) > 2000 THEN
    RAISE EXCEPTION 'audit_export: буруу бичлэг' USING ERRCODE = '22023';
  END IF;
  PERFORM app.audit_write(v_tenant, p_type, p_id::text, left(p_name, 300), 'export',
    (SELECT coalesce(jsonb_object_agg(d.key, jsonb_build_object('new', d.value)), '{}') FROM jsonb_each(p_details) d));
END $$;
DROP TRIGGER tenants_contract_registry ON tenants;
DROP FUNCTION app.tg_tenant_contract_changed();
CREATE OR REPLACE FUNCTION app.emit_device_registry(p_tenant uuid, p_devices uuid[]) RETURNS integer
  LANGUAGE sql AS $$
  SELECT 1 FROM public.units
   WHERE tenant_id = p_tenant
     AND id IN (SELECT unit_id FROM public.devices WHERE tenant_id = p_tenant AND id = ANY (p_devices))
   ORDER BY id
     FOR NO KEY UPDATE;
  WITH ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'device.registry', d.device_identifier,
           app.device_registry_payload(d.device_identifier, p_tenant, d.unit_id, d.protocol,
                                       u.status = 'active', clock_timestamp())
      FROM public.devices d
      JOIN public.units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
     WHERE d.tenant_id = p_tenant AND d.id = ANY (p_devices) AND d.removed_at IS NULL
     ORDER BY d.id
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;
