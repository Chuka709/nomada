-- M09 [P1]: системийн зарлал, шинэчлэлийн мэдээ. Манай ажилтан админ вэбээс бичнэ, бүх харилцагчийн хэрэглэгчид вэбдээ харна.
-- Дарааллаар: энэ migration → API, админ API → вэбүүд.

-- migrate:up
CREATE TABLE app.announcements (
  id         uuid        PRIMARY KEY,
  -- release: шинэчлэлийн мэдээ (зөвхөн мэдээний хуудсанд); notice, maintenance: `until` хүртэл бүх хуудасны дээд талд.
  kind       text        NOT NULL CHECK (kind IN ('release', 'notice', 'maintenance')),
  title      text        NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 120),
  body       text        NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 5000),
  -- NULL — ноорог; ирээдүйд — товлосон.
  publish_at timestamptz,
  -- Засварын ажил: work_from … until.
  work_from  timestamptz,
  until      timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid        NOT NULL REFERENCES platform.staff (id),
  CHECK ((kind = 'release') = (until IS NULL)),
  CHECK ((kind = 'maintenance') = (work_from IS NOT NULL)),
  CHECK (until > work_from),
  CHECK (until > publish_at)
);
CREATE INDEX announcements_publish_idx ON app.announcements (publish_at DESC) WHERE publish_at IS NOT NULL;
ALTER TABLE app.announcements ENABLE ROW LEVEL SECURITY;
CREATE POLICY platform_owner_all ON app.announcements TO gps_platform_owner USING (true) WITH CHECK (true);
-- Харилцагч ноорог, товлосон зарлалыг хэзээ ч харахгүй.
CREATE POLICY published ON app.announcements FOR SELECT TO gps_app USING (publish_at <= now());
GRANT SELECT, INSERT, UPDATE, DELETE ON app.announcements TO gps_platform_owner;
GRANT SELECT (id, kind, title, body, publish_at, work_from, until) ON app.announcements TO gps_app;

-- Уншсан: хүн бүрд, аль ч төхөөрөмж дээр нь адил.
CREATE TABLE announcement_reads (
  tenant_id       uuid        NOT NULL,
  user_id         uuid        NOT NULL,
  announcement_id uuid        NOT NULL REFERENCES app.announcements (id) ON DELETE CASCADE,
  read_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, announcement_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX announcement_reads_announcement_idx ON announcement_reads (announcement_id);
ALTER TABLE announcement_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE announcement_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON announcement_reads TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id())) WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY platform_owner_all ON announcement_reads TO gps_platform_owner USING (true) WITH CHECK (true);
CREATE POLICY purge_writer_read ON announcement_reads FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON announcement_reads FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
GRANT SELECT, INSERT (tenant_id, user_id, announcement_id) ON announcement_reads TO gps_app;
GRANT SELECT, DELETE ON announcement_reads TO gps_platform_owner, gps_purge_writer;

-- ---------- Манай ажилтан ----------
CREATE FUNCTION platform.need_announcement_staff(p_staff uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support']) THEN
    RAISE EXCEPTION 'announcement: эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
END $$;

-- Ноорог, товлосон нь эхэнд, дараа нь шинээсээ. p_id: зөвхөн нэгийг.
CREATE FUNCTION platform.announcements(p_staff uuid, p_id uuid)
  RETURNS TABLE (id uuid, kind text, title text, body text, publish_at timestamptz, work_from timestamptz, until timestamptz,
                 state text, readers bigint, updated_at timestamptz, updated_by text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM platform.need_announcement_staff(p_staff);
  RETURN QUERY
  SELECT a.id, a.kind, a.title, a.body, a.publish_at, a.work_from, a.until,
         CASE WHEN a.publish_at IS NULL THEN 'draft' WHEN a.publish_at > now() THEN 'scheduled' WHEN a.until <= now() THEN 'ended' ELSE 'live' END,
         (SELECT count(*) FROM public.announcement_reads r WHERE r.announcement_id = a.id), a.updated_at, f.display_name
    FROM app.announcements a JOIN platform.staff f ON f.id = a.updated_by
   WHERE p_id IS NULL OR a.id = p_id
   ORDER BY a.publish_at DESC NULLS FIRST, a.updated_at DESC, a.id
   LIMIT 200;
END $$;

-- Үүсгэх (ноорог) эсвэл засах. Нийтлэгдсэнийг засвал уншсан тэмдэглэгээ хэвээр: үсгийн алдаа, хугацаа засахад дахин гарахгүй.
CREATE FUNCTION platform.save_announcement(p_staff uuid, p_id uuid, p_kind text, p_title text, p_body text, p_from timestamptz, p_until timestamptz)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  o jsonb;
  n jsonb;
BEGIN
  PERFORM platform.need_announcement_staff(p_staff);
  SELECT to_jsonb(a) INTO o FROM app.announcements a WHERE a.id = p_id FOR UPDATE;
  INSERT INTO app.announcements AS a (id, kind, title, body, work_from, until, updated_by)
  VALUES (p_id, p_kind, btrim(p_title), btrim(p_body), p_from, p_until, p_staff)
  ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, title = excluded.title, body = excluded.body, work_from = excluded.work_from,
    until = excluded.until, updated_by = excluded.updated_by, updated_at = now()
  RETURNING to_jsonb(a) INTO n;
  PERFORM platform.audit(p_staff, CASE WHEN o IS NULL THEN 'announcement.create' ELSE 'announcement.update' END, NULL,
                         'announcement', p_id::text, 'Зарлал: ' || btrim(p_title), o, n);
END $$;

-- p_at NULL — одоо. Буцааж аваад дахин нийтэлсэн нь бүх хүнд шинээр гарна.
CREATE FUNCTION platform.publish_announcement(p_staff uuid, p_id uuid, p_at timestamptz) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  a app.announcements%ROWTYPE;
  v_at timestamptz := greatest(coalesce(p_at, now()), now());
BEGIN
  PERFORM platform.need_announcement_staff(p_staff);
  SELECT * INTO a FROM app.announcements x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'announcement: олдсонгүй' USING ERRCODE = 'P0002'; END IF;
  IF a.publish_at <= now() THEN RAISE EXCEPTION 'announcement: нийтлэгдсэн' USING ERRCODE = '55000'; END IF;
  DELETE FROM public.announcement_reads r WHERE r.announcement_id = p_id;
  UPDATE app.announcements x SET publish_at = v_at, updated_by = p_staff, updated_at = now() WHERE x.id = p_id;
  PERFORM platform.audit(p_staff, 'announcement.publish', NULL, 'announcement', p_id::text, 'Зарлал: ' || a.title,
                         jsonb_build_object('publish_at', a.publish_at), jsonb_build_object('publish_at', v_at));
END $$;

-- Буцааж авах: ноорог болно, харилцагчдад харагдахаа болино.
CREATE FUNCTION platform.withdraw_announcement(p_staff uuid, p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  a app.announcements%ROWTYPE;
BEGIN
  PERFORM platform.need_announcement_staff(p_staff);
  SELECT * INTO a FROM app.announcements x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'announcement: олдсонгүй' USING ERRCODE = 'P0002'; END IF;
  IF a.publish_at IS NULL THEN RETURN; END IF;
  UPDATE app.announcements x SET publish_at = NULL, updated_by = p_staff, updated_at = now() WHERE x.id = p_id;
  PERFORM platform.audit(p_staff, 'announcement.withdraw', NULL, 'announcement', p_id::text, 'Зарлал: ' || a.title,
                         jsonb_build_object('publish_at', a.publish_at), jsonb_build_object('publish_at', NULL));
END $$;

-- Зөвхөн ноорог устана: харилцагчид харсан зүйлийг эхлээд буцааж авна.
CREATE FUNCTION platform.delete_announcement(p_staff uuid, p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  a app.announcements%ROWTYPE;
BEGIN
  PERFORM platform.need_announcement_staff(p_staff);
  SELECT * INTO a FROM app.announcements x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'announcement: олдсонгүй' USING ERRCODE = 'P0002'; END IF;
  IF a.publish_at IS NOT NULL THEN RAISE EXCEPTION 'announcement: ноорог биш' USING ERRCODE = '55000'; END IF;
  DELETE FROM app.announcements x WHERE x.id = p_id;
  PERFORM platform.audit(p_staff, 'announcement.delete', NULL, 'announcement', p_id::text, 'Зарлал: ' || a.title, to_jsonb(a), NULL);
END $$;

GRANT CREATE ON SCHEMA platform TO gps_platform_owner;
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['platform.need_announcement_staff(uuid)', 'platform.announcements(uuid, uuid)',
    'platform.save_announcement(uuid, uuid, text, text, text, timestamptz, timestamptz)',
    'platform.publish_announcement(uuid, uuid, timestamptz)', 'platform.withdraw_announcement(uuid, uuid)',
    'platform.delete_announcement(uuid, uuid)'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_platform_owner', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA platform FROM gps_platform_owner;
SET LOCAL ROLE gps_platform_owner;
GRANT EXECUTE ON FUNCTION platform.announcements(uuid, uuid),
  platform.save_announcement(uuid, uuid, text, text, text, timestamptz, timestamptz),
  platform.publish_announcement(uuid, uuid, timestamptz), platform.withdraw_announcement(uuid, uuid),
  platform.delete_announcement(uuid, uuid) TO gps_platform;
RESET ROLE;

-- Гэрээ дуусахад хамт устана (хэрэглэгчээс өмнө).
DO $do$
DECLARE
  v_def text := pg_get_functiondef('app.tenant_purge_tables()'::regprocedure);
  v_old text := $q$'support_mails', $q$;
BEGIN
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'tenant_purge_tables: солих мөр яг нэг удаа олдсонгүй';
  END IF;
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(v_def, v_old, $q$'announcement_reads', $q$ || v_old);
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;

-- migrate:down
DO $do$
BEGIN
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(pg_get_functiondef('app.tenant_purge_tables()'::regprocedure), $q$'announcement_reads', $q$, '');
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;
DROP FUNCTION platform.delete_announcement(uuid, uuid), platform.withdraw_announcement(uuid, uuid),
  platform.publish_announcement(uuid, uuid, timestamptz),
  platform.save_announcement(uuid, uuid, text, text, text, timestamptz, timestamptz),
  platform.announcements(uuid, uuid), platform.need_announcement_staff(uuid);
DROP TABLE announcement_reads, app.announcements;
