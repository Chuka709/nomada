-- alert_delivery (20261231000100): хэнд мөр үүсэх, нэгтгэх, дахин оролдох, нөөц суваг, breaker, Telegram, эрх.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

\set T '''da000000-0000-7000-8000-000000000001'''
\set B '''db000000-0000-7000-8000-000000000001'''
\set UNIT '''da000000-0000-7000-8000-000000000101'''
\set HOOK '''da000000-0000-7000-8000-000000000401'''
-- Local санд буй бусад tenant-ийн дараалал тестэд орохгүй.
DELETE FROM alert_deliveries;
INSERT INTO tenants (id, name, unit_limit) VALUES (:T, 'Хүр A', 10), (:B, 'Хүр B', 10);
INSERT INTO units (id, tenant_id, name, plate_number) VALUES
  (:UNIT, :T, 'Машин', '1234УБА'), ('db000000-0000-7000-8000-000000000101', :B, 'B машин', NULL);
INSERT INTO unit_groups (id, tenant_id, name) VALUES ('da000000-0000-7000-8000-0000000000a1', :T, 'Бусад');
INSERT INTO roles (id, tenant_id, name) VALUES
  ('da000000-0000-7000-8000-000000000201', :T, 'Хардаг'), ('db000000-0000-7000-8000-000000000201', :B, 'Хардаг');
INSERT INTO role_permissions VALUES
  (:T, 'da000000-0000-7000-8000-000000000201', 'positions.view'), (:B, 'db000000-0000-7000-8000-000000000201', 'positions.view');
-- 1 хоёр суваг; 2 чимээгүй цагтай; 3 зөвхөн ноцтой; 4 машиныг харахгүй; 5 тохиргоогүй.
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access)
SELECT ('da000000-0000-7000-8000-00000000030' || n)::uuid, :T, 'u' || n || '@hur.test', 'U' || n,
       'da000000-0000-7000-8000-000000000201', CASE n WHEN 4 THEN 'groups' ELSE 'all' END
  FROM generate_series(1, 5) n;
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access) VALUES
  ('db000000-0000-7000-8000-000000000301', :B, 'b@hur.test', 'B', 'db000000-0000-7000-8000-000000000201', 'all');
INSERT INTO user_notification_settings (tenant_id, user_id, email_enabled, telegram_enabled, telegram_chat_id, min_severity,
                                        quiet_from, quiet_to)
SELECT :T, ('da000000-0000-7000-8000-00000000030' || n)::uuid, true, n = 1, CASE n WHEN 1 THEN 111 END,
       CASE n WHEN 3 THEN 'critical' ELSE 'warning' END,
       CASE n WHEN 2 THEN ((now() AT TIME ZONE 'Asia/Ulaanbaatar') - interval '1 hour')::time END,
       CASE n WHEN 2 THEN ((now() AT TIME ZONE 'Asia/Ulaanbaatar') + interval '1 hour')::time END
  FROM generate_series(1, 4) n;
INSERT INTO user_notification_settings (tenant_id, user_id, email_enabled) VALUES (:B, 'db000000-0000-7000-8000-000000000301', true);
INSERT INTO webhooks (tenant_id, id, name, url, secret_encrypted, created_by) VALUES
  (:T, :HOOK, 'ERP', 'https://erp.example/hook', decode(repeat('ab', 40), 'hex'), 'da000000-0000-7000-8000-000000000301');
INSERT INTO alert_rules (tenant_id, id, name, severity, enabled, match, conditions, min_duration_s, cooldown_s, all_units) VALUES
  (:T, 'da000000-0000-7000-8000-000000000501', 'Хурд', 'warning', true, 'all', '[{"type":"speed","over_kmh":80}]', 0, 0, true),
  (:T, 'da000000-0000-7000-8000-000000000502', 'SOS', 'critical', true, 'all', '[{"type":"sos"}]', 0, 0, true);
INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule)
SELECT tenant_id, id, 1, 'da000000-0000-7000-8000-000000000301', jsonb_build_object('conditions', conditions, 'enabled', true)
  FROM alert_rules WHERE tenant_id = :T;

CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
CREATE FUNCTION pg_temp.expect_error(sql text, sqlstate_expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
  RAISE EXCEPTION 'FAIL %: алдаа гарах ёстой байсан (%)', label, sqlstate_expected;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE = 'P0001' OR SQLSTATE <> sqlstate_expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн % , гарсан % (%)', label, sqlstate_expected, SQLSTATE, SQLERRM;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
-- Анхааруулга n: `ago` өмнө мэдэгдсэн.
CREATE FUNCTION pg_temp.alert(n integer, rule integer DEFAULT 1, sev text DEFAULT 'warning', ago interval DEFAULT '0',
                              late boolean DEFAULT false, ended timestamptz DEFAULT NULL) RETURNS text
  LANGUAGE sql AS $$
  SELECT app.apply_alert_event('da000000-0000-7000-8000-000000000001', ('da000000-0000-7000-8000-0000009' || lpad(n::text, 5, '0'))::uuid,
    ('da000000-0000-7000-8000-00000000050' || rule)::uuid, 1, 'Дүрэм', sev, 'da000000-0000-7000-8000-000000000101',
    date_trunc('second', now() - ago), now() - ago, ended, 47.9, 106.9, 90, late)
$$;
-- Анхааруулгын мөрүүд: суваг/хэрэглэгчийн сүүлийн цифр/үйл явдал/төлөв.
CREATE FUNCTION pg_temp.rows(n integer) RETURNS text
  LANGUAGE sql AS $$
  SELECT coalesce(string_agg(concat_ws('/', channel, right(user_id::text, 1), event, status, error), ' '
                             ORDER BY channel, user_id, event DESC), '∅')
    FROM alert_deliveries WHERE alert_id = ('da000000-0000-7000-8000-0000009' || lpad(n::text, 5, '0'))::uuid
$$;

-- ---------- Хэнд ----------
-- 2-р хүний чимээгүй цаг өөрийнх нь бүсээр: УБ-ын цагаар яг одоо, Токиогийн цагаар биш.
UPDATE users SET timezone = 'Asia/Tokyo' WHERE id = 'da000000-0000-7000-8000-000000000302';
UPDATE user_notification_settings SET quiet_from = ((now() AT TIME ZONE 'Asia/Ulaanbaatar') - interval '10 minutes')::time,
       quiet_to = ((now() AT TIME ZONE 'Asia/Ulaanbaatar') + interval '10 minutes')::time
 WHERE user_id = 'da000000-0000-7000-8000-000000000302';
SELECT pg_temp.expect_eq(pg_temp.alert(70), 'created', 'өөр цагийн бүстэй хүнтэй анхааруулга');
SELECT pg_temp.expect_eq((SELECT status FROM alert_deliveries WHERE user_id = 'da000000-0000-7000-8000-000000000302'), 'pending',
  'чимээгүй цаг хүний өөрийн цагийн бүсээр');
-- Хэл (ADR-0032): claim-тэй нэг асуулгад, процессын эрхээр. `languages` функцгүй бол монгол.
UPDATE users SET language = 'ru', distance_unit = 'mi' WHERE id = 'da000000-0000-7000-8000-000000000302';
UPDATE users SET language = 'en' WHERE id = 'da000000-0000-7000-8000-000000000301';
SELECT pg_temp.expect_eq(app.mail_language('email', :T, 'u2@hur.test'), 'mn', 'хэл: функцгүй байгууллагад монгол');
INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES ('da000000-0000-7000-8000-0000000000f1', 'kc-hur', 'hur@staff.test', 'x', 'super_admin');
INSERT INTO tenant_flags (tenant_id, flag, enabled_by) VALUES (:T, 'languages', 'da000000-0000-7000-8000-0000000000f1');
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_eq((SELECT string_agg(DISTINCT (target ->> 'timezone') || ' ' || app.mail_language('alert', tenant_id, message_id::text)
                                              || ' ' || (app.alert_measures(tenant_id, message_id) ->> 'distance') || ' ' || (app.alert_measures(tenant_id, message_id) ->> 'volume'), ',')
                            FROM app.claim_notifications('email', 10) WHERE target ->> 'email' = 'u2@hur.test'), 'Asia/Tokyo ru mi l', 'мэдэгдлийн цаг хүний бүсээр, хүний хэл, нэгжээр');
SELECT pg_temp.expect_eq(concat_ws(' ', app.mail_language('email', :T, 'u2@hur.test'), app.mail_language('email', :B, 'u2@hur.test'), app.mail_language('email', :T, NULL),
                                   app.mail_language('chat', NULL, '111'), app.mail_language('chat', NULL, '999')), 'ru mn mn en mn', 'хэл: хаягаар, өөр байгууллагад үгүй, чатаар');
RESET ROLE;
DELETE FROM tenant_flags WHERE tenant_id = :T;
UPDATE users SET language = NULL, distance_unit = 'km' WHERE tenant_id = :T;
SELECT pg_temp.expect_error($$UPDATE users SET volume_unit = 'pint' WHERE id = 'da000000-0000-7000-8000-000000000302'$$, '23514', 'танигдахгүй нэгж');
SELECT pg_temp.expect_eq((SELECT string_agg(DISTINCT (target ->> 'timezone') || coalesce(app.alert_measures(tenant_id, message_id)::text, ''), ',') FROM app.claim_notifications('webhook', 10)),
  'Asia/Ulaanbaatar', 'webhook байгууллагын бүсээр');
SELECT pg_temp.expect_error($$UPDATE users SET timezone = 'Mars/Base' WHERE id = 'da000000-0000-7000-8000-000000000302'$$,
  '22023', 'танигдахгүй цагийн бүс хадгалагдахгүй');
-- Хуучин SOS (ADR-0044): зогсолтын дараа 24 цаг хүртэл мэдэгдэнэ, түүнээс хуучин нь зөвхөн төвд.
SELECT pg_temp.expect_eq(pg_temp.alert(71, 2, 'critical', '23 hours') || pg_temp.alert(72, 2, 'critical', '25 hours'), 'createdcreated', 'хуучин SOS төвд орно');
SELECT pg_temp.expect_eq((SELECT string_agg(DISTINCT right(alert_id::text, 2), ',') FROM alert_deliveries
                           WHERE channel <> 'webhook' AND alert_id::text LIKE '%0007_'
                             AND right(alert_id::text, 2) IN ('71', '72')), '71', '24 цагаас хуучин SOS хүнд очихгүй');
DELETE FROM alert_deliveries;
UPDATE users SET timezone = NULL WHERE id = 'da000000-0000-7000-8000-000000000302';
UPDATE user_notification_settings SET quiet_from = ((now() AT TIME ZONE 'Asia/Ulaanbaatar') - interval '1 hour')::time,
       quiet_to = ((now() AT TIME ZONE 'Asia/Ulaanbaatar') + interval '1 hour')::time
 WHERE user_id = 'da000000-0000-7000-8000-000000000302';

SELECT pg_temp.expect_eq(pg_temp.alert(1), 'created', 'анхааруулга');
SELECT pg_temp.expect_eq(pg_temp.rows(1),
  'email/1/triggered/pending email/2/triggered/skipped/quiet_hours telegram/1/triggered/pending webhook/triggered/pending',
  'идэвхжүүлсэн хүнд, webhook-д; чимээгүй цаг, түвшин, машины эрх, tenant');
SELECT pg_temp.expect_eq(pg_temp.alert(1, ended => now()), 'ended', 'дууссан');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alert_deliveries WHERE event = 'resolved' AND channel = 'webhook'), '1',
  'дууссаныг зөвхөн webhook-д');
SELECT pg_temp.alert(1, ended => now());
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alert_deliveries), '5', 'давтахад нэмэгдэхгүй');
SELECT pg_temp.alert(2, 2, 'critical');
SELECT pg_temp.expect_eq(pg_temp.rows(2),
  'email/1/triggered/pending email/2/triggered/pending email/3/triggered/pending telegram/1/triggered/pending webhook/triggered/pending',
  'SOS: чимээгүй цаг хамаарахгүй');
SELECT pg_temp.alert(3, late => true);
SELECT pg_temp.expect_eq(pg_temp.rows(3), 'webhook/triggered/pending', 'хоцорсон: хүнд явахгүй');
SELECT pg_temp.alert(4, ago => interval '2 hours');
SELECT pg_temp.expect_eq(pg_temp.rows(4), 'webhook/triggered/pending', 'процесс зогссоны дараах хуучин: хүнд явахгүй');
SELECT pg_temp.alert(5, sev => 'info', ended => now());
SELECT pg_temp.expect_eq(pg_temp.rows(5), 'webhook/triggered/pending webhook/resolved/pending', 'бага түвшин; эхэлж дууссан');

-- ---------- Хүнд илгээх ----------
CREATE TEMP TABLE got (message_id uuid, tenant_id uuid, event text, urgent boolean, total integer, target jsonb, items jsonb);
GRANT ALL ON got TO gps_notify;
SET LOCAL ROLE gps_notify;
INSERT INTO got SELECT * FROM app.claim_notifications('email', 50);
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(concat_ws('/', target ->> 'email', urgent, total), ' ' ORDER BY target ->> 'email', urgent) FROM got),
  'u1@hur.test/f/1 u1@hur.test/t/1 u2@hur.test/t/1 u3@hur.test/t/1', 'и-мэйл: цөөн бол тус тусдаа');
SELECT pg_temp.expect_eq((SELECT items -> 0 ->> 'unit_name' || '/' || (items -> 0 ->> 'plate_number') FROM got WHERE NOT urgent),
  'Машин/1234УБА', 'агуулга');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_notifications('email', 50)), '0', 'түрээстэй: дахин авагдахгүй');
SELECT pg_temp.expect_eq(app.finish_notification(message_id, true, false, NULL, 250, 12, NULL), 'sent', 'илгээгдсэн')
  FROM got WHERE NOT urgent;
SELECT pg_temp.expect_eq(app.finish_notification(message_id, true, false, NULL, 250, 12, NULL), 'stale', 'давхар үр дүн')
  FROM got WHERE NOT urgent;
SELECT pg_temp.expect_eq(app.finish_notification(message_id, false, false, 'timeout', NULL, 9, NULL), 'retry', 'алдаа: дахина')
  FROM got WHERE target ->> 'email' = 'u3@hur.test';
SELECT pg_temp.expect_eq((SELECT attempts || '/' || (next_attempt_at - now())::text FROM alert_deliveries
                           WHERE user_id::text LIKE 'da%303' AND status = 'pending'), '1/00:00:10', '10 секундийн дараа');
SELECT pg_temp.expect_eq(app.finish_notification(message_id, false, false, '429', 429, 9, 33), 'retry', 'түр хүлээ')
  FROM got WHERE target ->> 'email' = 'u2@hur.test';
SELECT pg_temp.expect_eq((SELECT attempts || '/' || (next_attempt_at - now())::text FROM alert_deliveries
                           WHERE user_id::text LIKE 'da%302' AND status = 'pending'), '0/00:00:33', 'түр хүлээ: оролдлогод тооцохгүй');

-- Шуурга: 5 хүртэл тусдаа, илүү бол нэгтгэнэ, 5 мессеж явсан бол минут хүлээнэ.
DELETE FROM alert_deliveries; DELETE FROM got;
SELECT count(pg_temp.alert(n)) FROM generate_series(10, 22) n;
INSERT INTO got SELECT * FROM app.claim_notifications('email', 50);
SELECT pg_temp.expect_eq((SELECT count(*) || '/' || max(total) || '/' || max(jsonb_array_length(items)) FROM got), '1/13/10',
  '13 анхааруулга: нэг мессеж, 10 нь жагсаалтад');
SELECT pg_temp.alert(23); SELECT pg_temp.alert(24, 2, 'critical');
UPDATE alert_deliveries SET message_id = gen_random_uuid() WHERE channel = 'email' AND message_id IS NOT NULL;
DELETE FROM got; INSERT INTO got SELECT * FROM app.claim_notifications('email', 50) WHERE target ->> 'email' = 'u1@hur.test';
SELECT pg_temp.expect_eq((SELECT count(*) || '/' || bool_and(urgent) FROM got), '1/true', 'хязгаар хэтэрсэн: зөвхөн SOS явна');
SELECT pg_temp.expect_eq((SELECT (next_attempt_at - now())::text FROM alert_deliveries
                           WHERE channel = 'email' AND user_id::text LIKE 'da%301' AND claimed_at IS NULL), '00:01:00', 'үлдсэн нь минут хүлээнэ');

-- Нөөц суваг.
DELETE FROM alert_deliveries; DELETE FROM got;
UPDATE user_notification_settings SET email_enabled = false WHERE user_id::text LIKE 'da%301';
SELECT pg_temp.alert(30);
INSERT INTO got SELECT * FROM app.claim_notifications('telegram', 50);
SELECT pg_temp.expect_eq(target ->> 'chat_id', '111', 'Telegram чат') FROM got;
SELECT pg_temp.expect_eq(app.finish_notification(message_id, false, true, 'telegram_blocked', 403, 9, NULL), 'failed', 'bot хаасан') FROM got;
SELECT pg_temp.expect_eq(pg_temp.rows(30),
  'email/1/triggered/pending email/2/triggered/skipped/quiet_hours telegram/1/triggered/failed/telegram_blocked webhook/triggered/pending',
  'нөөцөөр и-мэйл');
SELECT pg_temp.expect_eq((SELECT telegram_enabled::text || coalesce(telegram_chat_id::text, '∅') FROM user_notification_settings
                           WHERE user_id::text LIKE 'da%301'), 'false∅', 'хаасан чат салгагдсан');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_notifications('email', 50)), '1', 'нөөц нь унтраасан ч явна');
UPDATE alert_deliveries SET attempts = 5 WHERE fallback;
SELECT pg_temp.expect_eq((SELECT app.finish_notification(message_id, false, false, 'x', NULL, 1, NULL) FROM alert_deliveries WHERE fallback),
  'failed', '5 дахь оролдлого: төгсгөл');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alert_deliveries WHERE fallback), '1', 'нөөцийн нөөц байхгүй');

-- Push: төхөөрөмж бүртгэсэн нь сувгаа асаасантай адил; түвшин, чимээгүй цаг хамаарна.
DELETE FROM alert_deliveries; DELETE FROM got;
UPDATE user_notification_settings SET email_enabled = false WHERE tenant_id = :T;
INSERT INTO user_push_devices (tenant_id, user_id, endpoint, p256dh, auth)
SELECT :T, ('da000000-0000-7000-8000-00000000030' || n)::uuid, 'https://fcm.googleapis.com/' || n || d,
       decode(repeat('04', 65), 'hex'), decode(repeat('01', 16), 'hex')
  FROM generate_series(1, 4) n, unnest(ARRAY['a', 'b']) d WHERE d = 'a' OR n = 1;
SELECT pg_temp.alert(50);
SELECT pg_temp.expect_eq(pg_temp.rows(50), 'push/1/triggered/pending push/2/triggered/skipped/quiet_hours webhook/triggered/pending',
  'push: ганц асаалттай суваг, хүн бүрд нэг мөр');
SET LOCAL ROLE gps_notify;
INSERT INTO got SELECT * FROM app.claim_notifications('push', 50);
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*) || '/' || max(jsonb_array_length(target -> 'devices')) || '/' || bool_and(NOT target ? 'email')
  FROM got), '1/2/true', 'бүх төхөөрөмж нь нэг мессежид');
SELECT pg_temp.expect_eq(app.finish_notification(message_id, false, true, 'http_status', 403, 9, NULL), 'failed', 'push хүрсэнгүй') FROM got;
SELECT pg_temp.expect_eq(split_part(pg_temp.rows(50), ' ', 1), 'email/1/triggered/pending', 'push-ийн нөөц нь и-мэйл');
DELETE FROM alert_deliveries; DELETE FROM got;
SELECT pg_temp.alert(51);
INSERT INTO got SELECT * FROM app.claim_notifications('push', 50);
SELECT pg_temp.expect_eq(app.finish_notification(message_id, false, true, 'push_gone', NULL, 9, NULL), 'failed', 'хөтөч дээр унтраасан') FROM got;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alert_deliveries WHERE channel = 'email'), '0', 'унтраасан бол и-мэйл явуулахгүй');
SELECT pg_temp.alert(52);
SET LOCAL ROLE gps_notify;
SELECT app.drop_push_device(:T, (d ->> 'id')::uuid, CASE d ->> 'endpoint' WHEN 'https://fcm.googleapis.com/1a' THEN 'өөр' ELSE d ->> 'endpoint' END)
  FROM got, jsonb_array_elements(target -> 'devices') d;
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(right(endpoint, 2), ',') FROM user_push_devices WHERE user_id::text LIKE 'da%301'), '1a',
  'зөвхөн хаяг нь таарсан төхөөрөмж хасагдана');
DELETE FROM user_push_devices;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_notifications('push', 50)), '0', 'төхөөрөмжгүй болсон');
SELECT pg_temp.expect_eq(split_part(pg_temp.rows(52), ' ', 1), 'push/1/triggered/skipped/channel_off', 'шалтгаан: суваг унтраалттай');
DELETE FROM alert_deliveries; DELETE FROM got;

-- Эрх нь хасагдсан, сувгаа унтраасан, хугацаа дууссан.
UPDATE user_notification_settings SET email_enabled = true WHERE user_id::text LIKE 'da%301';
SELECT pg_temp.alert(31); SELECT pg_temp.alert(32); SELECT pg_temp.alert(33);
UPDATE users SET unit_access = 'groups' WHERE id::text LIKE 'da%301';
UPDATE alert_deliveries SET expires_at = now() WHERE alert_id::text LIKE '%00033';
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_notifications('email', 50)), '0', 'эрхгүй болсон хүнд явахгүй');
SELECT pg_temp.expect_eq(split_part(pg_temp.rows(31), ' ', 1) || ' ' || split_part(pg_temp.rows(33), ' ', 1),
  'email/1/triggered/skipped/no_access email/1/triggered/failed/expired', 'шалтгаан бүртгэгдэнэ');
UPDATE users SET unit_access = 'all' WHERE id::text LIKE 'da%301';

-- ---------- Webhook ----------
DELETE FROM alert_deliveries; DELETE FROM got;
SELECT count(pg_temp.alert(n)) FROM generate_series(40, 46) n;
SET LOCAL ROLE gps_notify;
INSERT INTO got SELECT * FROM app.claim_notifications('webhook', 50);
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*) || '/' || max(total) || '/' || min(target ->> 'url') FROM got), '4/1/https://erp.example/hook',
  'нэгэнд зэрэг 4');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_notifications('webhook', 50)), '0', 'дууссаны дараа л дараагийнх');
SELECT pg_temp.expect_eq(string_agg(app.finish_notification(message_id, false, false, 'http_500', 500, 9, NULL), ','),
  'retry,retry,retry,retry', '4 алдаа') FROM got;
DELETE FROM got; INSERT INTO got SELECT * FROM app.claim_notifications('webhook', 50);
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM got), '3', '5 хүрээгүй: үргэлжилнэ');
SELECT app.finish_notification(message_id, false, false, 'http_500', 500, 9, NULL) FROM got;
SELECT pg_temp.expect_eq((SELECT consecutive_failures || '/' || (blocked_until - now()) FROM webhooks WHERE id = :HOOK), '7/00:02:00', 'breaker');
UPDATE alert_deliveries SET next_attempt_at = now();
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_notifications('webhook', 50)), '0', 'завсарлаж байна');
INSERT INTO alert_deliveries (tenant_id, alert_started_at, channel, event, webhook_id, expires_at)
  VALUES (:T, now(), 'webhook', 'test', :HOOK, now() + interval '5 minutes');
DELETE FROM got; INSERT INTO got SELECT * FROM app.claim_notifications('webhook', 50);
SELECT pg_temp.expect_eq((SELECT count(*) || min(event) FROM got), '1test', 'туршилт завсарлагад ч явна');
SELECT pg_temp.expect_eq(app.finish_notification(message_id, false, false, 'http_500', 500, 9, NULL), 'failed', 'туршилт нэг удаа') FROM got;
UPDATE webhooks SET blocked_until = now() WHERE id = :HOOK;
DELETE FROM got; INSERT INTO got SELECT * FROM app.claim_notifications('webhook', 50);
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM got), '1', 'завсарлагын дараа нэгээр турших');
SELECT app.finish_notification(message_id, true, false, NULL, 200, 9, NULL) FROM got;
SELECT pg_temp.expect_eq((SELECT consecutive_failures || coalesce(failing_since::text, '∅') FROM webhooks WHERE id = :HOOK), '0∅', 'сэргэв');
DELETE FROM got; INSERT INTO got SELECT * FROM app.claim_notifications('webhook', 1);
UPDATE webhooks SET failing_since = now() - interval '73 hours' WHERE id = :HOOK;
SELECT app.finish_notification(message_id, false, false, 'timeout', NULL, 9, NULL) FROM got;
SELECT pg_temp.expect_eq((SELECT enabled || '/' || (auto_disabled_at IS NOT NULL) FROM webhooks WHERE id = :HOOK), 'false/true', '3 хоног унасан: зогсов');
SELECT pg_temp.expect_eq((SELECT string_agg(event || '/' || (target ->> 'webhook_name'), ' ') FROM app.claim_notifications('email', 50)
                           WHERE event <> 'triggered'), 'webhook_disabled/ERP', 'эзэнд нь мэдэгдэнэ');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_notifications('webhook', 50)), '0', 'зогссонд явахгүй');

-- ---------- Telegram холбох ----------
UPDATE user_notification_settings SET telegram_code_hash = sha256('код'::bytea), telegram_code_expires_at = now() + interval '1 minute'
 WHERE user_id::text LIKE 'da%302';
UPDATE user_notification_settings SET telegram_code_hash = sha256('хуучин'::bytea), telegram_code_expires_at = now()
 WHERE user_id::text LIKE 'da%303';
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_eq(coalesce(app.link_telegram(sha256('хуучин'::bytea), 5, 'Б'), '∅'), '∅', 'хугацаа дууссан код');
SELECT pg_temp.expect_eq(app.link_telegram(sha256('код'::bytea), 222, 'Бат'), 'Хүр A', 'холбогдов');
SELECT pg_temp.expect_eq(coalesce(app.link_telegram(sha256('код'::bytea), 333, 'Өөр'), '∅'), '∅', 'код нэг удаа');
SELECT pg_temp.expect_eq(app.unlink_telegram(222)::text, '1', '/stop');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.notification_backlog()), '4', 'хяналт');
SELECT pg_temp.expect_error('SELECT 1 FROM public.alert_deliveries', '42501', 'notify: хүснэгтэд шууд эрхгүй');
SELECT pg_temp.expect_error('SELECT 1 FROM public.webhooks', '42501', 'notify: webhook-ийн түлхүүрт шууд эрхгүй');
RESET ROLE;

-- ---------- gps_app ----------
SELECT set_config('app.tenant_id', :B, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alert_deliveries) || (SELECT count(*) FROM webhooks) ||
  (SELECT count(*) FROM user_notification_settings), '001', 'өөр tenant харагдахгүй');
SELECT pg_temp.expect_error($$INSERT INTO alert_deliveries (tenant_id, alert_started_at, channel, event, webhook_id, expires_at)
  VALUES ('da000000-0000-7000-8000-000000000001', now(), 'webhook', 'test', 'da000000-0000-7000-8000-000000000401', now())$$,
  '42501', 'өөр tenant-д мөр нэмэхгүй');
SELECT pg_temp.expect_error($$INSERT INTO alert_deliveries (tenant_id, alert_started_at, channel, event, webhook_id, expires_at)
  VALUES ('db000000-0000-7000-8000-000000000001', now(), 'webhook', 'test', 'da000000-0000-7000-8000-000000000401', now())$$,
  '23503', 'өөр tenant-ийн webhook руу илгээхгүй');
SELECT pg_temp.expect_error($$SELECT app.claim_notifications('email', 1)$$, '42501', 'API дарааллыг авахгүй');
RESET ROLE;

SELECT 'alert_delivery: бүх тест давлаа';
ROLLBACK;
