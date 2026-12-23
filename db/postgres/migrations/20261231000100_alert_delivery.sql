-- Анхааруулгын хүргэлт (M02, ADR-0019 §7, 4-р PR): и-мэйл, Telegram, webhook, хэрэглэгчийн тохиргоо.
--
-- 1. user_notification_settings — хүн бүр өөрөө асаана (анхдагчаар унтраалттай): суваг, доод түвшин, чимээгүй цаг.
-- 2. webhooks — байгууллагын хүлээн авагч. Нууц түлхүүр нь апп-ын түлхүүрээр шифрлэгдсэн (санд ил утга байхгүй).
-- 3. alert_deliveries — хүргэлтийн дараалал ба бүртгэл. Мөрийг alerts-ийн trigger ижил transaction-д үүсгэнэ:
--    анхааруулга орсон бол хүргэлт нь ч орсон. alerts шиг сараар хуваасан, 13 сар.
-- 4. `notify` процесс зөвхөн доорх функцуудыг дуудна. Хүлээн авагчийн эрхийг авах мөчид дахин шалгана.
--
-- Role-ууд (NOLOGIN):
--   gps_notify        — notify процессын login үүний гишүүн, хүснэгтэд шууд эрхгүй.
--   gps_notify_writer — функцийн эзэн (SECURITY DEFINER); хэн ч энэ role-оор нэвтрэхгүй.

-- migrate:up
CREATE TABLE user_notification_settings (
  tenant_id                uuid NOT NULL REFERENCES tenants (id),
  user_id                  uuid NOT NULL,
  email_enabled            boolean NOT NULL DEFAULT false,
  telegram_enabled         boolean NOT NULL DEFAULT false,
  telegram_chat_id         bigint,
  telegram_name            text CHECK (length(telegram_name) BETWEEN 1 AND 100),
  -- Холбох нэг удаагийн кодын SHA-256: сангийн хуулбараас кодыг сэргээж болохгүй.
  telegram_code_hash       bytea CHECK (octet_length(telegram_code_hash) = 32),
  telegram_code_expires_at timestamptz,
  min_severity             text NOT NULL DEFAULT 'warning' CHECK (min_severity IN ('info', 'warning', 'critical')),
  -- Байгууллагын цагийн бүсээр. from > to бол шөнө дамжина.
  quiet_from               time,
  quiet_to                 time,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  CHECK (NOT telegram_enabled OR telegram_chat_id IS NOT NULL),
  CHECK ((telegram_code_hash IS NULL) = (telegram_code_expires_at IS NULL)),
  CHECK ((quiet_from IS NULL) = (quiet_to IS NULL) AND (quiet_from IS NULL OR quiet_from <> quiet_to))
);
CREATE UNIQUE INDEX user_notification_settings_code_key ON user_notification_settings (telegram_code_hash)
  WHERE telegram_code_hash IS NOT NULL;
CREATE INDEX user_notification_settings_chat_idx ON user_notification_settings (telegram_chat_id)
  WHERE telegram_chat_id IS NOT NULL;

CREATE TABLE webhooks (
  tenant_id            uuid NOT NULL REFERENCES tenants (id),
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  name                 text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  -- Хаягийн бүрэн шалгалт (HTTPS, дотоод IP) нь API ба илгээх үед.
  url                  text NOT NULL CHECK (length(url) <= 2000 AND url ~ '^https?://'),
  secret_encrypted     bytea NOT NULL CHECK (octet_length(secret_encrypted) BETWEEN 29 AND 512),
  enabled              boolean NOT NULL DEFAULT true,
  min_severity         text NOT NULL DEFAULT 'info' CHECK (min_severity IN ('info', 'warning', 'critical')),
  include_location     boolean NOT NULL DEFAULT false,
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  -- Circuit breaker: дараалсан алдаа, хэдий хүртэл завсарлах.
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  failing_since        timestamptz,
  blocked_until        timestamptz,
  -- 3 хоног дараалан унасан тул систем зогсоосон.
  auto_disabled_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by)
);

CREATE TABLE alert_deliveries (
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  -- Хуваалтын түлхүүр. Анхааруулгагүй мөрөнд (туршилт) — үүссэн цаг.
  alert_started_at timestamptz NOT NULL,
  alert_id         uuid,
  channel          text NOT NULL CHECK (channel IN ('email', 'telegram', 'webhook')),
  event            text NOT NULL CHECK (event IN ('triggered', 'resolved', 'test', 'webhook_disabled')),
  user_id          uuid,
  webhook_id       uuid,
  -- SOS: нэгтгэх, чимээгүй цаг хамаарахгүй.
  urgent           boolean NOT NULL DEFAULT false,
  -- Үндсэн суваг бүтэлгүйтсэн тул нөөцөөр.
  fallback         boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  -- Нэг илгээлт (нэгтгэсэн бол олон мөр нэг message_id-тай).
  message_id       uuid,
  claimed_at       timestamptz,
  lease_until      timestamptz,
  finished_at      timestamptz,
  response_code    integer,
  duration_ms      integer,
  error            text CHECK (length(error) <= 300),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id, alert_started_at),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, webhook_id) REFERENCES webhooks (tenant_id, id) ON DELETE CASCADE,
  CHECK (CASE WHEN channel = 'webhook' THEN webhook_id IS NOT NULL AND user_id IS NULL ELSE user_id IS NOT NULL END),
  CHECK ((event IN ('triggered', 'resolved')) = (alert_id IS NOT NULL))
) PARTITION BY RANGE (alert_started_at);
CREATE INDEX alert_deliveries_due_idx ON alert_deliveries (channel, next_attempt_at) WHERE status = 'pending';
CREATE INDEX alert_deliveries_expiry_idx ON alert_deliveries (channel, expires_at) WHERE status = 'pending';
-- Нэг webhook-ийн дараалал: хэдэн арван мянган мөр хуримтлагдсан ч авалт хурдан.
CREATE INDEX alert_deliveries_hook_due_idx ON alert_deliveries (tenant_id, webhook_id, next_attempt_at)
  WHERE status = 'pending' AND channel = 'webhook';
CREATE INDEX alert_deliveries_hook_lease_idx ON alert_deliveries (tenant_id, webhook_id)
  WHERE status = 'pending' AND channel = 'webhook' AND lease_until IS NOT NULL;
CREATE INDEX alert_deliveries_hook_test_idx ON alert_deliveries (tenant_id, webhook_id)
  WHERE status = 'pending' AND channel = 'webhook' AND event = 'test';
CREATE INDEX alert_deliveries_message_idx ON alert_deliveries (message_id) WHERE status = 'pending';
CREATE INDEX alert_deliveries_alert_idx ON alert_deliveries (tenant_id, alert_id);
CREATE INDEX alert_deliveries_webhook_idx ON alert_deliveries (tenant_id, webhook_id, created_at DESC)
  WHERE webhook_id IS NOT NULL;
CREATE INDEX alert_deliveries_user_idx ON alert_deliveries (tenant_id, user_id, claimed_at DESC)
  WHERE user_id IS NOT NULL;

ALTER TABLE user_notification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_notification_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_notification_settings TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhooks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON webhooks TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE alert_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON alert_deliveries TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

GRANT SELECT, INSERT, UPDATE ON user_notification_settings TO gps_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON webhooks TO gps_app;
-- API: зөвхөн туршилтын мөр нэмэх, webhook-ийг дахин илгээх. Анхааруулгын мөрийг trigger үүсгэнэ.
GRANT SELECT, INSERT (tenant_id, alert_started_at, channel, event, user_id, webhook_id, expires_at),
  UPDATE (status, attempts, next_attempt_at, expires_at, finished_at, error, response_code, duration_ms)
  ON alert_deliveries TO gps_app;

-- 20261229000100-ийн функц + alert_deliveries.
CREATE OR REPLACE FUNCTION app.maintain_alert_partitions() RETURNS integer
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
  FOREACH base IN ARRAY ARRAY['alerts', 'alert_actions', 'alert_deliveries'] LOOP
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
DECLARE
  r text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_notify') THEN
    CREATE ROLE gps_notify NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_notify_writer') THEN
    CREATE ROLE gps_notify_writer NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  FOREACH r IN ARRAY ARRAY['gps_notify_writer', 'gps_alert_writer'] LOOP
    IF NOT pg_has_role(current_user, r, 'SET') THEN
      EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', r, current_user);
    END IF;
  END LOOP;
END
$$;
GRANT USAGE ON SCHEMA app TO gps_notify, gps_notify_writer;

-- ---------- Мөр үүсгэх: alerts-ийн trigger ----------
CREATE POLICY alert_writer_read ON user_notification_settings FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON webhooks FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON tenants FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON alert_rule_versions FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_insert ON alert_deliveries FOR INSERT TO gps_alert_writer WITH CHECK (true);
GRANT SELECT (tenant_id, user_id, email_enabled, telegram_enabled, min_severity, quiet_from, quiet_to)
  ON user_notification_settings TO gps_alert_writer;
GRANT SELECT (tenant_id, id, enabled, min_severity) ON webhooks TO gps_alert_writer;
GRANT SELECT (id, status, timezone) ON tenants TO gps_alert_writer;
GRANT SELECT (tenant_id, rule_id, version, rule) ON alert_rule_versions TO gps_alert_writer;
GRANT INSERT ON alert_deliveries TO gps_alert_writer;

CREATE FUNCTION app.tg_alert_deliveries() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  levels   CONSTANT text[] := ARRAY['info', 'warning', 'critical'];
  v_level  integer := array_position(levels, NEW.severity);
  v_events text[];
  v_urgent boolean;
  v_zone   text;
BEGIN
  SELECT t.timezone INTO v_zone FROM public.tenants t WHERE t.id = NEW.tenant_id AND t.status = 'active';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_urgent := EXISTS (SELECT 1 FROM public.alert_rule_versions v
                       WHERE v.tenant_id = NEW.tenant_id AND v.rule_id = NEW.rule_id AND v.version = NEW.rule_version
                         AND v.rule @> '{"conditions": [{"type": "sos"}]}');
  v_events := CASE WHEN TG_OP = 'UPDATE' THEN ARRAY['resolved']
                   WHEN NEW.ended_at IS NULL THEN ARRAY['triggered']
                   ELSE ARRAY['triggered', 'resolved'] END;

  -- Webhook нь систем: хоцорсныг `late`-ээр ялгаж бүгдийг авна.
  INSERT INTO public.alert_deliveries (tenant_id, alert_id, alert_started_at, channel, event, webhook_id, urgent, expires_at)
  SELECT NEW.tenant_id, NEW.id, NEW.started_at, 'webhook', e.event, w.id, v_urgent, now() + interval '24 hours'
    FROM public.webhooks w CROSS JOIN unnest(v_events) WITH ORDINALITY e (event, n)
   WHERE w.tenant_id = NEW.tenant_id AND w.enabled AND array_position(levels, w.min_severity) <= v_level
   ORDER BY w.id, e.n;

  -- Хүн: зөвхөн эхэлсэн, шинэ мэдээ. Хоцорсон (хар хайрцаг) болон процесс зогссоны дараа нөхөгдсөн нь төвд л орно.
  IF TG_OP = 'UPDATE' OR NEW.late OR (NOT v_urgent AND NEW.fired_at < now() - interval '1 hour')
     OR NOT EXISTS (SELECT 1 FROM public.user_notification_settings s
                     WHERE s.tenant_id = NEW.tenant_id AND (s.email_enabled OR s.telegram_enabled)) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.alert_deliveries (tenant_id, alert_id, alert_started_at, channel, event, user_id, urgent, expires_at,
                                       status, error, finished_at)
  SELECT NEW.tenant_id, NEW.id, NEW.started_at, c.channel, 'triggered', s.user_id, v_urgent,
         now() + interval '1 hour',
         CASE WHEN q.quiet THEN 'skipped' ELSE 'pending' END,
         CASE WHEN q.quiet THEN 'quiet_hours' END,
         CASE WHEN q.quiet THEN now() END
    FROM app.alert_recipients(NEW.tenant_id, NEW.unit_id) r
    JOIN public.user_notification_settings s ON s.tenant_id = NEW.tenant_id AND s.user_id = ANY (r.user_ids)
    CROSS JOIN LATERAL (VALUES ('email', s.email_enabled), ('telegram', s.telegram_enabled)) c (channel, enabled)
    CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE v_zone)::time AS local) l
    CROSS JOIN LATERAL (
      SELECT NOT v_urgent AND s.quiet_from IS NOT NULL
             AND CASE WHEN s.quiet_from < s.quiet_to THEN l.local >= s.quiet_from AND l.local < s.quiet_to
                      ELSE l.local >= s.quiet_from OR l.local < s.quiet_to END AS quiet) q
   WHERE c.enabled AND (v_urgent OR array_position(levels, s.min_severity) <= v_level);
  RETURN NULL;
END $$;
CREATE TRIGGER alerts_deliveries_ins AFTER INSERT ON alerts
  FOR EACH ROW EXECUTE FUNCTION app.tg_alert_deliveries();
CREATE TRIGGER alerts_deliveries_end AFTER UPDATE ON alerts
  FOR EACH ROW WHEN (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL) EXECUTE FUNCTION app.tg_alert_deliveries();

-- ---------- notify процесс ----------
CREATE POLICY notify_writer_all ON user_notification_settings TO gps_notify_writer USING (true) WITH CHECK (true);
CREATE POLICY notify_writer_all ON webhooks TO gps_notify_writer USING (true) WITH CHECK (true);
CREATE POLICY notify_writer_all ON alert_deliveries TO gps_notify_writer USING (true) WITH CHECK (true);
CREATE POLICY notify_writer_read ON tenants FOR SELECT TO gps_notify_writer USING (true);
CREATE POLICY notify_writer_read ON users FOR SELECT TO gps_notify_writer USING (true);
CREATE POLICY notify_writer_read ON units FOR SELECT TO gps_notify_writer USING (true);
CREATE POLICY notify_writer_read ON alerts FOR SELECT TO gps_notify_writer USING (true);
GRANT SELECT, UPDATE ON user_notification_settings, webhooks TO gps_notify_writer;
GRANT SELECT, INSERT, UPDATE ON alert_deliveries TO gps_notify_writer;
GRANT SELECT (id, name, status, timezone) ON tenants TO gps_notify_writer;
GRANT SELECT (tenant_id, id, email, display_name, status) ON users TO gps_notify_writer;
GRANT SELECT (tenant_id, id, name, plate_number) ON units TO gps_notify_writer;
GRANT SELECT ON alerts TO gps_notify_writer;
GRANT EXECUTE ON FUNCTION app.alert_recipients(uuid, uuid) TO gps_notify_writer;

-- Илгээх мессежүүдийг авч 2 минут түрээслэнэ: процесс унавал дахин авагдана (дор хаяж нэг удаа).
-- Хүнд: минутад 5 мессеж; илүү бол нэг нэгтгэсэн мессеж, түүнээс ч илүү бол минут хүлээнэ. SOS үргэлж тусдаа, шууд.
-- Webhook: нэгэнд зэрэг 4-өөс илүүгүй (удаан нэг нь бусдыг саатуулахгүй), дараалсан алдаатай бол завсарлаж нэгээр турших.
CREATE FUNCTION app.claim_notifications(p_channel text, p_limit integer)
  RETURNS TABLE (message_id uuid, tenant_id uuid, event text, urgent boolean, total integer, target jsonb, items jsonb)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  per_minute CONSTANT integer := 5;
  per_hook   CONSTANT integer := 4;
  trip       CONSTANT integer := 5;
  g        record;
  v_ids    uuid[] := '{}';
  v_new    uuid[];
  v_due    integer;
  v_recent integer;
  v_oldest timestamptz;
  v_single uuid;
BEGIN
  -- Хязгаарыг олон процесс зэрэг тооцохгүй. Илгээлт өөрөө энэ түгжээний гадна.
  PERFORM pg_advisory_xact_lock(hashtextextended('app.claim_notifications:' || p_channel, 0));
  UPDATE public.alert_deliveries d SET status = 'failed', error = 'expired', finished_at = now()
   WHERE d.status = 'pending' AND d.channel = p_channel AND d.expires_at <= now()
     AND (d.lease_until IS NULL OR d.lease_until <= now());

  IF p_channel = 'webhook' THEN
    FOR g IN
      SELECT w.tenant_id, w.id, x.test, w.enabled AND (w.blocked_until IS NULL OR w.blocked_until <= now()) AS open,
             CASE WHEN w.consecutive_failures >= trip THEN 1 ELSE per_hook END
             - (SELECT count(*)::integer FROM public.alert_deliveries b
                 WHERE b.status = 'pending' AND b.channel = 'webhook' AND b.tenant_id = w.tenant_id
                   AND b.webhook_id = w.id AND b.lease_until IS NOT NULL AND b.lease_until > now()) AS free
        FROM public.webhooks w
        JOIN public.tenants t ON t.id = w.tenant_id AND t.status = 'active'
        CROSS JOIN LATERAL (
          SELECT EXISTS (SELECT 1 FROM public.alert_deliveries e
                          WHERE e.status = 'pending' AND e.channel = 'webhook' AND e.event = 'test'
                            AND e.tenant_id = w.tenant_id AND e.webhook_id = w.id AND e.next_attempt_at <= now()) AS test,
                 (SELECT min(d.next_attempt_at) FROM public.alert_deliveries d
                   WHERE d.status = 'pending' AND d.channel = 'webhook'
                     AND d.tenant_id = w.tenant_id AND d.webhook_id = w.id) AS since) x
       WHERE x.since <= now()
       ORDER BY x.since
    LOOP
      EXIT WHEN cardinality(v_ids) >= p_limit;
      CONTINUE WHEN g.free <= 0 OR NOT (g.open OR g.test);
      WITH pick AS (
        SELECT d.tenant_id, d.id, d.alert_started_at FROM public.alert_deliveries d
         WHERE d.status = 'pending' AND d.channel = 'webhook' AND d.next_attempt_at <= now()
           AND d.tenant_id = g.tenant_id AND d.webhook_id = g.id
           AND (g.open AND NOT g.test OR d.event = 'test')
         ORDER BY d.next_attempt_at
         LIMIT least(g.free, p_limit - cardinality(v_ids))
      ), upd AS (
        UPDATE public.alert_deliveries d
           SET message_id = gen_random_uuid(), attempts = d.attempts + 1, claimed_at = now(),
               lease_until = now() + interval '2 minutes', next_attempt_at = now() + interval '2 minutes'
          FROM pick p
         WHERE d.tenant_id = p.tenant_id AND d.id = p.id AND d.alert_started_at = p.alert_started_at
        RETURNING d.message_id
      ) SELECT coalesce(array_agg(u.message_id), '{}') INTO v_new FROM upd u;
      v_ids := v_ids || v_new;
    END LOOP;
  ELSE
    FOR g IN
      SELECT d.tenant_id, d.user_id FROM public.alert_deliveries d
       WHERE d.status = 'pending' AND d.channel = p_channel AND d.next_attempt_at <= now()
       GROUP BY 1, 2 ORDER BY bool_or(d.urgent) DESC, min(d.next_attempt_at) LIMIT p_limit
    LOOP
      -- Үүссэнээс хойш эрх нь хасагдсан, идэвхгүй болсон эсвэл сувгаа унтраасан.
      UPDATE public.alert_deliveries d
         SET status = 'skipped', finished_at = now(), lease_until = NULL,
             error = CASE WHEN x.allowed THEN 'channel_off' ELSE 'no_access' END
        FROM (SELECT e.id, e.alert_started_at,
                     EXISTS (SELECT 1 FROM public.users u JOIN public.tenants t ON t.id = u.tenant_id
                              WHERE u.tenant_id = e.tenant_id AND u.id = e.user_id AND u.status = 'active'
                                AND t.status = 'active')
                     AND (e.alert_id IS NULL
                          OR EXISTS (SELECT 1 FROM public.alerts a, app.alert_recipients(a.tenant_id, a.unit_id) r
                                      WHERE a.tenant_id = e.tenant_id AND a.id = e.alert_id
                                        AND a.started_at = e.alert_started_at AND e.user_id = ANY (r.user_ids))) AS allowed,
                     CASE p_channel WHEN 'email' THEN e.event <> 'triggered' OR e.fallback OR coalesce(s.email_enabled, false)
                                    ELSE s.telegram_chat_id IS NOT NULL
                                         AND (e.event <> 'triggered' OR e.fallback OR s.telegram_enabled) END AS reachable
                FROM public.alert_deliveries e
                LEFT JOIN public.user_notification_settings s ON s.tenant_id = e.tenant_id AND s.user_id = e.user_id
               WHERE e.status = 'pending' AND e.channel = p_channel AND e.next_attempt_at <= now()
                 AND e.tenant_id = g.tenant_id AND e.user_id = g.user_id) x
       WHERE d.tenant_id = g.tenant_id AND d.id = x.id AND d.alert_started_at = x.alert_started_at
         AND NOT (x.allowed AND x.reachable IS TRUE);

      SELECT count(*) INTO v_due FROM public.alert_deliveries d
       WHERE d.status = 'pending' AND d.channel = p_channel AND d.next_attempt_at <= now()
         AND d.tenant_id = g.tenant_id AND d.user_id = g.user_id AND NOT d.urgent AND d.event = 'triggered';
      SELECT count(DISTINCT d.message_id), min(d.claimed_at) INTO v_recent, v_oldest FROM public.alert_deliveries d
       WHERE d.tenant_id = g.tenant_id AND d.user_id = g.user_id AND d.channel = p_channel
         AND d.claimed_at > now() - interval '1 minute' AND NOT d.urgent AND d.event = 'triggered';
      v_single := CASE WHEN v_due > per_minute - v_recent THEN gen_random_uuid() END;
      IF v_recent >= per_minute THEN
        UPDATE public.alert_deliveries d SET next_attempt_at = v_oldest + interval '1 minute'
         WHERE d.status = 'pending' AND d.channel = p_channel AND d.next_attempt_at <= now()
           AND d.tenant_id = g.tenant_id AND d.user_id = g.user_id AND NOT d.urgent AND d.event = 'triggered';
      END IF;
      WITH upd AS (
        UPDATE public.alert_deliveries d
           SET message_id = CASE WHEN d.urgent OR d.event <> 'triggered' OR v_single IS NULL THEN gen_random_uuid()
                                 ELSE v_single END,
               attempts = d.attempts + 1, claimed_at = now(),
               lease_until = now() + interval '2 minutes', next_attempt_at = now() + interval '2 minutes'
         WHERE d.status = 'pending' AND d.channel = p_channel AND d.next_attempt_at <= now()
           AND d.tenant_id = g.tenant_id AND d.user_id = g.user_id
        RETURNING d.message_id
      ) SELECT coalesce(array_agg(DISTINCT u.message_id), '{}') INTO v_new FROM upd u;
      v_ids := v_ids || v_new;
    END LOOP;
  END IF;

  RETURN QUERY
  WITH m AS (
    SELECT d.*, count(*) OVER w AS n, row_number() OVER (w ORDER BY d.created_at DESC, d.id) AS k
      FROM public.alert_deliveries d WHERE d.status = 'pending' AND d.message_id = ANY (v_ids)
    WINDOW w AS (PARTITION BY d.message_id)
  )
  SELECT m.message_id, m.tenant_id, min(m.event), bool_or(m.urgent), max(m.n)::integer,
         (SELECT CASE p_channel
                   WHEN 'webhook' THEN jsonb_build_object('url', w.url, 'secret', encode(w.secret_encrypted, 'base64'),
                                                          'include_location', w.include_location)
                   ELSE jsonb_build_object('email', u.email, 'name', u.display_name, 'chat_id', s.telegram_chat_id::text)
                 END || jsonb_build_object('timezone', t.timezone, 'webhook_id', w.id, 'webhook_name', w.name)
            FROM public.tenants t
            LEFT JOIN public.users u ON u.tenant_id = t.id AND u.id = min(m.user_id::text)::uuid
            LEFT JOIN public.user_notification_settings s ON s.tenant_id = t.id AND s.user_id = u.id
            LEFT JOIN public.webhooks w ON w.tenant_id = t.id AND w.id = min(m.webhook_id::text)::uuid
           WHERE t.id = m.tenant_id),
         jsonb_agg(jsonb_build_object(
             'delivery_id', m.id, 'created_at', m.created_at,
             'sequence', floor(extract(epoch FROM m.created_at) * 1000000)::bigint, 'alert_id', a.id, 'rule_id', a.rule_id,
             'rule_name', a.rule_name, 'severity', a.severity, 'unit_id', a.unit_id, 'unit_name', un.name,
             'plate_number', un.plate_number, 'started_at', a.started_at, 'fired_at', a.fired_at, 'ended_at', a.ended_at,
             'max_speed_kmh', a.max_speed_kmh, 'late', a.late, 'latitude', a.latitude, 'longitude', a.longitude)
           ORDER BY m.k)
    FROM m
    LEFT JOIN public.alerts a ON a.tenant_id = m.tenant_id AND a.id = m.alert_id AND a.started_at = m.alert_started_at
    LEFT JOIN public.units un ON un.tenant_id = a.tenant_id AND un.id = a.unit_id
   WHERE m.k <= 10
   GROUP BY m.message_id, m.tenant_id;
END $$;

-- Үр дүн. Буцаах: 'sent', 'retry', 'failed', 'stale' (түрээс дууссан, өөр процесс авсан).
-- Завсар: 10 с, 40 с, 160 с, 640 с … 1 цаг хүртэл. Хүний суваг 5 оролдлого, webhook 24 цаг, туршилт нэг удаа.
CREATE FUNCTION app.finish_notification(p_message uuid, p_ok boolean, p_permanent boolean, p_error text, p_code integer,
                                        p_ms integer, p_retry_after integer) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  f          record;
  v_failures integer;
  v_failed   integer;
  v_off      boolean;
  v_owner    uuid;
BEGIN
  PERFORM 1 FROM public.alert_deliveries d WHERE d.message_id = p_message AND d.status = 'pending' FOR UPDATE;
  SELECT d.tenant_id, d.channel, d.event, d.user_id, d.webhook_id INTO f
    FROM public.alert_deliveries d WHERE d.message_id = p_message AND d.status = 'pending' LIMIT 1;
  IF NOT FOUND THEN
    RETURN 'stale';
  END IF;

  IF p_ok THEN
    UPDATE public.alert_deliveries d
       SET status = 'sent', finished_at = now(), lease_until = NULL, error = NULL, response_code = p_code, duration_ms = p_ms
     WHERE d.message_id = p_message AND d.status = 'pending';
    IF f.webhook_id IS NOT NULL AND f.channel = 'webhook' THEN
      UPDATE public.webhooks w SET consecutive_failures = 0, failing_since = NULL, blocked_until = NULL
       WHERE w.tenant_id = f.tenant_id AND w.id = f.webhook_id AND w.consecutive_failures > 0;
    END IF;
    RETURN 'sent';
  END IF;

  -- Хүлээн авагч «түр хүлээ» гэсэн: оролдлогод тооцохгүй.
  IF p_retry_after IS NOT NULL AND f.event <> 'test' THEN
    UPDATE public.alert_deliveries d
       SET attempts = greatest(d.attempts - 1, 0), lease_until = NULL, error = left(p_error, 300), response_code = p_code,
           next_attempt_at = now() + make_interval(secs => least(greatest(p_retry_after, 1), 3600))
     WHERE d.message_id = p_message AND d.status = 'pending';
    RETURN 'retry';
  END IF;

  WITH upd AS (
    UPDATE public.alert_deliveries d
       SET status = CASE WHEN x.final THEN 'failed' ELSE 'pending' END,
           finished_at = CASE WHEN x.final THEN now() END,
           next_attempt_at = now() + x.delay, lease_until = NULL,
           error = left(p_error, 300), response_code = p_code, duration_ms = p_ms
      FROM (SELECT e.id, e.alert_started_at, b.delay,
                   p_permanent OR e.event = 'test' OR (e.channel <> 'webhook' AND e.attempts >= 5)
                   OR now() + b.delay >= e.expires_at AS final
              FROM public.alert_deliveries e
              CROSS JOIN LATERAL (SELECT least(interval '1 hour',
                                               interval '10 seconds' * power(4, least(greatest(e.attempts, 1), 8) - 1)) AS delay) b
             WHERE e.message_id = p_message AND e.status = 'pending') x
     WHERE d.tenant_id = f.tenant_id AND d.id = x.id AND d.alert_started_at = x.alert_started_at
    RETURNING d.*
  ), spare AS (
    -- Нөөц суваг: Telegram → и-мэйл, и-мэйл → Telegram (холбосон бол). Нэг л удаа, давхардуулахгүй.
    INSERT INTO public.alert_deliveries (tenant_id, alert_id, alert_started_at, channel, event, user_id, urgent, fallback,
                                         expires_at)
    SELECT u.tenant_id, u.alert_id, u.alert_started_at, o.channel, 'triggered', u.user_id, u.urgent, true,
           now() + interval '1 hour'
      FROM upd u
      CROSS JOIN LATERAL (SELECT CASE u.channel WHEN 'telegram' THEN 'email' ELSE 'telegram' END AS channel) o
     WHERE u.status = 'failed' AND u.event = 'triggered' AND u.user_id IS NOT NULL AND NOT u.fallback
       AND (o.channel = 'email'
            OR EXISTS (SELECT 1 FROM public.user_notification_settings s
                        WHERE s.tenant_id = u.tenant_id AND s.user_id = u.user_id AND s.telegram_chat_id IS NOT NULL))
       AND NOT EXISTS (SELECT 1 FROM public.alert_deliveries z
                        WHERE z.tenant_id = u.tenant_id AND z.alert_id = u.alert_id AND z.user_id = u.user_id
                          AND z.channel = o.channel)
    RETURNING 1
  ) SELECT count(*) FILTER (WHERE status = 'failed') INTO v_failed FROM upd;

  IF f.channel = 'telegram' AND p_error = 'telegram_blocked' THEN
    UPDATE public.user_notification_settings s
       SET telegram_enabled = false, telegram_chat_id = NULL, telegram_name = NULL, updated_at = now()
     WHERE s.tenant_id = f.tenant_id AND s.user_id = f.user_id;
  END IF;

  IF f.channel = 'webhook' AND f.event <> 'test' THEN
    UPDATE public.webhooks w
       SET consecutive_failures = w.consecutive_failures + 1, failing_since = coalesce(w.failing_since, now()),
           blocked_until = CASE WHEN w.consecutive_failures + 1 >= 5
             THEN now() + least(interval '15 minutes',
                                interval '30 seconds' * power(2, least(w.consecutive_failures - 4, 10))) END,
           enabled = w.enabled AND NOT (w.failing_since < now() - interval '3 days') IS TRUE,
           auto_disabled_at = CASE WHEN w.enabled AND w.failing_since < now() - interval '3 days' THEN now()
                                   ELSE w.auto_disabled_at END
     WHERE w.tenant_id = f.tenant_id AND w.id = f.webhook_id
    RETURNING w.consecutive_failures, w.auto_disabled_at = now(), w.created_by INTO v_failures, v_off, v_owner;
    IF v_off AND v_owner IS NOT NULL THEN
      INSERT INTO public.alert_deliveries (tenant_id, alert_started_at, channel, event, user_id, webhook_id, expires_at)
      VALUES (f.tenant_id, now(), 'email', 'webhook_disabled', v_owner, f.webhook_id, now() + interval '24 hours');
    END IF;
  END IF;
  RETURN CASE WHEN v_failed > 0 THEN 'failed' ELSE 'retry' END;
END $$;

-- Telegram bot-д ирсэн `/start <код>`. Буцаах: байгууллагын нэр; код буруу, хугацаа дууссан бол NULL.
CREATE FUNCTION app.link_telegram(p_code_hash bytea, p_chat bigint, p_name text) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_tenant uuid;
BEGIN
  UPDATE public.user_notification_settings s
     SET telegram_chat_id = p_chat, telegram_name = nullif(left(p_name, 100), ''), telegram_enabled = true,
         telegram_code_hash = NULL, telegram_code_expires_at = NULL, updated_at = now()
   WHERE s.telegram_code_hash = p_code_hash AND s.telegram_code_expires_at > now()
     AND EXISTS (SELECT 1 FROM public.users u WHERE u.tenant_id = s.tenant_id AND u.id = s.user_id AND u.status = 'active')
  RETURNING s.tenant_id INTO v_tenant;
  RETURN (SELECT t.name FROM public.tenants t WHERE t.id = v_tenant);
END $$;

-- `/stop`: энэ чатын бүх холбоосыг салгана. Буцаах: тоо.
CREATE FUNCTION app.unlink_telegram(p_chat bigint) RETURNS integer
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  WITH upd AS (
    UPDATE public.user_notification_settings
       SET telegram_enabled = false, telegram_chat_id = NULL, telegram_name = NULL, updated_at = now()
     WHERE telegram_chat_id = p_chat RETURNING 1
  ) SELECT count(*)::integer FROM upd
$$;

-- Хяналт: дараалалд буй тоо, хамгийн удаан хүлээсэн нь (секунд).
CREATE FUNCTION app.notification_backlog() RETURNS TABLE (channel text, pending bigint, oldest_s double precision)
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT c.channel, count(d.id),
         coalesce(max(extract(epoch FROM now() - d.next_attempt_at)) FILTER (WHERE d.next_attempt_at <= now()), 0)
    FROM unnest(ARRAY['email', 'telegram', 'webhook']) c (channel)
    LEFT JOIN public.alert_deliveries d ON d.channel = c.channel AND d.status = 'pending'
   GROUP BY c.channel
$$;

-- Функцийн шинэ эзэн schema-д CREATE эрхтэй байхыг PostgreSQL шаарддаг: түр олгоод буцаана.
GRANT CREATE ON SCHEMA app TO gps_alert_writer, gps_notify_writer;
ALTER FUNCTION app.tg_alert_deliveries() OWNER TO gps_alert_writer;
ALTER FUNCTION app.claim_notifications(text, integer) OWNER TO gps_notify_writer;
ALTER FUNCTION app.finish_notification(uuid, boolean, boolean, text, integer, integer, integer) OWNER TO gps_notify_writer;
ALTER FUNCTION app.link_telegram(bytea, bigint, text) OWNER TO gps_notify_writer;
ALTER FUNCTION app.unlink_telegram(bigint) OWNER TO gps_notify_writer;
ALTER FUNCTION app.notification_backlog() OWNER TO gps_notify_writer;
REVOKE CREATE ON SCHEMA app FROM gps_alert_writer, gps_notify_writer;

SET LOCAL ROLE gps_alert_writer;
REVOKE EXECUTE ON FUNCTION app.tg_alert_deliveries() FROM PUBLIC;
SET LOCAL ROLE gps_notify_writer;
REVOKE EXECUTE ON FUNCTION
  app.claim_notifications(text, integer),
  app.finish_notification(uuid, boolean, boolean, text, integer, integer, integer),
  app.link_telegram(bytea, bigint, text), app.unlink_telegram(bigint), app.notification_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.claim_notifications(text, integer),
  app.finish_notification(uuid, boolean, boolean, text, integer, integer, integer),
  app.link_telegram(bytea, bigint, text), app.unlink_telegram(bigint), app.notification_backlog() TO gps_notify;
RESET ROLE;

-- migrate:down
DROP TRIGGER alerts_deliveries_end ON alerts;
DROP TRIGGER alerts_deliveries_ins ON alerts;
DROP FUNCTION app.tg_alert_deliveries();
DROP FUNCTION app.notification_backlog();
DROP FUNCTION app.unlink_telegram(bigint);
DROP FUNCTION app.link_telegram(bytea, bigint, text);
DROP FUNCTION app.finish_notification(uuid, boolean, boolean, text, integer, integer, integer);
DROP FUNCTION app.claim_notifications(text, integer);
DROP TABLE alert_deliveries;
DROP TABLE webhooks;
DROP TABLE user_notification_settings;
DROP POLICY alert_writer_read ON tenants;
DROP POLICY alert_writer_read ON alert_rule_versions;
REVOKE ALL (id, status, timezone) ON tenants FROM gps_alert_writer;
REVOKE ALL (tenant_id, rule_id, version, rule) ON alert_rule_versions FROM gps_alert_writer;
DROP POLICY notify_writer_read ON tenants;
DROP POLICY notify_writer_read ON users;
DROP POLICY notify_writer_read ON units;
DROP POLICY notify_writer_read ON alerts;
REVOKE ALL (id, name, status, timezone) ON tenants FROM gps_notify_writer;
REVOKE ALL (tenant_id, id, email, display_name, status) ON users FROM gps_notify_writer;
REVOKE ALL (tenant_id, id, name, plate_number) ON units FROM gps_notify_writer;
REVOKE ALL ON alerts FROM gps_notify_writer;
REVOKE EXECUTE ON FUNCTION app.alert_recipients(uuid, uuid) FROM gps_notify_writer;
REVOKE USAGE ON SCHEMA app FROM gps_notify, gps_notify_writer;
DROP ROLE IF EXISTS gps_notify;
DROP ROLE IF EXISTS gps_notify_writer;
CREATE OR REPLACE FUNCTION app.maintain_alert_partitions() RETURNS integer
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
