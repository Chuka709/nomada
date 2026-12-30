-- M02, M09 [P1]: мэдэгдэл, и-мэйлийг хүлээн авагчийн хэлээр (ADR-0032). Хэл нь илгээх мөчид, дараалалд орох үеийнх биш.
-- Дарааллаар: энэ migration → `notify` процесс. Хуучин `notify` хэвээр ажиллана.

-- migrate:up
CREATE POLICY notify_writer_read ON tenant_flags FOR SELECT TO gps_notify_writer USING (true);
GRANT SELECT (tenant_id, flag) ON tenant_flags TO gps_notify_writer;
GRANT SELECT (key, everyone) ON app.feature_flags TO gps_notify_writer, gps_purge_writer;
GRANT SELECT (language) ON users TO gps_notify_writer;

-- p_kind: 'email' — байгууллагын хэрэглэгчийн хаяг, 'alert' — сая авсан мессежийн id, 'chat' — холбогдсон Telegram чат.
-- Танихгүй хүлээн авагч, `languages` функцгүй байгууллагад монгол (app.report_language-тэй ижил).
-- VOLATILE: claim_notifications()-ийн яг энэ асуулгад олгосон message_id-г харах ёстой.
CREATE FUNCTION app.mail_language(p_kind text, p_tenant uuid, p_key text) RETURNS text
  LANGUAGE plpgsql VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_tenant uuid := p_tenant;
  v_user   uuid;
BEGIN
  CASE p_kind
    WHEN 'email' THEN SELECT u.id INTO v_user FROM public.users u WHERE u.tenant_id = p_tenant AND u.email = p_key;
    WHEN 'alert' THEN SELECT d.user_id INTO v_user FROM public.alert_deliveries d
                       WHERE d.status = 'pending' AND d.message_id = p_key::uuid AND d.tenant_id = p_tenant LIMIT 1;
    WHEN 'chat' THEN SELECT s.tenant_id, s.user_id INTO v_tenant, v_user FROM public.user_notification_settings s
                      WHERE s.telegram_chat_id = p_key::bigint ORDER BY s.updated_at DESC LIMIT 1;
  END CASE;
  RETURN coalesce((
    SELECT u.language FROM public.users u
     WHERE u.tenant_id = v_tenant AND u.id = v_user
       AND (EXISTS (SELECT 1 FROM public.tenant_flags f WHERE f.tenant_id = u.tenant_id AND f.flag = 'languages')
            OR EXISTS (SELECT 1 FROM app.feature_flags g WHERE g.key = 'languages' AND g.everyone))), 'mn');
END $$;
GRANT CREATE ON SCHEMA app TO gps_notify_writer;
ALTER FUNCTION app.mail_language(text, uuid, text) OWNER TO gps_notify_writer;
REVOKE CREATE ON SCHEMA app FROM gps_notify_writer;
REVOKE EXECUTE ON FUNCTION app.mail_language(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_language(text, uuid, text) TO gps_notify;

-- Устгасны баталгаа явах үед хэрэглэгч байхгүй: хэлийг хаягтай нь хамт хуулна.
ALTER TABLE platform.tenant_closing_mails ADD COLUMN language text NOT NULL DEFAULT 'mn' CHECK (language IN ('mn', 'en', 'ru'));
CREATE OR REPLACE FUNCTION app.closing_owner_mails(p_closing uuid, p_kind text, p_state text) RETURNS void
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  INSERT INTO platform.tenant_closing_mails (closing_id, kind, email, state, due_at, language)
  SELECT c.id, p_kind, lower(u.email), p_state, CASE WHEN p_state = 'pending' THEN now() END,
         min(CASE WHEN EXISTS (SELECT 1 FROM public.tenant_flags f WHERE f.tenant_id = c.tenant_id AND f.flag = 'languages')
                    OR EXISTS (SELECT 1 FROM app.feature_flags g WHERE g.key = 'languages' AND g.everyone)
                  THEN coalesce(u.language, 'mn') ELSE 'mn' END)
    FROM platform.tenant_closings c
    JOIN public.users u ON u.tenant_id = c.tenant_id AND u.status = 'active' AND u.email IS NOT NULL
    JOIN public.roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id AND r.builtin = 'owner'
   WHERE c.id = p_closing
   GROUP BY c.id, lower(u.email)
$$;
CREATE FUNCTION app.closing_mail_language(p_id uuid) RETURNS text
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$ SELECT m.language FROM platform.tenant_closing_mails m WHERE m.id = p_id $$;
GRANT CREATE ON SCHEMA app TO gps_purge_writer;
ALTER FUNCTION app.closing_mail_language(uuid) OWNER TO gps_purge_writer;
REVOKE CREATE ON SCHEMA app FROM gps_purge_writer;
REVOKE EXECUTE ON FUNCTION app.closing_mail_language(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.closing_mail_language(uuid) TO gps_notify;

-- migrate:down
DROP FUNCTION app.closing_mail_language(uuid);
CREATE OR REPLACE FUNCTION app.closing_owner_mails(p_closing uuid, p_kind text, p_state text) RETURNS void
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  INSERT INTO platform.tenant_closing_mails (closing_id, kind, email, state, due_at)
  SELECT DISTINCT c.id, p_kind, lower(u.email), p_state, CASE WHEN p_state = 'pending' THEN now() END
    FROM platform.tenant_closings c
    JOIN public.users u ON u.tenant_id = c.tenant_id AND u.status = 'active' AND u.email IS NOT NULL
    JOIN public.roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id AND r.builtin = 'owner'
   WHERE c.id = p_closing
$$;
ALTER TABLE platform.tenant_closing_mails DROP COLUMN language;
DROP FUNCTION app.mail_language(text, uuid, text);
REVOKE SELECT (language) ON users FROM gps_notify_writer;
REVOKE SELECT (key, everyone) ON app.feature_flags FROM gps_notify_writer, gps_purge_writer;
REVOKE SELECT (tenant_id, flag) ON tenant_flags FROM gps_notify_writer;
DROP POLICY notify_writer_read ON tenant_flags;
