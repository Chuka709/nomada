-- Жолооч, суурилуулагчийн нэвтрэлтийн түүх (M09, ADR-0022, ADR-0023). Гурван realm тус бүр өөрийн заагчтай.
--
-- 1. Жолооч — `users`-ийн мөр (kind = 'driver') тул `login_events`-д ажилтантай хамт. Байгууллага нь харна.
-- 2. Суурилуулагч нэг дор олон байгууллагад ажилладаг: нэвтэрсэн цаг нь бусад байгууллагын ажлыг илчилнэ. Тусдаа
--    хүснэгтэд, зөвхөн манай дэмжлэг ажлынх нь мөрөөс харна (аудиттай).
-- 3. Жолоочийг устгахад нэвтрэлтийн түүх (IP) нь тэр transaction-д хамт устна.
--
-- `p_realm` анхдагч утгатай: migration-ы дараа хуучин notify процесс солигдох хүртлээ ажилласаар байна.

-- migrate:up
DROP FUNCTION app.record_login_events(jsonb);
DROP FUNCTION app.login_events_since();
ALTER TABLE app.login_event_cursor DROP COLUMN one;
ALTER TABLE app.login_event_cursor
  ADD COLUMN realm text NOT NULL DEFAULT 'staff' PRIMARY KEY CHECK (realm IN ('staff', 'driver', 'installer'));

GRANT SELECT (kind) ON users TO gps_notify_writer;
GRANT SELECT (id, idp_subject) ON app.installers TO gps_notify_writer;

CREATE TABLE app.installer_login_events (
  id           uuid        PRIMARY KEY,
  installer_id uuid        NOT NULL REFERENCES app.installers (id) ON DELETE CASCADE,
  at           timestamptz NOT NULL,
  failure      text        CHECK (failure IN ('credentials', 'locked', 'disabled', 'other')),
  session_id   text        CHECK (length(session_id) <= 64),
  ip           text        CHECK (length(ip) <= 45)
);
CREATE INDEX installer_login_events_list_idx ON app.installer_login_events (installer_id, at DESC, id DESC);
CREATE INDEX installer_login_events_at_idx ON app.installer_login_events (at);
CREATE UNIQUE INDEX installer_login_events_session_idx ON app.installer_login_events (installer_id, session_id) WHERE failure IS NULL;
REVOKE ALL ON app.installer_login_events FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON app.installer_login_events TO gps_notify_writer;

CREATE FUNCTION app.login_events_since(p_realm text DEFAULT 'staff') RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.at FROM app.login_event_cursor c WHERE c.realm = p_realm
$$;

-- p_events: [{id, at (мс), subject, error, session, ip}], хуучнаас шинэ рүү. Буцаах нь шинээр нэмсэн тоо.
CREATE FUNCTION app.record_login_events(p_events jsonb, p_realm text DEFAULT 'staff') RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  -- Нууц үг таах халдлага санг дүүргэхгүй: нэг хүний нэг цагийн бүтэлгүй оролдлогын дээд тоо.
  c_max_failures constant integer := 100;
  e     record;
  v_new integer := 0;
  v_row integer;
BEGIN
  FOR e IN
    SELECT w.tenant_id, w.user_id, w.installer_id, x.id, to_timestamp(x.at / 1000.0) AS at, left(x.session, 64) AS session, left(x.ip, 45) AS ip,
           CASE WHEN x.error IS NULL THEN NULL
                WHEN x.error = 'invalid_user_credentials' THEN 'credentials'
                WHEN x.error = 'user_temporarily_disabled' THEN 'locked'
                WHEN x.error = 'user_disabled' THEN 'disabled'
                ELSE 'other' END AS failure
      FROM jsonb_to_recordset(p_events) AS x(id uuid, at bigint, subject text, error text, session text, ip text)
      -- `kind` = realm: нэг realm-ийн `sub` нөгөө төрлийн хүн болохгүй.
      CROSS JOIN LATERAL (
        SELECT u.tenant_id, u.id AS user_id, NULL::uuid AS installer_id FROM public.users u
         WHERE p_realm IN ('staff', 'driver') AND u.idp_subject = x.subject AND u.kind = p_realm
        UNION ALL
        SELECT NULL, NULL, i.id FROM app.installers i WHERE p_realm = 'installer' AND i.idp_subject = x.subject
      ) w
     WHERE to_timestamp(x.at / 1000.0) >= now() - interval '90 days'
     ORDER BY x.at, x.id
  LOOP
    IF e.installer_id IS NOT NULL THEN
      CONTINUE WHEN e.failure IS NOT NULL AND c_max_failures <= (
        SELECT count(*) FROM (SELECT 1 FROM app.installer_login_events l
          WHERE l.installer_id = e.installer_id AND l.failure IS NOT NULL
            AND l.at > e.at - interval '1 hour' AND l.at <= e.at LIMIT c_max_failures) n);
      INSERT INTO app.installer_login_events (id, installer_id, at, failure, session_id, ip)
      VALUES (e.id, e.installer_id, e.at, e.failure, e.session, e.ip) ON CONFLICT DO NOTHING;
    ELSE
      CONTINUE WHEN e.failure IS NOT NULL AND c_max_failures <= (
        SELECT count(*) FROM (SELECT 1 FROM public.login_events l
          WHERE l.tenant_id = e.tenant_id AND l.user_id = e.user_id AND l.failure IS NOT NULL
            AND l.at > e.at - interval '1 hour' AND l.at <= e.at LIMIT c_max_failures) n);
      INSERT INTO public.login_events (tenant_id, id, user_id, at, failure, session_id, ip)
      VALUES (e.tenant_id, e.id, e.user_id, e.at, e.failure, e.session, e.ip) ON CONFLICT DO NOTHING;
    END IF;
    GET DIAGNOSTICS v_row = ROW_COUNT;
    v_new := v_new + v_row;
  END LOOP;

  INSERT INTO app.login_event_cursor AS c (realm, at)
  SELECT p_realm, to_timestamp(max(x.at) / 1000.0) FROM jsonb_to_recordset(p_events) AS x(at bigint) HAVING max(x.at) IS NOT NULL
  ON CONFLICT (realm) DO UPDATE SET at = greatest(c.at, excluded.at);

  -- Хөтчийн нэрийг вэб нэвтрэлтийн дараа тусад нь бүртгэдэг бөгөөд гаргасан session-ийг хоногийн дараа цэвэрлэдэг: хуулж үлдээнэ.
  UPDATE public.login_events l SET browser = s.browser, os = s.os
    FROM public.user_sessions s
   WHERE l.at > now() - interval '1 day' AND l.failure IS NULL AND l.browser IS NULL AND l.os IS NULL
     AND s.tenant_id = l.tenant_id AND s.user_id = l.user_id AND s.session_id = l.session_id
     AND (s.browser IS NOT NULL OR s.os IS NOT NULL);
  DELETE FROM public.login_events l WHERE l.at < now() - interval '90 days';
  DELETE FROM app.installer_login_events l WHERE l.at < now() - interval '90 days';
  RETURN v_new;
END $$;

-- Хэрэглэгчийн мөр түүхэнд үлддэг (app.tg_driver_user) тул FK-ийн CASCADE ажиллахгүй.
CREATE FUNCTION app.tg_driver_logins_gone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM public.login_events l WHERE l.tenant_id = OLD.tenant_id AND l.user_id = OLD.user_id;
  RETURN OLD;
END $$;
REVOKE EXECUTE ON FUNCTION app.tg_driver_logins_gone() FROM PUBLIC;
CREATE TRIGGER drivers_logins_gone AFTER DELETE ON drivers
  FOR EACH ROW WHEN (OLD.user_id IS NOT NULL) EXECUTE FUNCTION app.tg_driver_logins_gone();

GRANT CREATE ON SCHEMA app TO gps_notify_writer;
ALTER FUNCTION app.login_events_since(text) OWNER TO gps_notify_writer;
ALTER FUNCTION app.record_login_events(jsonb, text) OWNER TO gps_notify_writer;
ALTER FUNCTION app.tg_driver_logins_gone() OWNER TO gps_notify_writer;
REVOKE CREATE ON SCHEMA app FROM gps_notify_writer;
REVOKE EXECUTE ON FUNCTION app.login_events_since(text), app.record_login_events(jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.login_events_since(text), app.record_login_events(jsonb, text) TO gps_notify;

-- Дэмжлэг «нэвтэрч чадахгүй байна» дуудлагад: ажлын суурилуулагчийн сүүлийн 50 оролдлого. Холбоосоо хараахан нээгээгүй
-- ч өмнө нь бүртгэлтэй байж болох тул утсаар нь олно.
GRANT SELECT (id, login) ON app.installers TO gps_platform_owner;
GRANT SELECT (id, installer_id, at, failure, ip) ON app.installer_login_events TO gps_platform_owner;
CREATE FUNCTION platform.installer_logins(p_staff uuid, p_tenant uuid, p_job uuid)
  RETURNS TABLE (id uuid, at timestamptz, failure text, ip text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_login text;
BEGIN
  PERFORM platform.need_support(p_staff);
  SELECT j.installer_login INTO v_login FROM public.installation_jobs j WHERE j.tenant_id = p_tenant AND j.id = p_job;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'installer_logins: ажил олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  PERFORM platform.audit(p_staff, 'installer.logins', p_tenant, 'installation_job', p_job::text, NULL, NULL, NULL);
  RETURN QUERY
  SELECT l.id, l.at, l.failure, l.ip FROM app.installer_login_events l JOIN app.installers i ON i.id = l.installer_id
   WHERE i.login = v_login ORDER BY l.at DESC, l.id DESC LIMIT 50;
END $$;
ALTER FUNCTION platform.installer_logins(uuid, uuid, uuid) OWNER TO gps_platform_owner;
REVOKE EXECUTE ON FUNCTION platform.installer_logins(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.installer_logins(uuid, uuid, uuid) TO gps_platform;

-- migrate:down
DROP FUNCTION platform.installer_logins(uuid, uuid, uuid);
REVOKE SELECT (id, login) ON app.installers FROM gps_platform_owner;
DROP TRIGGER drivers_logins_gone ON drivers;
DROP FUNCTION app.tg_driver_logins_gone();
DROP FUNCTION app.record_login_events(jsonb, text);
DROP FUNCTION app.login_events_since(text);
DROP TABLE app.installer_login_events;
REVOKE SELECT (id, idp_subject) ON app.installers FROM gps_notify_writer;
REVOKE SELECT (kind) ON users FROM gps_notify_writer;
DELETE FROM login_events l USING users u WHERE u.tenant_id = l.tenant_id AND u.id = l.user_id AND u.kind = 'driver';
DELETE FROM app.login_event_cursor WHERE realm <> 'staff';
ALTER TABLE app.login_event_cursor DROP COLUMN realm;
ALTER TABLE app.login_event_cursor ADD COLUMN one boolean PRIMARY KEY DEFAULT true CHECK (one);
CREATE FUNCTION app.login_events_since() RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.at FROM app.login_event_cursor c
$$;
CREATE FUNCTION app.record_login_events(p_events jsonb) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  -- Нууц үг таах халдлага санг дүүргэхгүй: нэг хүний нэг цагийн бүтэлгүй оролдлогын дээд тоо.
  c_max_failures constant integer := 100;
  e     record;
  v_new integer := 0;
  v_row integer;
BEGIN
  FOR e IN
    SELECT u.tenant_id, u.id AS user_id, x.id, to_timestamp(x.at / 1000.0) AS at, left(x.session, 64) AS session, left(x.ip, 45) AS ip,
           CASE WHEN x.error IS NULL THEN NULL
                WHEN x.error = 'invalid_user_credentials' THEN 'credentials'
                WHEN x.error = 'user_temporarily_disabled' THEN 'locked'
                WHEN x.error = 'user_disabled' THEN 'disabled'
                ELSE 'other' END AS failure
      FROM jsonb_to_recordset(p_events) AS x(id uuid, at bigint, subject text, error text, session text, ip text)
      JOIN public.users u ON u.idp_subject = x.subject
     WHERE to_timestamp(x.at / 1000.0) >= now() - interval '90 days'
     ORDER BY x.at, x.id
  LOOP
    CONTINUE WHEN e.failure IS NOT NULL AND c_max_failures <= (
      SELECT count(*) FROM (SELECT 1 FROM public.login_events l
        WHERE l.tenant_id = e.tenant_id AND l.user_id = e.user_id AND l.failure IS NOT NULL
          AND l.at > e.at - interval '1 hour' AND l.at <= e.at LIMIT c_max_failures) n);
    INSERT INTO public.login_events (tenant_id, id, user_id, at, failure, session_id, ip)
    VALUES (e.tenant_id, e.id, e.user_id, e.at, e.failure, e.session, e.ip) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_row = ROW_COUNT;
    v_new := v_new + v_row;
  END LOOP;

  INSERT INTO app.login_event_cursor AS c (at)
  SELECT to_timestamp(max(x.at) / 1000.0) FROM jsonb_to_recordset(p_events) AS x(at bigint) HAVING max(x.at) IS NOT NULL
  ON CONFLICT (one) DO UPDATE SET at = greatest(c.at, excluded.at);

  -- Хөтчийн нэрийг вэб нэвтрэлтийн дараа тусад нь бүртгэдэг бөгөөд гаргасан session-ийг хоногийн дараа цэвэрлэдэг: хуулж үлдээнэ.
  UPDATE public.login_events l SET browser = s.browser, os = s.os
    FROM public.user_sessions s
   WHERE l.at > now() - interval '1 day' AND l.failure IS NULL AND l.browser IS NULL AND l.os IS NULL
     AND s.tenant_id = l.tenant_id AND s.user_id = l.user_id AND s.session_id = l.session_id
     AND (s.browser IS NOT NULL OR s.os IS NOT NULL);
  DELETE FROM public.login_events l WHERE l.at < now() - interval '90 days';
  RETURN v_new;
END $$;
GRANT CREATE ON SCHEMA app TO gps_notify_writer;
ALTER FUNCTION app.login_events_since() OWNER TO gps_notify_writer;
ALTER FUNCTION app.record_login_events(jsonb) OWNER TO gps_notify_writer;
REVOKE CREATE ON SCHEMA app FROM gps_notify_writer;
REVOKE EXECUTE ON FUNCTION app.login_events_since(), app.record_login_events(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.login_events_since(), app.record_login_events(jsonb) TO gps_notify;
