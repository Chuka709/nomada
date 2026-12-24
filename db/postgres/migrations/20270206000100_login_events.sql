-- Нэвтрэлтийн түүх (M09): амжилттай, амжилтгүй оролдлого. Удирдагч гадны оролдлого, хулгайлсан нууц үгийг эндээс харна.
--
-- Нууц үг буруу байсныг зөвхөн Keycloak мэднэ. Notify процесс түүний үйл явдлыг (`view-events` эрхтэй тусдаа client)
-- тогтмол уншиж энд хуулна; Keycloak өөрөө долоо хоног л хадгална. Нэр нь ямар ч байгууллагад байхгүй оролдлого
-- (танихгүй и-мэйл) хэнийх болох нь тодорхойгүй тул хадгалахгүй. API зөвхөн уншина.

-- migrate:up
CREATE TABLE login_events (
  tenant_id  uuid        NOT NULL,
  id         uuid        NOT NULL,   -- Keycloak-ийн үйл явдлын id: давтан уншихад давхардахгүй
  user_id    uuid        NOT NULL,
  at         timestamptz NOT NULL,
  -- NULL: амжилттай.
  failure    text        CHECK (failure IN ('credentials', 'locked', 'disabled', 'other')),
  session_id text        CHECK (length(session_id) <= 64),
  ip         text        CHECK (length(ip) <= 45),
  browser    text        CHECK (length(browser) <= 40),
  os         text        CHECK (length(os) <= 40),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX login_events_list_idx ON login_events (tenant_id, at DESC, id DESC);
CREATE INDEX login_events_user_idx ON login_events (tenant_id, user_id, at DESC);
CREATE INDEX login_events_at_idx ON login_events (at);
-- Нээлттэй нэвтрэлттэй хүн апп руу дахин ороход Keycloak дахин LOGIN бичдэг: нэг session = нэг нэвтрэлт.
CREATE UNIQUE INDEX login_events_session_idx ON login_events (tenant_id, user_id, session_id) WHERE failure IS NULL;

ALTER TABLE login_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON login_events FOR SELECT TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY notify_writer_all ON login_events TO gps_notify_writer USING (true) WITH CHECK (true);
REVOKE ALL ON login_events FROM PUBLIC, gps_app;
GRANT SELECT ON login_events TO gps_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON login_events TO gps_notify_writer;
GRANT SELECT (idp_subject) ON users TO gps_notify_writer;
-- Үйл явдалд байгууллага нь байхгүй, зөвхөн `sub`.
CREATE INDEX users_subject_idx ON users (idp_subject) WHERE idp_subject IS NOT NULL;

-- Хаана хүртэл уншсан. Нэг мөр.
CREATE TABLE app.login_event_cursor (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  at  timestamptz NOT NULL
);
REVOKE ALL ON app.login_event_cursor FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON app.login_event_cursor TO gps_notify_writer;

CREATE FUNCTION app.login_events_since() RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.at FROM app.login_event_cursor c
$$;

-- p_events: [{id, at (мс), subject, error, session, ip}], хуучнаас шинэ рүү. Буцаах нь шинээр нэмсэн тоо.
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

-- migrate:down
DROP FUNCTION app.record_login_events(jsonb);
DROP FUNCTION app.login_events_since();
DROP TABLE app.login_event_cursor;
DROP TABLE login_events;
DROP INDEX users_subject_idx;
REVOKE SELECT (idp_subject) ON users FROM gps_notify_writer;
