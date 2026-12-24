-- Анхааруулгын push: Nomada хаалттай байхад ч хэрэглэгчийн хөтөчид хүрнэ (M02, ADR-0019 §7).
--
-- 1. user_push_devices — хөтчийн өгсөн хаяг, шифрлэх түлхүүр. Мөр байвал суваг асаалттай: тусдаа тохиргоо байхгүй.
-- 2. alert_deliveries-д `push` суваг. Нэг хүнд нэг мөр; notify процесс бүх төхөөрөмж рүү нь зэрэг илгээнэ. Түвшин,
--    чимээгүй цаг, минутын нэгтгэл, эрхийн шалгалт и-мэйл, Telegram-тай ижил. Хүрээгүй бол и-мэйлээр.
-- 3. Функцууд 20270131000100-ын хуулбар, push нэмсэн.

-- migrate:up
CREATE TABLE user_push_devices (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL,
  endpoint   text NOT NULL CHECK (endpoint ~ '^https?://' AND length(endpoint) <= 1000),
  p256dh     bytea NOT NULL CHECK (length(p256dh) = 65),
  auth       bytea NOT NULL CHECK (length(auth) = 16),
  created_at timestamptz NOT NULL DEFAULT now(),
  seen_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, endpoint),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX user_push_devices_user_idx ON user_push_devices (tenant_id, user_id, seen_at DESC);
ALTER TABLE user_push_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_push_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_push_devices TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON user_push_devices TO gps_app;
CREATE POLICY alert_writer_read ON user_push_devices FOR SELECT TO gps_alert_writer USING (true);
GRANT SELECT (tenant_id, user_id) ON user_push_devices TO gps_alert_writer;
CREATE POLICY notify_writer_all ON user_push_devices TO gps_notify_writer USING (true) WITH CHECK (true);
GRANT SELECT, DELETE ON user_push_devices TO gps_notify_writer;

ALTER TABLE alert_deliveries DROP CONSTRAINT alert_deliveries_channel_check;
ALTER TABLE alert_deliveries ADD CONSTRAINT alert_deliveries_channel_check
  CHECK (channel IN ('email', 'telegram', 'webhook', 'push'));

CREATE OR REPLACE FUNCTION app.tg_alert_deliveries()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
     AND 'alert.' || e.event = ANY (w.events)
   ORDER BY w.id, e.n;

  -- Хүн: зөвхөн эхэлсэн, шинэ мэдээ. Хоцорсон (хар хайрцаг) болон процесс зогссоны дараа нөхөгдсөн нь төвд л орно.
  IF TG_OP = 'UPDATE' OR NEW.late OR (NOT v_urgent AND NEW.fired_at < now() - interval '1 hour')
     OR NOT EXISTS (SELECT 1 FROM public.user_notification_settings s
                     WHERE s.tenant_id = NEW.tenant_id AND (s.email_enabled OR s.telegram_enabled))
        AND NOT EXISTS (SELECT 1 FROM public.user_push_devices p WHERE p.tenant_id = NEW.tenant_id) THEN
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
    CROSS JOIN LATERAL (VALUES ('email', s.email_enabled), ('telegram', s.telegram_enabled),
      ('push', EXISTS (SELECT 1 FROM public.user_push_devices p WHERE p.tenant_id = s.tenant_id AND p.user_id = s.user_id))) c (channel, enabled)
    CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE v_zone)::time AS local) l
    CROSS JOIN LATERAL (
      SELECT NOT v_urgent AND s.quiet_from IS NOT NULL
             AND CASE WHEN s.quiet_from < s.quiet_to THEN l.local >= s.quiet_from AND l.local < s.quiet_to
                      ELSE l.local >= s.quiet_from OR l.local < s.quiet_to END AS quiet) q
   WHERE c.enabled AND (v_urgent OR array_position(levels, s.min_severity) <= v_level);
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION app.claim_notifications(p_channel text, p_limit integer)
 RETURNS TABLE(message_id uuid, tenant_id uuid, event text, urgent boolean, total integer, target jsonb, items jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
                                    WHEN 'push' THEN EXISTS (SELECT 1 FROM public.user_push_devices v
                                                              WHERE v.tenant_id = e.tenant_id AND v.user_id = e.user_id)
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
                   WHEN 'push' THEN jsonb_build_object('devices', (
                     SELECT jsonb_agg(jsonb_build_object('id', v.id, 'endpoint', v.endpoint, 'p256dh', encode(v.p256dh, 'base64'),
                                                         'auth', encode(v.auth, 'base64')) ORDER BY v.seen_at DESC, v.id)
                       FROM public.user_push_devices v WHERE v.tenant_id = u.tenant_id AND v.user_id = u.id))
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
             'max_speed_kmh', a.max_speed_kmh, 'sensors', a.sensors, 'message', a.message, 'late', a.late, 'latitude', a.latitude, 'longitude', a.longitude,
             'payload', m.payload)
           ORDER BY m.k)
    FROM m
    LEFT JOIN public.alerts a ON a.tenant_id = m.tenant_id AND a.id = m.alert_id AND a.started_at = m.alert_started_at
    LEFT JOIN public.units un ON un.tenant_id = a.tenant_id AND un.id = a.unit_id
   WHERE m.k <= 10
   GROUP BY m.message_id, m.tenant_id;
END $function$;

CREATE OR REPLACE FUNCTION app.finish_notification(p_message uuid, p_ok boolean, p_permanent boolean, p_error text, p_code integer, p_ms integer, p_retry_after integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
    -- Нөөц суваг: Telegram, push → и-мэйл, и-мэйл → Telegram (холбосон бол). Нэг л удаа, давхардуулахгүй.
    INSERT INTO public.alert_deliveries (tenant_id, alert_id, alert_started_at, channel, event, user_id, urgent, fallback,
                                         expires_at)
    SELECT u.tenant_id, u.alert_id, u.alert_started_at, o.channel, 'triggered', u.user_id, u.urgent, true,
           now() + interval '1 hour'
      FROM upd u
      CROSS JOIN LATERAL (SELECT CASE u.channel WHEN 'email' THEN 'telegram' ELSE 'email' END AS channel) o
     -- Хүн хөтөч дээрээ унтраасан бол алдаа биш.
     WHERE (u.channel <> 'push' OR p_error IS DISTINCT FROM 'push_gone')
       AND u.status = 'failed' AND u.event = 'triggered' AND u.user_id IS NOT NULL AND NOT u.fallback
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
END $function$;

CREATE OR REPLACE FUNCTION app.notification_backlog()
 RETURNS TABLE(channel text, pending bigint, oldest_s double precision)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.channel, count(d.id),
         coalesce(max(extract(epoch FROM now() - d.next_attempt_at)) FILTER (WHERE d.next_attempt_at <= now()), 0)
    FROM unnest(ARRAY['email', 'telegram', 'webhook', 'push']) c (channel)
    LEFT JOIN public.alert_deliveries d ON d.channel = c.channel AND d.status = 'pending'
   GROUP BY c.channel
$function$;

-- Push үйлчилгээ «ийм хаяг байхгүй» гэсэн: хүн мэдэгдлийг унтраасан, хөтчөө цэвэрлэсэн. Хаягийг нь тулгана: энэ хооронд
-- төхөөрөмж шинэ хаягтай болсон байж болно.
CREATE FUNCTION app.drop_push_device(p_tenant uuid, p_id uuid, p_endpoint text) RETURNS void
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  DELETE FROM public.user_push_devices d WHERE d.tenant_id = p_tenant AND d.id = p_id AND d.endpoint = p_endpoint
$$;
GRANT CREATE ON SCHEMA app TO gps_notify_writer;
ALTER FUNCTION app.drop_push_device(uuid, uuid, text) OWNER TO gps_notify_writer;
REVOKE CREATE ON SCHEMA app FROM gps_notify_writer;
SET LOCAL ROLE gps_notify_writer;
REVOKE EXECUTE ON FUNCTION app.drop_push_device(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drop_push_device(uuid, uuid, text) TO gps_notify;
RESET ROLE;

-- migrate:down
DROP FUNCTION app.drop_push_device(uuid, uuid, text);
CREATE OR REPLACE FUNCTION app.tg_alert_deliveries()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
     AND 'alert.' || e.event = ANY (w.events)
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
END $function$;

CREATE OR REPLACE FUNCTION app.claim_notifications(p_channel text, p_limit integer)
 RETURNS TABLE(message_id uuid, tenant_id uuid, event text, urgent boolean, total integer, target jsonb, items jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
             'max_speed_kmh', a.max_speed_kmh, 'sensors', a.sensors, 'message', a.message, 'late', a.late, 'latitude', a.latitude, 'longitude', a.longitude,
             'payload', m.payload)
           ORDER BY m.k)
    FROM m
    LEFT JOIN public.alerts a ON a.tenant_id = m.tenant_id AND a.id = m.alert_id AND a.started_at = m.alert_started_at
    LEFT JOIN public.units un ON un.tenant_id = a.tenant_id AND un.id = a.unit_id
   WHERE m.k <= 10
   GROUP BY m.message_id, m.tenant_id;
END $function$;

CREATE OR REPLACE FUNCTION app.finish_notification(p_message uuid, p_ok boolean, p_permanent boolean, p_error text, p_code integer, p_ms integer, p_retry_after integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
END $function$;

CREATE OR REPLACE FUNCTION app.notification_backlog()
 RETURNS TABLE(channel text, pending bigint, oldest_s double precision)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT c.channel, count(d.id),
         coalesce(max(extract(epoch FROM now() - d.next_attempt_at)) FILTER (WHERE d.next_attempt_at <= now()), 0)
    FROM unnest(ARRAY['email', 'telegram', 'webhook']) c (channel)
    LEFT JOIN public.alert_deliveries d ON d.channel = c.channel AND d.status = 'pending'
   GROUP BY c.channel
$function$;

DELETE FROM alert_deliveries WHERE channel = 'push';
ALTER TABLE alert_deliveries DROP CONSTRAINT alert_deliveries_channel_check;
ALTER TABLE alert_deliveries ADD CONSTRAINT alert_deliveries_channel_check CHECK (channel IN ('email', 'telegram', 'webhook'));
DROP TABLE user_push_devices;
