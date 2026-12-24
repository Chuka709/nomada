-- Шинэ төхөөрөмжөөс нэвтрэхэд эзэнд нь и-мэйл (M09). Хүн бүр өөрөө асаана, анхнаасаа унтраалттай.
--
-- 1. user_devices — танил хөтчүүд. Вэб хөтөч бүрд санамсаргүй танигч (HttpOnly cookie) өгнө, энд зөвхөн hash нь.
--    Тохиргоо унтраалттай үед ч бүртгэнэ: асаахад танил хөтчүүд нь аль хэдийн мэдэгдсэн байна.
-- 2. user_login_mails — и-мэйлийн дараалал, нэг session-д нэг. API зөвхөн нэмнэ. Дараалалд орсны дараа тохиргоог
--    унтраасан ч илгээнэ: нэвтэрсэн этгээд өөрөө мэдэгдлээ зогсоож чадахгүй.

-- migrate:up
ALTER TABLE users ADD COLUMN new_device_mail boolean NOT NULL DEFAULT false;

CREATE TABLE user_devices (
  tenant_id     uuid        NOT NULL,
  user_id       uuid        NOT NULL,
  device_hash   bytea       NOT NULL CHECK (length(device_hash) = 32),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, device_hash),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);

-- Төхөөрөмжийг гаргахад танилаас нь хасна: дахин нэвтэрвэл дахин мэдэгдэнэ.
ALTER TABLE user_sessions ADD COLUMN device_hash bytea CHECK (length(device_hash) = 32);

CREATE TABLE user_login_mails (
  tenant_id  uuid        NOT NULL,
  user_id    uuid        NOT NULL,
  session_id text        NOT NULL,
  -- skipped: илгээхээс өмнө хэрэглэгч идэвхгүй болсон.
  state      text        NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed', 'skipped')),
  attempts   integer     NOT NULL DEFAULT 0,
  due_at     timestamptz DEFAULT now(),
  error      text        CHECK (length(error) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  PRIMARY KEY (tenant_id, user_id, session_id),
  FOREIGN KEY (tenant_id, user_id, session_id) REFERENCES user_sessions (tenant_id, user_id, session_id) ON DELETE CASCADE
);
CREATE INDEX user_login_mails_due_idx ON user_login_mails (due_at) WHERE state = 'pending';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_devices', 'user_login_mails'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))
      WITH CHECK (tenant_id = (SELECT app.current_tenant_id()))', t);
  END LOOP;
END $$;
CREATE POLICY notify_writer_all ON user_login_mails TO gps_notify_writer USING (true) WITH CHECK (true);
CREATE POLICY notify_writer_read ON user_sessions FOR SELECT TO gps_notify_writer USING (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON user_devices TO gps_app;
GRANT INSERT (tenant_id, user_id, session_id) ON user_login_mails TO gps_app;
GRANT SELECT, UPDATE ON user_login_mails TO gps_notify_writer;
GRANT SELECT (tenant_id, user_id, session_id, browser, os) ON user_sessions TO gps_notify_writer;

-- Хоногийн дараа хуучирсан мэдээ хэрэггүй.
CREATE FUNCTION app.claim_login_mails(p_limit integer)
  RETURNS TABLE (tenant_id uuid, user_id uuid, session_id text, attempt integer, email text, name text, browser text, os text,
                 signed_in_at timestamptz, timezone text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  UPDATE public.user_login_mails m SET state = 'skipped', due_at = NULL
   WHERE m.state = 'pending' AND m.due_at <= now()
     AND NOT EXISTS (SELECT 1 FROM public.users u
                      WHERE u.tenant_id = m.tenant_id AND u.id = m.user_id AND u.status = 'active' AND u.email IS NOT NULL);
  UPDATE public.user_login_mails m SET state = 'failed', error = 'email_service', due_at = NULL
   WHERE m.state = 'pending' AND m.due_at <= now() AND m.created_at < now() - interval '1 day';
  RETURN QUERY
  WITH due AS (
    SELECT m.tenant_id, m.user_id, m.session_id FROM public.user_login_mails m
     WHERE m.state = 'pending' AND m.due_at <= now() ORDER BY m.due_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.user_login_mails m SET attempts = m.attempts + 1, due_at = now() + interval '2 minutes'
      FROM due d WHERE m.tenant_id = d.tenant_id AND m.user_id = d.user_id AND m.session_id = d.session_id
    RETURNING m.tenant_id, m.user_id, m.session_id, m.attempts, m.created_at
  )
  SELECT m.tenant_id, m.user_id, m.session_id, m.attempts, u.email, u.display_name, s.browser, s.os, m.created_at,
         coalesce(u.timezone, t.timezone)
    FROM upd m
    JOIN public.tenants t ON t.id = m.tenant_id
    JOIN public.users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
    JOIN public.user_sessions s ON s.tenant_id = m.tenant_id AND s.user_id = m.user_id AND s.session_id = m.session_id;
END $$;

-- Бүтэлгүйтвэл 1, 4, 16, 60, 60 минутын дараа; 6 дахь оролдлого сүүлийнх (finish_document_mail-тай ижил).
CREATE FUNCTION app.finish_login_mail(p_tenant uuid, p_user uuid, p_session text, p_attempt integer, p_ok boolean,
                                      p_permanent boolean, p_error text) RETURNS text
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.user_login_mails m
       SET state = CASE WHEN p_ok THEN 'sent' WHEN p_permanent OR m.attempts >= 6 THEN 'failed' ELSE 'pending' END,
           error = left(p_error, 100), sent_at = CASE WHEN p_ok THEN now() END,
           due_at = CASE WHEN NOT p_ok AND NOT p_permanent AND m.attempts < 6
                         THEN now() + least(interval '1 hour', interval '1 minute' * power(4, m.attempts - 1)) END
     WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.session_id = p_session AND m.state = 'pending' AND m.attempts = p_attempt
    RETURNING m.state
  ) SELECT coalesce((SELECT CASE state WHEN 'pending' THEN 'retry' ELSE state END FROM upd), 'stale')
$$;
CREATE FUNCTION app.login_mail_backlog() RETURNS TABLE (pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*), coalesce(greatest(extract(epoch FROM now() - min(m.due_at)), 0), 0)::double precision
    FROM public.user_login_mails m WHERE m.state = 'pending'
$$;

GRANT CREATE ON SCHEMA app TO gps_notify_writer;
ALTER FUNCTION app.claim_login_mails(integer) OWNER TO gps_notify_writer;
ALTER FUNCTION app.finish_login_mail(uuid, uuid, text, integer, boolean, boolean, text) OWNER TO gps_notify_writer;
ALTER FUNCTION app.login_mail_backlog() OWNER TO gps_notify_writer;
REVOKE CREATE ON SCHEMA app FROM gps_notify_writer;
REVOKE EXECUTE ON FUNCTION app.claim_login_mails(integer),
  app.finish_login_mail(uuid, uuid, text, integer, boolean, boolean, text), app.login_mail_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_login_mails(integer),
  app.finish_login_mail(uuid, uuid, text, integer, boolean, boolean, text), app.login_mail_backlog() TO gps_notify;

-- migrate:down
DROP FUNCTION app.login_mail_backlog();
DROP FUNCTION app.finish_login_mail(uuid, uuid, text, integer, boolean, boolean, text);
DROP FUNCTION app.claim_login_mails(integer);
DROP TABLE user_login_mails;
ALTER TABLE user_sessions DROP COLUMN device_hash;
DROP POLICY notify_writer_read ON user_sessions;
REVOKE ALL (tenant_id, user_id, session_id, browser, os) ON user_sessions FROM gps_notify_writer;
DROP TABLE user_devices;
ALTER TABLE users DROP COLUMN new_device_mail;
