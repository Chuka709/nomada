-- 24 цагаас хуучин SOS-ыг хүнд мэдэгдэхгүй, анхааруулгын төвд л орно (ADR-0044). Webhook хэвээр.

-- migrate:up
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
  -- SOS: саатсан ч 24 цаг хүртэл мэдэгдэнэ. Дахин задалсан хуучин пакетаас (ADR-0044) гарсан нь «яаралтай» биш.
  IF TG_OP = 'UPDATE' OR NEW.late OR NEW.fired_at < now() - (CASE WHEN v_urgent THEN interval '24 hours' ELSE interval '1 hour' END)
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
