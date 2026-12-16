-- catalog.device_models (20261217000200): апп уншина, бичиж чадахгүй; JSON-ийн төрөл, slug-ийн хэлбэр.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

CREATE FUNCTION pg_temp.expect_eq(actual bigint, expected bigint, label text) RETURNS void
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

-- Эзэн (migration-ий role): хэлбэрийн CHECK.
SELECT pg_temp.expect_error($$INSERT INTO catalog.device_models (id, vendor, name, protocol, port)
  VALUES ('Bad_Id', 'X', 'Y', 'gt06', 5023)$$, '23514', 'slug том үсэг/доогуур зураас');
SELECT pg_temp.expect_error($$INSERT INTO catalog.device_models (id, vendor, name, protocol, port)
  VALUES ('x-y', 'X', 'Y', 'gt06', 70000)$$, '23514', 'порт хүрээнээс гадуур');
SELECT pg_temp.expect_error($$INSERT INTO catalog.device_models (id, vendor, name, protocol, port, commands)
  VALUES ('x-y', 'X', 'Y', 'gt06', 5023, '[]')$$, '23514', 'commands объект биш');

-- gps_app: tenant-гүйгээр ч уншина (нийтийн лавлах), бичих эрхгүй.
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*) FROM catalog.device_models WHERE status = 'active'), 11, 'апп уншина');
SELECT pg_temp.expect_eq((SELECT count(*) FROM catalog.device_models WHERE protocol = 'teltonika'), 4, 'протоколоор');
SELECT pg_temp.expect_error($$INSERT INTO catalog.device_models (id, vendor, name, protocol, port)
  VALUES ('x-y', 'X', 'Y', 'gt06', 5023)$$, '42501', 'апп нэмж чадахгүй');
SELECT pg_temp.expect_error($$UPDATE catalog.device_models SET port = 1$$, '42501', 'апп засаж чадахгүй');
SELECT pg_temp.expect_error($$DELETE FROM catalog.device_models$$, '42501', 'апп устгаж чадахгүй');

ROLLBACK;
