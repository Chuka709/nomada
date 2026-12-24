-- migrate:up
-- Хэрэглэгчийн цагийн бүс (M09): NULL бол байгууллагынх. Харуулах цаг, чимээгүй цаг, өөрт нь ирэх мэдэгдлийн цагт үйлчилнэ;
-- тайлан, захиалга, маршрут, нэхэмжлэлийн өдөр байгууллагын цагаар хэвээр.

-- Буруу нэр орвол `AT TIME ZONE` 22023 алдаа өгнө. Эс бөгөөс tg_alert_deliveries дотор алдаа гарч, анхааруулга өөрөө бичигдэхгүй.
ALTER TABLE users ADD COLUMN timezone text
  CONSTRAINT users_timezone_check
  CHECK (length(timezone) BETWEEN 1 AND 64 AND (timestamptz '2026-01-01 00:00:00+00' AT TIME ZONE timezone) > '-infinity');
GRANT SELECT (timezone) ON users TO gps_alert_writer, gps_notify_writer;

-- 20270201000100-ийнхоос ялгаа: чимээгүй цаг тухайн хүний цагийн бүсээр.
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
    JOIN public.users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
    CROSS JOIN LATERAL (VALUES ('email', s.email_enabled), ('telegram', s.telegram_enabled),
      ('push', EXISTS (SELECT 1 FROM public.user_push_devices p WHERE p.tenant_id = s.tenant_id AND p.user_id = s.user_id))) c (channel, enabled)
    CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE coalesce(u.timezone, v_zone))::time AS local) l
    CROSS JOIN LATERAL (
      SELECT NOT v_urgent AND s.quiet_from IS NOT NULL
             AND CASE WHEN s.quiet_from < s.quiet_to THEN l.local >= s.quiet_from AND l.local < s.quiet_to
                      ELSE l.local >= s.quiet_from OR l.local < s.quiet_to END AS quiet) q
   WHERE c.enabled AND (v_urgent OR array_position(levels, s.min_severity) <= v_level);
  RETURN NULL;
END $function$;

-- 20270201000100-ийнхоос ялгаа: мэдэгдлийн цаг тухайн хүний цагийн бүсээр (webhook — байгууллагынхаар).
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
                 END || jsonb_build_object('timezone', coalesce(u.timezone, t.timezone), 'webhook_id', w.id, 'webhook_name', w.name)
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

-- migrate:down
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

REVOKE SELECT (timezone) ON users FROM gps_alert_writer, gps_notify_writer;
ALTER TABLE users DROP COLUMN timezone;
