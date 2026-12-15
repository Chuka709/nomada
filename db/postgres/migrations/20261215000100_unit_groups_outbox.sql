-- Машины бүлгийн гишүүнчлэл → outbox (topic unit.groups) → Kafka → stream: бүлгийн бодит цагийн суваг (ADR-0011).
--
-- Машин бүрийн «шууд бүлгүүд + бүх өвөг бүлэг» олонлогийг nomada.unit.v1.UnitGroups болгон outbox-д бичнэ.
-- Statement-level trigger: unit_group_members (INSERT/UPDATE/DELETE), unit_groups.parent_id, units.status.
-- Бүлэггүй эсвэл устгасан (status = deleted, мөр алга) машин → tombstone (payload NULL).
-- Trigger дуудагчийн (gps_app — withTenant) эрхээр ажиллана: RLS нь зөвхөн өөрийн tenant-ийн мөрийг харуулж,
-- outbox-ийн WITH CHECK нь өөр tenant-д бичихийг хориглоно.

-- migrate:up
ALTER TABLE outbox DROP CONSTRAINT outbox_topic_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_topic_check
  CHECK (topic IN ('device.registry', 'integration.events', 'unit.groups'));

-- Protobuf: string талбар (wire type 2). Талбарын дугаар 1–15 (нэг байт tag), урт < 16384 (≤ 2 байт varint).
-- Хязгаараас гарвал алдаа (NULL буцаавал payload чимээгүй tombstone болох байсан).
CREATE FUNCTION app.pb_string(p_field integer, p_value text) RETURNS bytea
  LANGUAGE plpgsql IMMUTABLE STRICT
  AS $$
DECLARE
  b bytea := convert_to(p_value, 'UTF8');
  n integer := length(b);
BEGIN
  IF p_field NOT BETWEEN 1 AND 15 OR n >= 16384 THEN
    RAISE EXCEPTION 'app.pb_string: талбар % / урт % хязгаараас гадуур', p_field, n
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN set_byte('\x00'::bytea, 0, p_field * 8 + 2)
      || CASE WHEN n < 128 THEN set_byte('\x00'::bytea, 0, n)
              ELSE set_byte(set_byte('\x0000'::bytea, 0, (n & 127) | 128), 1, n >> 7) END
      || b;
END $$;

-- nomada.unit.v1.UnitGroups (schemas/proto/nomada/unit/v1/unit_groups.proto).
CREATE FUNCTION app.unit_groups_payload(p_tenant uuid, p_unit uuid, p_groups uuid[]) RETURNS bytea
  LANGUAGE sql IMMUTABLE STRICT
  AS $$
  SELECT app.pb_string(1, p_tenant::text)
      || app.pb_string(2, p_unit::text)
      || coalesce((SELECT string_agg(app.pb_string(3, g::text), ''::bytea ORDER BY g)
                     FROM (SELECT DISTINCT unnest(p_groups) AS g) d), ''::bytea)
$$;

-- Машины шууд бүлгүүд + бүх өвөг (эрэмбэлсэн). UNION нь модонд цикл байсан ч дуусна.
CREATE FUNCTION app.unit_group_closure(p_tenant uuid, p_unit uuid) RETURNS uuid[]
  LANGUAGE sql STABLE
  AS $$
  WITH RECURSIVE g AS (
    SELECT m.group_id AS id
      FROM public.unit_group_members m
     WHERE m.tenant_id = p_tenant AND m.unit_id = p_unit
    UNION
    SELECT p.parent_id
      FROM public.unit_groups p JOIN g ON p.id = g.id
     WHERE p.tenant_id = p_tenant AND p.parent_id IS NOT NULL
  )
  SELECT coalesce(array_agg(id ORDER BY id), '{}') FROM g
$$;

-- Машинуудын одоогийн олонлогийг outbox-д. Буцаах утга: бичсэн мөрийн тоо.
-- Зэрэгцээ: нэг машины гишүүнчлэлийг хоёр transaction зэрэг өөрчилбөл аль аль нь хуучин snapshot-оор тооцож,
-- compacted topic-д хуучирсан олонлог үлдэж болно (машин бүлгээс гарсан ч «гараагүй» → эрхгүй хэрэглэгчид
-- байршил очно). Тиймээс эхлээд машины мөрийг эрэмбээр түгжинэ (FOR NO KEY UPDATE — FK-ийн KEY SHARE-тэй
-- зөрчилдөхгүй): хоёр дахь нь эхнийх commit хийтэл хүлээж, VOLATILE функцийн дараагийн statement шинэ
-- snapshot-оор (эхнийхийн өөрчлөлтийг харж) тооцно, outbox-ийн id нь ч commit-ийн дарааллаар.
CREATE FUNCTION app.emit_unit_groups(p_tenant uuid, p_units uuid[]) RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  SELECT 1 FROM public.units
   WHERE tenant_id = p_tenant AND id = ANY (p_units)
   ORDER BY id
     FOR NO KEY UPDATE;
  WITH u AS (
    SELECT DISTINCT unnest(p_units) AS id
  ), x AS (
    SELECT u.id,
           CASE WHEN EXISTS (SELECT 1 FROM public.units un
                              WHERE un.tenant_id = p_tenant AND un.id = u.id AND un.status <> 'deleted')
                THEN app.unit_group_closure(p_tenant, u.id) ELSE '{}' END AS groups
      FROM u
  ), ins AS (
    INSERT INTO public.outbox (tenant_id, topic, message_key, payload)
    SELECT p_tenant, 'unit.groups', x.id::text,
           CASE WHEN cardinality(x.groups) = 0 THEN NULL
                ELSE app.unit_groups_payload(p_tenant, x.id, x.groups) END
      FROM x ORDER BY x.id
    RETURNING 1
  )
  SELECT count(*)::integer FROM ins
$$;

-- Одоогийн tenant-ийн бүх машиныг дахин бичнэ (анхны ачаалал, topic сэргээх). withTenant()-ийн дор дуудна.
CREATE FUNCTION app.resync_unit_groups() RETURNS integer
  LANGUAGE sql VOLATILE
  AS $$
  SELECT app.emit_unit_groups((SELECT app.current_tenant_id()), coalesce(array_agg(id), '{}'))
    FROM public.units
   WHERE tenant_id = (SELECT app.current_tenant_id())
$$;

-- unit_group_members: INSERT (changed = шинэ), DELETE (changed = хуучин) — нэг функц.
CREATE FUNCTION app.tg_unit_group_members_changed() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_unit_groups(c.tenant_id, array_agg(c.unit_id))
     FROM changed c GROUP BY c.tenant_id;
  RETURN NULL;
END $$;

CREATE FUNCTION app.tg_unit_group_members_updated() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_unit_groups(c.tenant_id, array_agg(c.unit_id))
     FROM (SELECT tenant_id, unit_id FROM old_rows UNION SELECT tenant_id, unit_id FROM new_rows) c
    GROUP BY c.tenant_id;
  RETURN NULL;
END $$;

-- unit_groups.parent_id өөрчлөгдөхөд: тухайн бүлгийн дэд модны бүх машин.
CREATE FUNCTION app.tg_unit_groups_reparented() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_unit_groups(s.tenant_id, array_agg(s.unit_id))
     FROM (
       WITH RECURSIVE moved AS (
         SELECT n.tenant_id, n.id
           FROM new_rows n JOIN old_rows o ON o.id = n.id
          WHERE n.parent_id IS DISTINCT FROM o.parent_id
       ), sub AS (
         SELECT tenant_id, id FROM moved
         UNION
         SELECT c.tenant_id, c.id
           FROM public.unit_groups c JOIN sub ON c.tenant_id = sub.tenant_id AND c.parent_id = sub.id
       )
       SELECT DISTINCT m.tenant_id, m.unit_id
         FROM public.unit_group_members m JOIN sub ON m.tenant_id = sub.tenant_id AND m.group_id = sub.id
     ) s
    GROUP BY s.tenant_id;
  RETURN NULL;
END $$;

-- units: устгасан ↔ устгаагүй болоход.
CREATE FUNCTION app.tg_units_deleted_changed() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM app.emit_unit_groups(n.tenant_id, array_agg(n.id))
     FROM new_rows n JOIN old_rows o ON o.id = n.id
    WHERE (n.status = 'deleted') IS DISTINCT FROM (o.status = 'deleted')
    GROUP BY n.tenant_id;
  RETURN NULL;
END $$;

-- Transition table-тэй trigger нэг event-тэй, багануудын жагсаалтгүй байх ёстой (PostgreSQL-ийн хязгаар).
CREATE TRIGGER unit_group_members_outbox_ins AFTER INSERT ON unit_group_members
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_unit_group_members_changed();
CREATE TRIGGER unit_group_members_outbox_del AFTER DELETE ON unit_group_members
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.tg_unit_group_members_changed();
CREATE TRIGGER unit_group_members_outbox_upd AFTER UPDATE ON unit_group_members
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_unit_group_members_updated();
CREATE TRIGGER unit_groups_outbox_reparent AFTER UPDATE ON unit_groups
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_unit_groups_reparented();
CREATE TRIGGER units_outbox_deleted AFTER UPDATE ON units
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_units_deleted_changed();

REVOKE EXECUTE ON FUNCTION
  app.pb_string(integer, text), app.unit_groups_payload(uuid, uuid, uuid[]), app.unit_group_closure(uuid, uuid),
  app.emit_unit_groups(uuid, uuid[]), app.resync_unit_groups(),
  app.tg_unit_group_members_changed(), app.tg_unit_group_members_updated(), app.tg_unit_groups_reparented(),
  app.tg_units_deleted_changed()
  FROM PUBLIC;
-- Trigger-ийн функцийг гүйцэтгэхэд EXECUTE шалгагдахгүй, харин доторх дуудлагад gps_app-д хэрэгтэй.
GRANT EXECUTE ON FUNCTION
  app.pb_string(integer, text), app.unit_groups_payload(uuid, uuid, uuid[]), app.unit_group_closure(uuid, uuid),
  app.emit_unit_groups(uuid, uuid[]), app.resync_unit_groups()
  TO gps_app;

-- migrate:down
DROP TRIGGER units_outbox_deleted ON units;
DROP TRIGGER unit_groups_outbox_reparent ON unit_groups;
DROP TRIGGER unit_group_members_outbox_upd ON unit_group_members;
DROP TRIGGER unit_group_members_outbox_del ON unit_group_members;
DROP TRIGGER unit_group_members_outbox_ins ON unit_group_members;
DROP FUNCTION app.tg_units_deleted_changed();
DROP FUNCTION app.tg_unit_groups_reparented();
DROP FUNCTION app.tg_unit_group_members_updated();
DROP FUNCTION app.tg_unit_group_members_changed();
DROP FUNCTION app.resync_unit_groups();
DROP FUNCTION app.emit_unit_groups(uuid, uuid[]);
DROP FUNCTION app.unit_group_closure(uuid, uuid);
DROP FUNCTION app.unit_groups_payload(uuid, uuid, uuid[]);
DROP FUNCTION app.pb_string(integer, text);
-- Нийтлэгдээгүй unit.groups мөрийг хаяна (relay хуучин схемд таних topic-гүй). FORCE RLS тул superuser биш эзэнд
-- мөр харагдахгүй байж болно — тиймээс CHECK-ийг NOT VALID-аар: байгаа мөр үлдсэн ч migration буцна.
DELETE FROM outbox WHERE topic = 'unit.groups' AND published_at IS NULL;
ALTER TABLE outbox DROP CONSTRAINT outbox_topic_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_topic_check CHECK (topic IN ('device.registry', 'integration.events'))
  NOT VALID;
