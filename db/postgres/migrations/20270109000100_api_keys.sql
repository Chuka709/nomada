-- API түлхүүр ба захиалгын webhook (M07/M09, ADR-0021 §8, 5-р PR).
--
-- 1. api_keys — гадны системийн (TMS, ERP) түлхүүр. Санд зөвхөн SHA-256: түлхүүр өөрөө 256 бит санамсаргүй тул удаан
--    hash хэрэггүй. Цуцалсан түлхүүр устахгүй: хэн, хэзээ үүсгэсэн, цуцалсан нь үлдэнэ.
-- 2. Түлхүүр машиныг хэрэглэгчтэй ижил дүрмээр харна: app.visible_unit_ids, app.visible_route_ids-д түлхүүрийн id-г
--    хэрэглэгчийн id-ийн оронд өгнө.
-- 3. order_events.api_key_id — түлхүүрээр хийсэн өөрчлөлт. API зөвхөн цуцална, «Хүргэсэн»-ийг хүн тэмдэглэнэ.
-- 4. webhooks.events — юуг илгээх. Захиалгын мөрийг order_events, route_stops-ийн trigger ижил transaction-д үүсгэнэ;
--    агуулга нь тэр мөчийн хуулбар (payload), хувь хүний мэдээлэлгүй (ADR-0021 §6).

-- migrate:up
CREATE TABLE api_keys (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants (id),
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  key_hash            bytea NOT NULL CHECK (octet_length(key_hash) = 32),
  -- Сүүлийн 4 тэмдэгт: жагсаалтаас аль түлхүүр болохыг танихад.
  key_hint            text NOT NULL CHECK (length(key_hint) = 4),
  -- Солиход хуучин нь 7 хоног зэрэг хүчинтэй (docs/16).
  previous_hash       bytea CHECK (octet_length(previous_hash) = 32),
  previous_expires_at timestamptz,
  scopes              text[] NOT NULL CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['orders:read', 'orders:write']),
  unit_access         text NOT NULL DEFAULT 'all' CHECK (unit_access IN ('all', 'groups')),
  -- Хоосон — хаанаас ч.
  allowed_ips         cidr[] NOT NULL DEFAULT '{}' CHECK (cardinality(allowed_ips) <= 20),
  expires_at          timestamptz,
  -- 90 хоног ашиглаагүй бол ажиллахгүй; түлхүүрийг солиход дахин эхэлнэ.
  renewed_at          timestamptz NOT NULL DEFAULT now(),
  last_used_at        timestamptz,
  last_used_ip        inet,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  revoked_at          timestamptz,
  revoked_by          uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key_hash),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by),
  FOREIGN KEY (tenant_id, revoked_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (revoked_by),
  CHECK ((previous_hash IS NULL) = (previous_expires_at IS NULL))
);
CREATE UNIQUE INDEX api_keys_name_key ON api_keys (tenant_id, name) WHERE revoked_at IS NULL;
CREATE INDEX api_keys_previous_idx ON api_keys (tenant_id, previous_hash) WHERE previous_hash IS NOT NULL;
CREATE INDEX api_keys_created_by_idx ON api_keys (tenant_id, created_by);
CREATE INDEX api_keys_revoked_by_idx ON api_keys (tenant_id, revoked_by) WHERE revoked_by IS NOT NULL;

CREATE TABLE api_key_groups (
  tenant_id  uuid NOT NULL,
  api_key_id uuid NOT NULL,
  group_id   uuid NOT NULL,
  PRIMARY KEY (tenant_id, api_key_id, group_id),
  FOREIGN KEY (tenant_id, api_key_id) REFERENCES api_keys (tenant_id, id) ON DELETE CASCADE,
  -- Бүлэг устахад түлхүүрийн хүрээ багасна, хэзээ ч нэмэгдэхгүй.
  FOREIGN KEY (tenant_id, group_id) REFERENCES unit_groups (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX api_key_groups_group_idx ON api_key_groups (tenant_id, group_id);

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON api_keys TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
-- Цуцалсныг сэргээхгүй, засахгүй.
CREATE POLICY revoked_is_final ON api_keys AS RESTRICTIVE FOR UPDATE TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()) AND revoked_at IS NULL)
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
ALTER TABLE api_key_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_key_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON api_key_groups TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, INSERT, UPDATE (name, key_hash, key_hint, previous_hash, previous_expires_at, scopes, unit_access, allowed_ips,
  expires_at, renewed_at, last_used_at, last_used_ip, updated_at, revoked_at, revoked_by) ON api_keys TO gps_app;
GRANT SELECT, INSERT, DELETE ON api_key_groups TO gps_app;

CREATE OR REPLACE FUNCTION app.visible_unit_ids(p_user_id uuid)
 RETURNS TABLE(unit_id uuid)
 LANGUAGE sql
 STABLE
AS $$
  WITH RECURSIVE u AS (
    SELECT id, tenant_id, unit_access FROM public.users
     WHERE id = p_user_id AND tenant_id = (SELECT app.current_tenant_id()) AND status = 'active'
    UNION ALL
    SELECT id, tenant_id, unit_access FROM public.api_keys
     WHERE id = p_user_id AND tenant_id = (SELECT app.current_tenant_id()) AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > now())
  ), g0 AS (
    SELECT ug.tenant_id, ug.user_id, ug.group_id FROM public.user_unit_groups ug
     WHERE ug.tenant_id = (SELECT app.current_tenant_id()) AND ug.user_id = p_user_id
    UNION ALL
    SELECT kg.tenant_id, kg.api_key_id, kg.group_id FROM public.api_key_groups kg
     WHERE kg.tenant_id = (SELECT app.current_tenant_id()) AND kg.api_key_id = p_user_id
  ), g AS (
    SELECT ug.group_id AS id
      FROM g0 ug JOIN u ON ug.tenant_id = u.tenant_id AND ug.user_id = u.id
     WHERE u.unit_access = 'groups'
    UNION
    SELECT c.id
      FROM public.unit_groups c JOIN g ON c.parent_id = g.id
     WHERE c.tenant_id = (SELECT app.current_tenant_id())
  )
  SELECT un.id FROM public.units un JOIN u ON un.tenant_id = u.tenant_id
   WHERE u.unit_access = 'all' AND un.status <> 'deleted'
  UNION
  SELECT m.unit_id
    FROM public.unit_group_members m
    JOIN g ON m.group_id = g.id
    JOIN public.units un ON un.tenant_id = m.tenant_id AND un.id = m.unit_id
   WHERE m.tenant_id = (SELECT app.current_tenant_id()) AND un.status <> 'deleted'
$$;

CREATE OR REPLACE FUNCTION app.visible_route_ids(p_user_id uuid)
 RETURNS TABLE(route_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT r.id FROM public.routes r
   WHERE r.tenant_id = (SELECT app.current_tenant_id())
     AND (r.unit_id IN (SELECT v.unit_id FROM app.visible_unit_ids(p_user_id) v)
          OR EXISTS (SELECT 1 FROM public.units un, public.users u
                      WHERE un.tenant_id = r.tenant_id AND un.id = r.unit_id AND un.status = 'deleted'
                        AND u.tenant_id = r.tenant_id AND u.id = p_user_id AND u.status = 'active'
                        AND u.unit_access = 'all')
          OR EXISTS (SELECT 1 FROM public.units un, public.api_keys k
                      WHERE un.tenant_id = r.tenant_id AND un.id = r.unit_id AND un.status = 'deleted'
                        AND k.tenant_id = r.tenant_id AND k.id = p_user_id AND k.revoked_at IS NULL
                        AND (k.expires_at IS NULL OR k.expires_at > now()) AND k.unit_access = 'all'))
$$;

-- ---------- Захиалгын түүх ----------
ALTER TABLE order_events ADD COLUMN api_key_id uuid;
ALTER TABLE order_events ADD CONSTRAINT order_events_api_key_fkey
  FOREIGN KEY (tenant_id, api_key_id) REFERENCES api_keys (tenant_id, id);
ALTER TABLE order_events ADD CONSTRAINT order_events_api_key_source
  CHECK (api_key_id IS NULL OR (source = 'api' AND actor_id IS NULL));
CREATE INDEX order_events_api_key_idx ON order_events (tenant_id, api_key_id) WHERE api_key_id IS NOT NULL;
GRANT INSERT (api_key_id) ON order_events TO gps_app;

-- Функцийн эзэд хэвээр: солиход л эрхийг нь түр өвлөнө.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['gps_order_writer', 'gps_alert_writer', 'gps_notify_writer'] LOOP
    EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET TRUE', r, current_user);
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION app.transition_order(
  p_order uuid, p_actor uuid, p_to text, p_reason text, p_note text, p_action uuid, p_occurred timestamptz,
  p_source text) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  o record;
  v_at timestamptz := coalesce(p_occurred, now());
  v_attempt integer;
  v_allowed boolean;
  v_to text := p_to;
  v_route uuid;
BEGIN
  SELECT x.tenant_id, x.status, x.attempt, x.route_id INTO o FROM public.orders x
   WHERE x.tenant_id = app.current_tenant_id() AND x.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF p_action IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.order_events e
        WHERE e.tenant_id = o.tenant_id AND e.action_id = p_action AND e.order_id = p_order) THEN
    RETURN 'duplicate';
  END IF;
  v_allowed := CASE p_to
       WHEN 'accepted' THEN o.status = 'assigned'
       WHEN 'in_progress' THEN o.status IN ('new', 'assigned', 'accepted')
       WHEN 'delivered' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'failed' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'cancelled' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'new' THEN o.status IN ('delivered', 'failed', 'cancelled')
       ELSE false END;
  -- API түлхүүр: зөвхөн цуцална. Хүргэснийг хүн баталгаажуулна, замд гарсныг диспетчер шийднэ (ADR-0021 §2, §8).
  IF p_source = 'api' AND (p_to <> 'cancelled' OR o.status = 'in_progress') THEN
    RETURN 'invalid';
  END IF;
  IF NOT v_allowed THEN
    RETURN 'invalid';
  END IF;
  IF (p_to = 'failed') <> (p_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'амжилтгүй захиалгад л шалтгаан' USING ERRCODE = '23514';
  END IF;
  -- Дахин оролдлого зөвхөн амжилтгүйн дараа: андуурч дарсныг буцаах нь оролдлого биш.
  v_attempt := o.attempt + CASE WHEN o.status = 'failed' AND p_to = 'new' THEN 1 ELSE 0 END;
  v_route := o.route_id;
  IF p_to = 'new' AND o.route_id IS NOT NULL THEN
    IF o.status = 'failed' THEN
      v_route := NULL;       -- дахин оролдлого: өөр маршрутад онооно, өмнөх нь тэр маршрутын түүхэнд үлдэнэ
    ELSE
      v_to := 'assigned';    -- андуурч дарсныг буцаахад маршрутдаа үлдэнэ
    END IF;
  END IF;
  UPDATE public.orders SET status = v_to, status_at = v_at, attempt = v_attempt, route_id = v_route
   WHERE tenant_id = o.tenant_id AND id = p_order;
  INSERT INTO public.order_events (tenant_id, order_id, kind, action_id, from_status, to_status, attempt, reason, note,
                                   source, actor_id, api_key_id, occurred_at)
  VALUES (o.tenant_id, p_order, 'status', p_action, o.status, v_to, v_attempt, p_reason, p_note, p_source,
          CASE WHEN p_source <> 'api' THEN p_actor END, CASE WHEN p_source = 'api' THEN p_actor END, v_at);
  RETURN 'ok';
END $$;

-- ---------- Webhook-ийн захиалга ----------
ALTER TABLE webhooks ADD COLUMN events text[] NOT NULL DEFAULT ARRAY['alert.triggered', 'alert.resolved']
  CHECK (cardinality(events) > 0 AND events <@ ARRAY['alert.triggered', 'alert.resolved', 'order.status_changed',
                                                     'order.arrived', 'order.delivered']);
GRANT SELECT (events) ON webhooks TO gps_alert_writer;
ALTER TABLE alert_deliveries DROP CONSTRAINT alert_deliveries_event_check;
ALTER TABLE alert_deliveries ADD CONSTRAINT alert_deliveries_event_check CHECK (event IN
  ('triggered', 'resolved', 'test', 'webhook_disabled', 'order_status_changed', 'order_arrived', 'order_delivered'));
ALTER TABLE alert_deliveries ADD COLUMN payload jsonb CHECK (jsonb_typeof(payload) = 'object');
ALTER TABLE alert_deliveries ADD CONSTRAINT alert_deliveries_payload_event
  CHECK ((event IN ('order_status_changed', 'order_arrived', 'order_delivered')) = (payload IS NOT NULL));

CREATE OR REPLACE FUNCTION app.tg_alert_deliveries() RETURNS trigger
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
END $$;

CREATE OR REPLACE FUNCTION app.claim_notifications(p_channel text, p_limit integer)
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
             'max_speed_kmh', a.max_speed_kmh, 'late', a.late, 'latitude', a.latitude, 'longitude', a.longitude,
             'payload', m.payload)
           ORDER BY m.k)
    FROM m
    LEFT JOIN public.alerts a ON a.tenant_id = m.tenant_id AND a.id = m.alert_id AND a.started_at = m.alert_started_at
    LEFT JOIN public.units un ON un.tenant_id = a.tenant_id AND un.id = a.unit_id
   WHERE m.k <= 10
   GROUP BY m.message_id, m.tenant_id;
END $$;

CREATE POLICY alert_writer_read ON orders FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON routes FOR SELECT TO gps_alert_writer USING (true);
CREATE POLICY alert_writer_read ON route_stop_orders FOR SELECT TO gps_alert_writer USING (true);
-- Харилцагч, утас, хаяг, тэмдэглэлийг уншиж чадахгүй: webhook-т орохгүй.
GRANT SELECT (tenant_id, id, number, external_id, status, attempt, route_id) ON orders TO gps_alert_writer;
GRANT SELECT (tenant_id, id, unit_id) ON routes TO gps_alert_writer;
GRANT SELECT ON route_stop_orders TO gps_alert_writer;
GRANT SELECT (plate_number) ON units TO gps_alert_writer;

CREATE FUNCTION app.tg_order_webhooks() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  INSERT INTO public.alert_deliveries (tenant_id, alert_started_at, channel, event, webhook_id, expires_at, payload)
  SELECT NEW.tenant_id, now(), 'webhook', e.event, w.id, now() + interval '24 hours',
         jsonb_build_object(
           'occurred_at', NEW.occurred_at, 'late', NEW.recorded_at - NEW.occurred_at > interval '10 minutes',
           'order', jsonb_build_object('id', o.id, 'number', o.number, 'external_id', o.external_id, 'status', NEW.to_status,
                                       'previous_status', NEW.from_status, 'attempt', NEW.attempt, 'reason', NEW.reason),
           'unit', CASE WHEN u.id IS NOT NULL
                        THEN jsonb_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number) END,
           'source', NEW.source)
    FROM public.webhooks w
    JOIN public.tenants t ON t.id = w.tenant_id AND t.status = 'active'
    JOIN public.orders o ON o.tenant_id = w.tenant_id AND o.id = NEW.order_id
    LEFT JOIN public.routes r ON r.tenant_id = o.tenant_id AND r.id = o.route_id
    LEFT JOIN public.units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
    CROSS JOIN (VALUES ('order_status_changed', 1), ('order_delivered', 2)) e (event, n)
   WHERE w.tenant_id = NEW.tenant_id AND w.enabled AND overlay(e.event placing '.' from 6 for 1) = ANY (w.events)
     AND (e.event <> 'order_delivered' OR NEW.to_status = 'delivered')
   ORDER BY w.id, e.n;
  RETURN NULL;
END $$;
CREATE TRIGGER order_events_webhooks AFTER INSERT ON order_events
  FOR EACH ROW WHEN (NEW.kind = 'status') EXECUTE FUNCTION app.tg_order_webhooks();

CREATE FUNCTION app.tg_order_arrival_webhooks() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  INSERT INTO public.alert_deliveries (tenant_id, alert_started_at, channel, event, webhook_id, expires_at, payload)
  SELECT NEW.tenant_id, now(), 'webhook', 'order_arrived', w.id, now() + interval '24 hours',
         jsonb_build_object(
           'occurred_at', NEW.arrived_at, 'late', now() - NEW.arrived_at > interval '10 minutes',
           'order', jsonb_build_object('id', o.id, 'number', o.number, 'external_id', o.external_id, 'status', o.status,
                                       'attempt', o.attempt),
           'stop', s.action,
           'unit', jsonb_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number),
           'source', CASE NEW.arrived_source WHEN 'gps' THEN 'device' ELSE 'user' END)
    FROM public.webhooks w
    JOIN public.tenants t ON t.id = w.tenant_id AND t.status = 'active'
    JOIN public.route_stop_orders s ON s.tenant_id = w.tenant_id AND s.route_id = NEW.route_id AND s.stop_id = NEW.id
    -- Дахин оролдлогоор өөр маршрутад шилжсэн, цуцлагдсан захиалгад хамаагүй.
    JOIN public.orders o ON o.tenant_id = s.tenant_id AND o.id = s.order_id AND o.route_id = NEW.route_id
                        AND o.status <> 'cancelled'
    JOIN public.routes r ON r.tenant_id = NEW.tenant_id AND r.id = NEW.route_id
    JOIN public.units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
   WHERE w.tenant_id = NEW.tenant_id AND w.enabled AND 'order.arrived' = ANY (w.events)
   ORDER BY w.id, o.number;
  RETURN NULL;
END $$;
CREATE TRIGGER route_stops_webhooks AFTER UPDATE OF arrived_at ON route_stops
  FOR EACH ROW WHEN (OLD.arrived_at IS NULL AND NEW.arrived_at IS NOT NULL)
  EXECUTE FUNCTION app.tg_order_arrival_webhooks();
GRANT CREATE ON SCHEMA app TO gps_alert_writer;
ALTER FUNCTION app.tg_order_webhooks() OWNER TO gps_alert_writer;
ALTER FUNCTION app.tg_order_arrival_webhooks() OWNER TO gps_alert_writer;
REVOKE CREATE ON SCHEMA app FROM gps_alert_writer;
REVOKE EXECUTE ON FUNCTION app.tg_order_webhooks(), app.tg_order_arrival_webhooks() FROM PUBLIC;
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['gps_order_writer', 'gps_alert_writer', 'gps_notify_writer'] LOOP
    EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', r, current_user);
  END LOOP;
END $$;

-- migrate:down
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['gps_order_writer', 'gps_alert_writer', 'gps_notify_writer'] LOOP
    EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET TRUE', r, current_user);
  END LOOP;
END $$;
DROP TRIGGER route_stops_webhooks ON route_stops;
DROP TRIGGER order_events_webhooks ON order_events;
DROP FUNCTION app.tg_order_webhooks();
DROP FUNCTION app.tg_order_arrival_webhooks();
DROP POLICY alert_writer_read ON orders;
DROP POLICY alert_writer_read ON routes;
DROP POLICY alert_writer_read ON route_stop_orders;
REVOKE SELECT (tenant_id, id, number, external_id, status, attempt, route_id) ON orders FROM gps_alert_writer;
REVOKE SELECT (tenant_id, id, unit_id) ON routes FROM gps_alert_writer;
REVOKE SELECT ON route_stop_orders FROM gps_alert_writer;
REVOKE SELECT (plate_number) ON units FROM gps_alert_writer;
CREATE OR REPLACE FUNCTION app.tg_alert_deliveries() RETURNS trigger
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
CREATE OR REPLACE FUNCTION app.claim_notifications(p_channel text, p_limit integer)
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
CREATE OR REPLACE FUNCTION app.transition_order(
  p_order uuid, p_actor uuid, p_to text, p_reason text, p_note text, p_action uuid, p_occurred timestamptz,
  p_source text) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  o record;
  v_at timestamptz := coalesce(p_occurred, now());
  v_attempt integer;
  v_allowed boolean;
  v_to text := p_to;
  v_route uuid;
BEGIN
  SELECT x.tenant_id, x.status, x.attempt, x.route_id INTO o FROM public.orders x
   WHERE x.tenant_id = app.current_tenant_id() AND x.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF p_action IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.order_events e
        WHERE e.tenant_id = o.tenant_id AND e.action_id = p_action AND e.order_id = p_order) THEN
    RETURN 'duplicate';
  END IF;
  v_allowed := CASE p_to
       WHEN 'accepted' THEN o.status = 'assigned'
       WHEN 'in_progress' THEN o.status IN ('new', 'assigned', 'accepted')
       WHEN 'delivered' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'failed' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'cancelled' THEN o.status IN ('new', 'assigned', 'accepted', 'in_progress')
       WHEN 'new' THEN o.status IN ('delivered', 'failed', 'cancelled')
       ELSE false END;
  IF NOT v_allowed THEN
    RETURN 'invalid';
  END IF;
  IF (p_to = 'failed') <> (p_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'амжилтгүй захиалгад л шалтгаан' USING ERRCODE = '23514';
  END IF;
  -- Дахин оролдлого зөвхөн амжилтгүйн дараа: андуурч дарсныг буцаах нь оролдлого биш.
  v_attempt := o.attempt + CASE WHEN o.status = 'failed' AND p_to = 'new' THEN 1 ELSE 0 END;
  v_route := o.route_id;
  IF p_to = 'new' AND o.route_id IS NOT NULL THEN
    IF o.status = 'failed' THEN
      v_route := NULL;       -- дахин оролдлого: өөр маршрутад онооно, өмнөх нь тэр маршрутын түүхэнд үлдэнэ
    ELSE
      v_to := 'assigned';    -- андуурч дарсныг буцаахад маршрутдаа үлдэнэ
    END IF;
  END IF;
  UPDATE public.orders SET status = v_to, status_at = v_at, attempt = v_attempt, route_id = v_route
   WHERE tenant_id = o.tenant_id AND id = p_order;
  INSERT INTO public.order_events (tenant_id, order_id, kind, action_id, from_status, to_status, attempt, reason, note,
                                   source, actor_id, occurred_at)
  VALUES (o.tenant_id, p_order, 'status', p_action, o.status, v_to, v_attempt, p_reason, p_note, p_source, p_actor, v_at);
  RETURN 'ok';
END $$;
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['gps_order_writer', 'gps_alert_writer', 'gps_notify_writer'] LOOP
    EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', r, current_user);
  END LOOP;
END $$;
DELETE FROM alert_deliveries WHERE payload IS NOT NULL;
ALTER TABLE alert_deliveries DROP CONSTRAINT alert_deliveries_payload_event;
ALTER TABLE alert_deliveries DROP COLUMN payload;
ALTER TABLE alert_deliveries DROP CONSTRAINT alert_deliveries_event_check;
ALTER TABLE alert_deliveries ADD CONSTRAINT alert_deliveries_event_check
  CHECK (event IN ('triggered', 'resolved', 'test', 'webhook_disabled'));
ALTER TABLE webhooks DROP COLUMN events;
ALTER TABLE order_events DROP COLUMN api_key_id;
CREATE OR REPLACE FUNCTION app.visible_route_ids(p_user_id uuid)
 RETURNS TABLE(route_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT r.id FROM public.routes r
   WHERE r.tenant_id = (SELECT app.current_tenant_id())
     AND (r.unit_id IN (SELECT v.unit_id FROM app.visible_unit_ids(p_user_id) v)
          OR EXISTS (SELECT 1 FROM public.units un, public.users u
                      WHERE un.tenant_id = r.tenant_id AND un.id = r.unit_id AND un.status = 'deleted'
                        AND u.tenant_id = r.tenant_id AND u.id = p_user_id AND u.status = 'active'
                        AND u.unit_access = 'all'))
$$;
CREATE OR REPLACE FUNCTION app.visible_unit_ids(p_user_id uuid)
 RETURNS TABLE(unit_id uuid)
 LANGUAGE sql
 STABLE
AS $$
  WITH RECURSIVE u AS (
    SELECT id, tenant_id, unit_access FROM public.users
     WHERE id = p_user_id AND tenant_id = (SELECT app.current_tenant_id()) AND status = 'active'
  ), g AS (
    SELECT ug.group_id AS id
      FROM public.user_unit_groups ug JOIN u ON ug.tenant_id = u.tenant_id AND ug.user_id = u.id
     WHERE u.unit_access = 'groups'
    UNION
    SELECT c.id
      FROM public.unit_groups c JOIN g ON c.parent_id = g.id
     WHERE c.tenant_id = (SELECT app.current_tenant_id())
  )
  SELECT un.id FROM public.units un JOIN u ON un.tenant_id = u.tenant_id
   WHERE u.unit_access = 'all' AND un.status <> 'deleted'
  UNION
  SELECT m.unit_id
    FROM public.unit_group_members m
    JOIN g ON m.group_id = g.id
    JOIN public.units un ON un.tenant_id = m.tenant_id AND un.id = m.unit_id
   WHERE m.tenant_id = (SELECT app.current_tenant_id()) AND un.status <> 'deleted'
$$;
DROP TABLE api_key_groups, api_keys;
