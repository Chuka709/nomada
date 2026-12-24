-- migrate:up
-- Машины баримт бичиг (M06): даатгал, техникийн үзлэг, зөвшөөрөл; хавсаргасан файл, хугацааны сануулга.
--
-- 1. Сунгахад шинэ баримт нэмнэ. Ижил машин, төрөл, нэртэй, илүү хожуу дуусах нь байвал хуучин нь «солигдсон»: төлөв
--    хадгалахгүй, асуулгаар гаргана. Хугацаагүй баримт юуг ч солихгүй (хугацааг нь бичихээ мартсан байж болно).
-- 2. Файл өөрөө объект санд (t/<tenant>/documents/<document>/<id>), энд бүртгэл нь.
-- 3. Сануулга: 30, 7 хоногийн өмнө, хэтэрмэгц. Байгууллагын цагаар 08:00-оос хойш өдөрт нэг удаа цуглуулж, хүн бүрд
--    зөвхөн түүний харах машинуудыг НЭГ и-мэйлээр. expires_on түлхүүрт орсон тул хугацааг засвал дахин сануулна.
-- 4. Функцүүдийг gps_reports_writer эзэмшинэ: хэрэглэгч, бүлэг, машины хүрээг уншдаг эрх нь аль хэдийн бий.

CREATE TABLE unit_documents (
  id         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  unit_id    uuid        NOT NULL,
  kind       text        NOT NULL CHECK (kind IN ('insurance', 'inspection', 'permit', 'registration', 'other')),
  title      text        CHECK (length(btrim(title)) BETWEEN 1 AND 100),
  number     text        CHECK (length(btrim(number)) BETWEEN 1 AND 100),
  issuer     text        CHECK (length(btrim(issuer)) BETWEEN 1 AND 200),
  issued_on  date        CHECK (issued_on BETWEEN '1950-01-01' AND '2200-01-01'),
  expires_on date        CHECK (expires_on BETWEEN '1950-01-01' AND '2200-01-01'),
  note       text        CHECK (length(note) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT unit_documents_other_title_check CHECK (kind <> 'other' OR title IS NOT NULL),
  CONSTRAINT unit_documents_dates_check CHECK (expires_on >= issued_on)
);
CREATE INDEX unit_documents_unit_idx ON unit_documents (tenant_id, unit_id, kind);
CREATE INDEX unit_documents_expiry_idx ON unit_documents (tenant_id, expires_on, id);
CREATE TRIGGER unit_documents_touch BEFORE UPDATE ON unit_documents FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE unit_document_files (
  id           uuid        NOT NULL PRIMARY KEY,
  tenant_id    uuid        NOT NULL,
  document_id  uuid        NOT NULL,
  content_type text        NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes   integer     NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, document_id) REFERENCES unit_documents (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX unit_document_files_document_idx ON unit_document_files (tenant_id, document_id, created_at, id);

CREATE TABLE unit_document_reminders (
  tenant_id   uuid NOT NULL,
  document_id uuid NOT NULL,
  expires_on  date NOT NULL,
  stage       text NOT NULL CHECK (stage IN ('days_30', 'days_7', 'expired')),
  day         date NOT NULL, -- байгууллагын цагаар сануулсан өдөр
  PRIMARY KEY (tenant_id, document_id, expires_on, stage),
  FOREIGN KEY (tenant_id, document_id) REFERENCES unit_documents (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX unit_document_reminders_day_idx ON unit_document_reminders (tenant_id, day);

CREATE TABLE unit_document_mails (
  tenant_id  uuid        NOT NULL,
  user_id    uuid        NOT NULL,
  day        date        NOT NULL,
  -- skipped: илгээхээс өмнө бүгд сунгагдсан, устсан, эсвэл хүний эрх хасагдсан.
  state      text        NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed', 'skipped')),
  attempts   integer     NOT NULL DEFAULT 0,
  due_at     timestamptz DEFAULT now(),
  error      text        CHECK (length(error) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  PRIMARY KEY (tenant_id, user_id, day),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX unit_document_mails_due_idx ON unit_document_mails (due_at) WHERE state = 'pending';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['unit_documents', 'unit_document_files', 'unit_document_reminders', 'unit_document_mails'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I TO gps_app USING (tenant_id = (SELECT app.current_tenant_id()))
      WITH CHECK (tenant_id = (SELECT app.current_tenant_id()))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['unit_document_reminders', 'unit_document_mails'] LOOP
    EXECUTE format('CREATE POLICY reports_writer_all ON public.%I TO gps_reports_writer USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
CREATE POLICY reports_writer_read ON unit_documents FOR SELECT TO gps_reports_writer USING (true);
-- Сануулга, и-мэйлийн дараалалд аппад эрх өгөхгүй: хэрэггүй.
GRANT SELECT, INSERT, DELETE, UPDATE (kind, title, number, issuer, issued_on, expires_on, note) ON unit_documents TO gps_app;
GRANT SELECT, INSERT, DELETE ON unit_document_files TO gps_app;
GRANT SELECT ON unit_documents TO gps_reports_writer;
GRANT SELECT, INSERT ON unit_document_reminders TO gps_reports_writer;
GRANT SELECT, INSERT, UPDATE ON unit_document_mails TO gps_reports_writer;

CREATE TRIGGER unit_documents_audit_ins AFTER INSERT ON unit_documents FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('unit_document', 'id', 'unit:unit_id', '', 'kind,title,number,issuer,issued_on,expires_on,note', '');
CREATE TRIGGER unit_documents_audit_upd AFTER UPDATE ON unit_documents FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('unit_document', 'id', 'unit:unit_id', '', 'kind,title,number,issuer,issued_on,expires_on,note', '');
CREATE TRIGGER unit_documents_audit_del AFTER DELETE ON unit_documents FOR EACH ROW
  EXECUTE FUNCTION app.tg_audit_row('unit_document', 'id', 'unit:unit_id', '', 'kind,title,number,issuer,issued_on,expires_on,note', '');

-- Тухайн өдөр сануулах баримтаас энэ хүнд хамаатай, одоо ч хүчинтэй нь. Эрхгүй, идэвхгүй хүнд хоосон.
CREATE FUNCTION app.document_digest(p_tenant uuid, p_user uuid, p_day date)
  RETURNS TABLE (unit_id uuid, unit_name text, plate_number text, kind text, title text, expires_on date)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH RECURSIVE u AS (
    SELECT x.id, x.unit_access FROM public.users x
     WHERE x.tenant_id = p_tenant AND x.id = p_user AND x.status = 'active' AND x.email IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.role_permissions rp
                    WHERE rp.tenant_id = x.tenant_id AND rp.role_id = x.role_id AND rp.permission::text = 'units.configure')
  ), grp AS (
    SELECT ug.group_id AS id FROM public.user_unit_groups ug JOIN u ON ug.user_id = u.id
     WHERE ug.tenant_id = p_tenant AND u.unit_access = 'groups'
    UNION
    SELECT c.id FROM public.unit_groups c JOIN grp ON c.parent_id = grp.id WHERE c.tenant_id = p_tenant
  )
  SELECT un.id, un.name, un.plate_number, d.kind, d.title, d.expires_on
    FROM public.unit_document_reminders r
    JOIN public.unit_documents d ON d.tenant_id = r.tenant_id AND d.id = r.document_id AND d.expires_on = r.expires_on
    JOIN public.units un ON un.tenant_id = d.tenant_id AND un.id = d.unit_id AND un.status <> 'deleted'
   WHERE r.tenant_id = p_tenant AND r.day = p_day
     AND NOT EXISTS (SELECT 1 FROM public.unit_documents n
                      WHERE n.tenant_id = d.tenant_id AND n.unit_id = d.unit_id AND n.kind = d.kind
                        AND lower(coalesce(n.title, '')) = lower(coalesce(d.title, ''))
                        AND (n.expires_on, n.id) > (d.expires_on, d.id))
     AND (EXISTS (SELECT 1 FROM u WHERE u.unit_access = 'all')
          OR EXISTS (SELECT 1 FROM public.unit_group_members m JOIN grp ON grp.id = m.group_id
                      WHERE m.tenant_id = p_tenant AND m.unit_id = un.id))
$$;

-- Өдөрт нэг удаа. Тухайн өдрийн сануулга гарсны дараа нэмсэн баримт маргаашийнхад орно.
CREATE FUNCTION app.queue_document_reminders() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t record;
  n integer;
  total integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('app.queue_document_reminders', 0));
  FOR t IN
    SELECT x.id, (now() AT TIME ZONE x.timezone)::date AS today FROM public.tenants x
     WHERE x.status = 'active' AND extract(hour FROM now() AT TIME ZONE x.timezone) >= 8
  LOOP
    -- Дарааллыг ч шалгана: сануулсан баримтыг устгавал сануулгын мөр нь хамт алга болдог.
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.unit_document_reminders r WHERE r.tenant_id = t.id AND r.day = t.today)
               OR EXISTS (SELECT 1 FROM public.unit_document_mails m WHERE m.tenant_id = t.id AND m.day = t.today);
    INSERT INTO public.unit_document_reminders (tenant_id, document_id, expires_on, stage, day)
    SELECT d.tenant_id, d.id, d.expires_on,
           CASE WHEN d.expires_on < t.today THEN 'expired' WHEN d.expires_on <= t.today + 7 THEN 'days_7' ELSE 'days_30' END, t.today
      FROM public.unit_documents d JOIN public.units un ON un.tenant_id = d.tenant_id AND un.id = d.unit_id AND un.status <> 'deleted'
     WHERE d.tenant_id = t.id AND d.expires_on <= t.today + 30
       AND NOT EXISTS (SELECT 1 FROM public.unit_documents n
                        WHERE n.tenant_id = d.tenant_id AND n.unit_id = d.unit_id AND n.kind = d.kind
                          AND lower(coalesce(n.title, '')) = lower(coalesce(d.title, ''))
                          AND (n.expires_on, n.id) > (d.expires_on, d.id))
    ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO public.unit_document_mails (tenant_id, user_id, day)
    SELECT u.tenant_id, u.id, t.today FROM public.users u
     WHERE u.tenant_id = t.id AND EXISTS (SELECT 1 FROM app.document_digest(u.tenant_id, u.id, t.today))
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;
  END LOOP;
  RETURN total;
END $$;

CREATE FUNCTION app.claim_document_mails(p_limit integer)
  RETURNS TABLE (tenant_id uuid, user_id uuid, day text, attempt integer, email text, name text, today text, total integer, items jsonb)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  UPDATE public.unit_document_mails m SET state = 'skipped', due_at = NULL
   WHERE m.state = 'pending' AND m.due_at <= now()
     AND NOT EXISTS (SELECT 1 FROM app.document_digest(m.tenant_id, m.user_id, m.day));
  UPDATE public.unit_document_mails m SET state = 'failed', error = 'email_service', due_at = NULL
   WHERE m.state = 'pending' AND m.due_at <= now() AND m.created_at < now() - interval '3 days';
  RETURN QUERY
  WITH due AS (
    SELECT m.tenant_id, m.user_id, m.day FROM public.unit_document_mails m
     WHERE m.state = 'pending' AND m.due_at <= now() ORDER BY m.due_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.unit_document_mails m SET attempts = m.attempts + 1, due_at = now() + interval '2 minutes'
      FROM due d WHERE m.tenant_id = d.tenant_id AND m.user_id = d.user_id AND m.day = d.day
    RETURNING m.tenant_id, m.user_id, m.day, m.attempts
  )
  SELECT m.tenant_id, m.user_id, m.day::text, m.attempts, u.email, u.display_name, (now() AT TIME ZONE t.timezone)::date::text, x.total, x.items
    FROM upd m
    JOIN public.tenants t ON t.id = m.tenant_id
    JOIN public.users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
    CROSS JOIN LATERAL (
      SELECT count(*)::integer AS total,
             jsonb_agg(jsonb_build_object('unit_name', g.unit_name, 'plate_number', g.plate_number, 'kind', g.kind, 'title', g.title,
                                          'expires_on', g.expires_on) ORDER BY g.expires_on, g.unit_name) FILTER (WHERE g.n <= 20) AS items
        FROM (SELECT z.*, row_number() OVER (ORDER BY z.expires_on, z.unit_name) AS n
                FROM app.document_digest(m.tenant_id, m.user_id, m.day) z) g) x
   WHERE x.total > 0;
END $$;

-- Бүтэлгүйтвэл 1, 4, 16, 60, 60 минутын дараа; 6 дахь оролдлого сүүлийнх (finish_invoice_mail-тай ижил).
CREATE FUNCTION app.finish_document_mail(p_tenant uuid, p_user uuid, p_day date, p_attempt integer, p_ok boolean,
                                         p_permanent boolean, p_error text) RETURNS text
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.unit_document_mails m
       SET state = CASE WHEN p_ok THEN 'sent' WHEN p_permanent OR m.attempts >= 6 THEN 'failed' ELSE 'pending' END,
           error = left(p_error, 100), sent_at = CASE WHEN p_ok THEN now() END,
           due_at = CASE WHEN NOT p_ok AND NOT p_permanent AND m.attempts < 6
                         THEN now() + least(interval '1 hour', interval '1 minute' * power(4, m.attempts - 1)) END
     WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.day = p_day AND m.state = 'pending' AND m.attempts = p_attempt
    RETURNING m.state
  ) SELECT coalesce((SELECT CASE state WHEN 'pending' THEN 'retry' ELSE state END FROM upd), 'stale')
$$;
CREATE FUNCTION app.document_mail_backlog() RETURNS TABLE (pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*), coalesce(greatest(extract(epoch FROM now() - min(m.due_at)), 0), 0)::double precision
    FROM public.unit_document_mails m WHERE m.state = 'pending'
$$;

GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.document_digest(uuid, uuid, date) OWNER TO gps_reports_writer;
ALTER FUNCTION app.queue_document_reminders() OWNER TO gps_reports_writer;
ALTER FUNCTION app.claim_document_mails(integer) OWNER TO gps_reports_writer;
ALTER FUNCTION app.finish_document_mail(uuid, uuid, date, integer, boolean, boolean, text) OWNER TO gps_reports_writer;
ALTER FUNCTION app.document_mail_backlog() OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION app.document_digest(uuid, uuid, date), app.queue_document_reminders(), app.claim_document_mails(integer),
  app.finish_document_mail(uuid, uuid, date, integer, boolean, boolean, text), app.document_mail_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.queue_document_reminders() TO gps_reports;
GRANT EXECUTE ON FUNCTION app.claim_document_mails(integer), app.finish_document_mail(uuid, uuid, date, integer, boolean, boolean, text),
  app.document_mail_backlog() TO gps_notify;

-- migrate:down
DROP FUNCTION app.document_mail_backlog();
DROP FUNCTION app.finish_document_mail(uuid, uuid, date, integer, boolean, boolean, text);
DROP FUNCTION app.claim_document_mails(integer);
DROP FUNCTION app.queue_document_reminders();
DROP FUNCTION app.document_digest(uuid, uuid, date);
DROP TABLE unit_document_mails, unit_document_reminders, unit_document_files, unit_documents;
