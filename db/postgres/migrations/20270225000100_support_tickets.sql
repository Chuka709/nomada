-- M09 [P1]: дэмжлэгийн хүсэлт. Харилцагчийн хэрэглэгч вэбээс бичнэ, манай ажилтан админ вэбээс хариулна.
-- Харилцагчийн тал gps_app-аар (RLS), ажилтны тал ба и-мэйл platform.*, app.*_support_mail* функцээр.
-- Дарааллаар: энэ migration → API, админ API, notify → вэбүүд.

-- migrate:up
CREATE SEQUENCE support_ticket_number AS bigint START 1001;
CREATE TABLE support_tickets (
  tenant_id     uuid        NOT NULL REFERENCES tenants (id),
  -- Ажилтны тал зөвхөн id-аар хайна: байгууллага дамнан ч давхцахгүй.
  id            uuid        NOT NULL UNIQUE,
  -- Утсаар ярихад хэлэх дугаар, бүх байгууллагад давхардахгүй.
  number        bigint      NOT NULL DEFAULT nextval('support_ticket_number') UNIQUE,
  created_by    uuid        NOT NULL,
  subject       text        NOT NULL CHECK (length(btrim(subject)) BETWEEN 3 AND 150),
  category      text        NOT NULL CHECK (category IN ('problem', 'question', 'device', 'billing', 'idea')),
  urgent        boolean     NOT NULL DEFAULT false,
  -- open: манай хариу хүлээж байна; answered: харилцагчийн ээлж; closed: дууссан (харилцагч бичвэл дахин нээгдэнэ).
  status        text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
  -- Манай хариуг хүлээж эхэлсэн цаг; өөр төлөвт хоосон.
  waiting_since timestamptz DEFAULT now(),
  -- Бичсэн хүн сүүлийн хариуг уншаагүй.
  unread        boolean     NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  CHECK ((status = 'open') = (waiting_since IS NOT NULL))
);
CREATE INDEX support_tickets_user_idx ON support_tickets (tenant_id, created_by, last_at DESC);
CREATE INDEX support_tickets_tenant_idx ON support_tickets (tenant_id, last_at DESC, id);
CREATE INDEX support_tickets_waiting_idx ON support_tickets (urgent DESC, waiting_since) WHERE status = 'open';
CREATE INDEX support_tickets_last_idx ON support_tickets (status, last_at DESC);

CREATE TABLE support_messages (
  tenant_id  uuid        NOT NULL,
  ticket_id  uuid        NOT NULL,
  id         uuid        NOT NULL,
  user_id    uuid,
  staff_id   uuid,
  staff_name text,
  -- Ажилтнуудын хоорондын тэмдэглэл: харилцагчид хэзээ ч харагдахгүй (RLS).
  internal   boolean     NOT NULL DEFAULT false,
  body       text        NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 5000),
  -- clock_timestamp: нэг transaction-ий мессежүүд ч дараалалтай.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES support_tickets (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  CHECK ((user_id IS NULL) <> (staff_id IS NULL)),
  CHECK ((staff_id IS NULL) = (staff_name IS NULL)),
  CHECK (staff_id IS NOT NULL OR NOT internal)
);
CREATE INDEX support_messages_ticket_idx ON support_messages (tenant_id, ticket_id, created_at, id);
CREATE INDEX support_messages_user_idx ON support_messages (tenant_id, user_id, created_at) WHERE user_id IS NOT NULL;

-- Илгээх и-мэйл: inbox — манай дэмжлэгийн хайрцаг, reply — хүсэлт бичсэн хүн.
CREATE TABLE support_mails (
  tenant_id uuid        NOT NULL,
  id        uuid        NOT NULL DEFAULT gen_random_uuid(),
  ticket_id uuid        NOT NULL,
  kind      text        NOT NULL CHECK (kind IN ('inbox', 'reply')),
  state     text        NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed', 'skipped')),
  attempts  integer     NOT NULL DEFAULT 0,
  due_at    timestamptz DEFAULT now(),
  error     text,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES support_tickets (tenant_id, id) ON DELETE CASCADE,
  CHECK ((state = 'pending') = (due_at IS NOT NULL))
);
CREATE INDEX support_mails_ticket_idx ON support_mails (tenant_id, ticket_id);
CREATE INDEX support_mails_due_idx ON support_mails (due_at) WHERE state = 'pending';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['support_tickets', 'support_messages', 'support_mails'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY platform_owner_all ON public.%I TO gps_platform_owner USING (true) WITH CHECK (true)', t);
    EXECUTE format('CREATE POLICY purge_writer_read ON public.%I FOR SELECT TO gps_purge_writer USING (true)', t);
    EXECUTE format('CREATE POLICY purge_writer_delete ON public.%I FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id))', t);
    EXECUTE format('GRANT SELECT, DELETE ON public.%I TO gps_purge_writer', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO gps_platform_owner', t);
  END LOOP;
END $$;
CREATE POLICY tenant_isolation ON support_tickets TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id())) WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY tenant_isolation ON support_messages TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND NOT internal)
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND staff_id IS NULL);
CREATE POLICY tenant_isolation ON support_mails TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id())) WITH CHECK (tenant_id = (SELECT app.current_tenant_id()) AND kind = 'inbox');
GRANT USAGE ON SEQUENCE support_ticket_number TO gps_app;
GRANT SELECT, INSERT (tenant_id, id, created_by, subject, category, urgent), UPDATE (status, waiting_since, unread, last_at)
  ON support_tickets TO gps_app;
GRANT SELECT, INSERT (tenant_id, ticket_id, id, user_id, body) ON support_messages TO gps_app;
GRANT SELECT, INSERT (tenant_id, ticket_id, kind) ON support_mails TO gps_app;

-- ---------- Харилцагчийн тал (gps_app-ийн эрхээр) ----------
-- Нэг хүн: хоногт 10 хүсэлт, цагт 60 мессеж. Дахин илгээсэн ижил id нэг л удаа бичигдэнэ.
CREATE FUNCTION app.open_support_ticket(p_id uuid, p_user uuid, p_subject text, p_category text, p_urgent boolean, p_body text)
  RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_by     uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('support:' || p_user::text, 0));
  SELECT t.created_by INTO v_by FROM public.support_tickets t WHERE t.tenant_id = v_tenant AND t.id = p_id;
  IF FOUND THEN RETURN CASE WHEN v_by = p_user THEN 'duplicate' ELSE 'conflict' END; END IF;
  IF (SELECT count(*) FROM public.support_tickets t
       WHERE t.tenant_id = v_tenant AND t.created_by = p_user AND t.created_at > now() - interval '1 day') >= 10 THEN
    RETURN 'limit';
  END IF;
  INSERT INTO public.support_tickets (tenant_id, id, created_by, subject, category, urgent)
  VALUES (v_tenant, p_id, p_user, btrim(p_subject), p_category, p_urgent);
  INSERT INTO public.support_messages (tenant_id, ticket_id, id, user_id, body) VALUES (v_tenant, p_id, p_id, p_user, btrim(p_body));
  INSERT INTO public.support_mails (tenant_id, ticket_id, kind) VALUES (v_tenant, p_id, 'inbox');
  RETURN 'ok';
END $$;

CREATE FUNCTION app.post_support_message(p_ticket uuid, p_id uuid, p_user uuid, p_body text)
  RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_status text;
  m        record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('support:' || p_user::text, 0));
  SELECT t.status INTO v_status FROM public.support_tickets t WHERE t.tenant_id = v_tenant AND t.id = p_ticket FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  SELECT x.ticket_id, x.user_id INTO m FROM public.support_messages x WHERE x.tenant_id = v_tenant AND x.id = p_id;
  IF FOUND THEN RETURN CASE WHEN m.ticket_id = p_ticket AND m.user_id = p_user THEN 'duplicate' ELSE 'conflict' END; END IF;
  IF (SELECT count(*) FROM public.support_messages x
       WHERE x.tenant_id = v_tenant AND x.user_id = p_user AND x.created_at > now() - interval '1 hour') >= 60 THEN
    RETURN 'limit';
  END IF;
  INSERT INTO public.support_messages (tenant_id, ticket_id, id, user_id, body) VALUES (v_tenant, p_ticket, p_id, p_user, btrim(p_body));
  UPDATE public.support_tickets t SET status = 'open', waiting_since = coalesce(t.waiting_since, now()), last_at = now()
   WHERE t.tenant_id = v_tenant AND t.id = p_ticket;
  -- Хариу хүлээж байхад нэмж бичсэн мессеж бүрд манайд и-мэйл явуулахгүй.
  IF v_status <> 'open' THEN
    INSERT INTO public.support_mails (tenant_id, ticket_id, kind) VALUES (v_tenant, p_ticket, 'inbox');
  END IF;
  RETURN 'ok';
END $$;
REVOKE EXECUTE ON FUNCTION app.open_support_ticket(uuid, uuid, text, text, boolean, text),
  app.post_support_message(uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.open_support_ticket(uuid, uuid, text, text, boolean, text),
  app.post_support_message(uuid, uuid, uuid, text) TO gps_app;

-- ---------- Манай ажилтан ----------
CREATE FUNCTION platform.need_ticket_staff(p_staff uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support', 'finance']) THEN
    RAISE EXCEPTION 'support_ticket: эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
END $$;

-- open: удаан хүлээсэн нь эхэнд, яаралтай нь бүгдээс түрүүнд. Бусад төлөв: сүүлд хөдөлсөн нь эхэнд.
CREATE FUNCTION platform.support_tickets(p_staff uuid, p_status text, p_tenant uuid, p_limit integer)
  RETURNS TABLE (id uuid, number bigint, tenant_id uuid, tenant_name text, tenant_status text, user_name text, user_email text, subject text,
                 category text, urgent boolean, status text, waiting_since timestamptz, created_at timestamptz, last_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM platform.need_ticket_staff(p_staff);
  RETURN QUERY
  SELECT s.id, s.number, s.tenant_id, t.name, t.status::text, u.display_name, u.email, s.subject, s.category, s.urgent, s.status,
         s.waiting_since, s.created_at, s.last_at
    FROM public.support_tickets s JOIN public.tenants t ON t.id = s.tenant_id
    JOIN public.users u ON u.tenant_id = s.tenant_id AND u.id = s.created_by
   WHERE (p_status IS NULL OR s.status = p_status) AND (p_tenant IS NULL OR s.tenant_id = p_tenant)
   ORDER BY s.status = 'open' DESC, s.status = 'open' AND s.urgent DESC, s.waiting_since, s.last_at DESC, s.id
   LIMIT least(greatest(p_limit, 1), 200);
END $$;

CREATE FUNCTION platform.support_ticket(p_staff uuid, p_id uuid)
  RETURNS TABLE (id uuid, number bigint, tenant_id uuid, tenant_name text, tenant_status text, user_name text, user_email text, subject text,
                 category text, urgent boolean, status text, waiting_since timestamptz, created_at timestamptz, last_at timestamptz, messages jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM platform.need_ticket_staff(p_staff);
  RETURN QUERY
  SELECT s.id, s.number, s.tenant_id, t.name, t.status::text, u.display_name, u.email, s.subject, s.category, s.urgent, s.status,
         s.waiting_since, s.created_at, s.last_at,
         (SELECT jsonb_agg(jsonb_build_object('id', m.id, 'staff', m.staff_id IS NOT NULL, 'author', coalesce(m.staff_name, a.display_name),
                   'internal', m.internal, 'body', m.body, 'at', m.created_at) ORDER BY m.created_at, m.id)
            FROM public.support_messages m LEFT JOIN public.users a ON a.tenant_id = m.tenant_id AND a.id = m.user_id
           WHERE m.tenant_id = s.tenant_id AND m.ticket_id = s.id)
    FROM public.support_tickets s JOIN public.tenants t ON t.id = s.tenant_id
    JOIN public.users u ON u.tenant_id = s.tenant_id AND u.id = s.created_by
   WHERE s.id = p_id;
END $$;

-- Хариу эсвэл дотоод тэмдэглэл. Хариу нь ээлжийг харилцагчид шилжүүлж, түүнд и-мэйл явуулна.
CREATE FUNCTION platform.reply_support_ticket(p_staff uuid, p_ticket uuid, p_id uuid, p_body text, p_internal boolean) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  s public.support_tickets%ROWTYPE;
  m record;
BEGIN
  PERFORM platform.need_ticket_staff(p_staff);
  SELECT * INTO s FROM public.support_tickets x WHERE x.id = p_ticket FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'support_ticket: олдсонгүй' USING ERRCODE = 'P0002'; END IF;
  SELECT x.ticket_id, x.staff_id INTO m FROM public.support_messages x WHERE x.tenant_id = s.tenant_id AND x.id = p_id;
  IF FOUND THEN RETURN CASE WHEN m.ticket_id = s.id AND m.staff_id = p_staff THEN 'duplicate' ELSE 'conflict' END; END IF;
  INSERT INTO public.support_messages (tenant_id, ticket_id, id, staff_id, staff_name, internal, body)
  SELECT s.tenant_id, s.id, p_id, f.id, f.display_name, p_internal, btrim(p_body) FROM platform.staff f WHERE f.id = p_staff;
  IF NOT p_internal THEN
    UPDATE public.support_tickets x SET status = 'answered', waiting_since = NULL, unread = true, last_at = now()
     WHERE x.tenant_id = s.tenant_id AND x.id = s.id;
    -- Илгээгээгүй байгаа мэдэгдэл бий бол нэг и-мэйл хангалттай.
    IF NOT EXISTS (SELECT 1 FROM public.support_mails q WHERE q.tenant_id = s.tenant_id AND q.ticket_id = s.id
                      AND q.kind = 'reply' AND q.state = 'pending' AND q.attempts = 0) THEN
      INSERT INTO public.support_mails (tenant_id, ticket_id, kind) VALUES (s.tenant_id, s.id, 'reply');
    END IF;
  END IF;
  PERFORM platform.audit(p_staff, CASE WHEN p_internal THEN 'support_ticket.note' ELSE 'support_ticket.reply' END, s.tenant_id,
                         'support_ticket', s.id::text, 'Хүсэлт №' || s.number, NULL, NULL);
  RETURN 'ok';
END $$;

CREATE FUNCTION platform.close_support_ticket(p_staff uuid, p_ticket uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  s public.support_tickets%ROWTYPE;
BEGIN
  PERFORM platform.need_ticket_staff(p_staff);
  SELECT * INTO s FROM public.support_tickets x WHERE x.id = p_ticket FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'support_ticket: олдсонгүй' USING ERRCODE = 'P0002'; END IF;
  IF s.status = 'closed' THEN RETURN; END IF;
  UPDATE public.support_tickets x SET status = 'closed', waiting_since = NULL WHERE x.tenant_id = s.tenant_id AND x.id = s.id;
  PERFORM platform.audit(p_staff, 'support_ticket.close', s.tenant_id, 'support_ticket', s.id::text, 'Хүсэлт №' || s.number,
                         jsonb_build_object('status', s.status), jsonb_build_object('status', 'closed'));
END $$;

-- ---------- И-мэйл (notify) ----------
-- p_inbox = false: дэмжлэгийн хайрцаг тохируулаагүй, манайд очих мэдэгдлийг алгасна.
CREATE FUNCTION app.claim_support_mails(p_limit integer, p_inbox boolean)
  RETURNS TABLE (tenant_id uuid, id uuid, attempt integer, kind text, ticket_id uuid, number bigint, subject text, category text, urgent boolean,
                 organization text, user_name text, email text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  UPDATE public.support_mails m SET state = 'skipped', due_at = NULL
    FROM public.support_tickets s JOIN public.users u ON u.tenant_id = s.tenant_id AND u.id = s.created_by
   WHERE m.state = 'pending' AND m.due_at <= now() AND s.tenant_id = m.tenant_id AND s.id = m.ticket_id
     -- Хариуг аль хэдийн уншсан, эсвэл и-мэйлгүй, хаагдсан хэрэглэгч.
     AND (CASE m.kind WHEN 'inbox' THEN NOT p_inbox ELSE NOT s.unread OR u.email IS NULL OR u.status <> 'active' END);
  RETURN QUERY
  WITH due AS (
    SELECT m.tenant_id, m.id FROM public.support_mails m WHERE m.state = 'pending' AND m.due_at <= now()
     ORDER BY m.due_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.support_mails m SET attempts = m.attempts + 1, due_at = now() + interval '2 minutes'
      FROM due d WHERE m.tenant_id = d.tenant_id AND m.id = d.id RETURNING m.*
  )
  SELECT m.tenant_id, m.id, m.attempts, m.kind, s.id, s.number, s.subject, s.category, s.urgent, t.name, u.display_name,
         CASE WHEN m.kind = 'reply' THEN u.email END
    FROM upd m JOIN public.support_tickets s ON s.tenant_id = m.tenant_id AND s.id = m.ticket_id
    JOIN public.tenants t ON t.id = m.tenant_id JOIN public.users u ON u.tenant_id = s.tenant_id AND u.id = s.created_by;
END $$;
CREATE FUNCTION app.finish_support_mail(p_tenant uuid, p_id uuid, p_attempt integer, p_ok boolean, p_permanent boolean, p_error text) RETURNS text
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH upd AS (
    UPDATE public.support_mails m
       SET state = CASE WHEN p_ok THEN 'sent' WHEN p_permanent OR m.attempts >= 6 THEN 'failed' ELSE 'pending' END,
           due_at = CASE WHEN NOT p_ok AND NOT p_permanent AND m.attempts < 6
                         THEN now() + least(interval '1 hour', interval '1 minute' * power(4, m.attempts - 1)) END,
           error = left(p_error, 100)
     WHERE m.tenant_id = p_tenant AND m.id = p_id AND m.state = 'pending' AND m.attempts = p_attempt RETURNING m.state
  ) SELECT coalesce((SELECT CASE state WHEN 'pending' THEN 'retry' ELSE state END FROM upd), 'stale')
$$;
CREATE FUNCTION app.support_mail_backlog() RETURNS TABLE (pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*), coalesce(greatest(extract(epoch FROM now() - min(m.due_at)), 0), 0)::double precision
    FROM public.support_mails m WHERE m.state = 'pending'
$$;

GRANT CREATE ON SCHEMA app, platform TO gps_platform_owner;
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['platform.need_ticket_staff(uuid)', 'platform.support_tickets(uuid, text, uuid, integer)',
    'platform.support_ticket(uuid, uuid)', 'platform.reply_support_ticket(uuid, uuid, uuid, text, boolean)',
    'platform.close_support_ticket(uuid, uuid)', 'app.claim_support_mails(integer, boolean)',
    'app.finish_support_mail(uuid, uuid, integer, boolean, boolean, text)', 'app.support_mail_backlog()'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_platform_owner', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA app, platform FROM gps_platform_owner;
SET LOCAL ROLE gps_platform_owner;
GRANT EXECUTE ON FUNCTION platform.support_tickets(uuid, text, uuid, integer), platform.support_ticket(uuid, uuid),
  platform.reply_support_ticket(uuid, uuid, uuid, text, boolean), platform.close_support_ticket(uuid, uuid) TO gps_platform;
GRANT EXECUTE ON FUNCTION app.claim_support_mails(integer, boolean),
  app.finish_support_mail(uuid, uuid, integer, boolean, boolean, text), app.support_mail_backlog() TO gps_notify;
RESET ROLE;

-- Гэрээ дуусахад хамт устана (хэрэглэгчээс өмнө).
DO $do$
DECLARE
  v_def text := pg_get_functiondef('app.tenant_purge_tables()'::regprocedure);
  v_old text := $q$'unit_template_units', $q$;
BEGIN
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'tenant_purge_tables: солих мөр яг нэг удаа олдсонгүй';
  END IF;
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(v_def, v_old, $q$'support_mails', 'support_messages', 'support_tickets', $q$ || v_old);
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;

-- migrate:down
DO $do$
BEGIN
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(pg_get_functiondef('app.tenant_purge_tables()'::regprocedure), $q$'support_mails', 'support_messages', 'support_tickets', $q$, '');
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;
DROP FUNCTION app.support_mail_backlog(), app.finish_support_mail(uuid, uuid, integer, boolean, boolean, text),
  app.claim_support_mails(integer, boolean), platform.close_support_ticket(uuid, uuid),
  platform.reply_support_ticket(uuid, uuid, uuid, text, boolean), platform.support_ticket(uuid, uuid),
  platform.support_tickets(uuid, text, uuid, integer), platform.need_ticket_staff(uuid),
  app.post_support_message(uuid, uuid, uuid, text), app.open_support_ticket(uuid, uuid, text, text, boolean, text);
DROP TABLE support_mails, support_messages, support_tickets;
DROP SEQUENCE support_ticket_number;
