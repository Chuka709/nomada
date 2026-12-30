-- M09 [P1]: туршилтын функцийг байгууллагаар асаах (ADR-0029). Тодорхойлолт нь кодонд (api/src/access/flags.ts).
-- Дарааллаар: энэ migration → API, админ API → админ вэб.

-- migrate:up
CREATE DOMAIN app.flag AS text CONSTRAINT flag_key CHECK (VALUE ~ '^[a-z][a-z0-9_]{1,39}$');

-- Мөр байхгүй бол бүгдэд нээгээгүй.
CREATE TABLE app.feature_flags (
  key        app.flag    PRIMARY KEY,
  everyone   boolean     NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid        NOT NULL REFERENCES platform.staff (id)
);
GRANT SELECT, INSERT, UPDATE ON app.feature_flags TO gps_platform_owner;
GRANT SELECT (key, everyone) ON app.feature_flags TO gps_app;

CREATE TABLE tenant_flags (
  tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  flag       app.flag    NOT NULL,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  enabled_by uuid        NOT NULL REFERENCES platform.staff (id),
  PRIMARY KEY (tenant_id, flag)
);
ALTER TABLE tenant_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_flags FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_flags TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id())) WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
CREATE POLICY platform_owner_all ON tenant_flags TO gps_platform_owner USING (true) WITH CHECK (true);
CREATE POLICY purge_writer_read ON tenant_flags FOR SELECT TO gps_purge_writer USING (true);
CREATE POLICY purge_writer_delete ON tenant_flags FOR DELETE TO gps_purge_writer USING (app.tenant_purging(tenant_id));
REVOKE ALL ON tenant_flags FROM PUBLIC, gps_app;
GRANT SELECT (tenant_id, flag) ON tenant_flags TO gps_app;
GRANT SELECT, INSERT, DELETE ON tenant_flags TO gps_platform_owner;
GRANT SELECT, DELETE ON tenant_flags TO gps_purge_writer;

CREATE FUNCTION platform.need_flag_staff(p_staff uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support']) THEN
    RAISE EXCEPTION 'flag: эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
END $$;

-- Санд бүртгэлтэй түлхүүр бүр. tenants: асаасан байгууллагууд [{id, name}].
CREATE FUNCTION platform.flags(p_staff uuid) RETURNS TABLE (key text, everyone boolean, tenants jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  PERFORM platform.need_flag_staff(p_staff);
  RETURN QUERY
  SELECT coalesce(f.key, x.flag)::text, coalesce(f.everyone, false), coalesce(x.tenants, '[]'::jsonb)
    FROM app.feature_flags f
    FULL JOIN (SELECT tf.flag, jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY t.name, t.id) AS tenants
                 FROM public.tenant_flags tf JOIN public.tenants t ON t.id = tf.tenant_id GROUP BY tf.flag) x ON x.flag = f.key;
END $$;

-- p_tenant NULL: бүгдэд. p_title: түүхэнд нэр нь үлдэнэ, түлхүүр кодоос арилсны дараа ч. Өөрчлөлтгүй бол аудитгүй, false.
CREATE FUNCTION platform.set_flag(p_staff uuid, p_key text, p_title text, p_tenant uuid, p_on boolean, p_reason text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  PERFORM platform.need_flag_staff(p_staff);
  IF p_tenant IS NULL THEN
    INSERT INTO app.feature_flags AS f (key, everyone, updated_by) VALUES (p_key, p_on, p_staff)
    ON CONFLICT (key) DO UPDATE SET everyone = excluded.everyone, updated_by = excluded.updated_by, updated_at = now()
     WHERE f.everyone <> excluded.everyone;
  ELSE
    PERFORM 1 FROM public.tenants t WHERE t.id = p_tenant;
    IF NOT FOUND THEN RAISE EXCEPTION 'flag: харилцагч олдсонгүй' USING ERRCODE = 'P0002'; END IF;
    IF p_on THEN
      INSERT INTO public.tenant_flags (tenant_id, flag, enabled_by) VALUES (p_tenant, p_key, p_staff) ON CONFLICT DO NOTHING;
    ELSE
      DELETE FROM public.tenant_flags x WHERE x.tenant_id = p_tenant AND x.flag = p_key;
    END IF;
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RETURN false; END IF;
  PERFORM platform.audit(p_staff, CASE WHEN p_on THEN 'flag.enable' ELSE 'flag.disable' END, p_tenant, 'flag', p_key, p_reason,
                         NULL, jsonb_build_object('title', p_title, 'everyone', p_tenant IS NULL));
  RETURN true;
END $$;

GRANT CREATE ON SCHEMA platform TO gps_platform_owner;
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['platform.need_flag_staff(uuid)', 'platform.flags(uuid)',
    'platform.set_flag(uuid, text, text, uuid, boolean, text)'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_platform_owner', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA platform FROM gps_platform_owner;
SET LOCAL ROLE gps_platform_owner;
GRANT EXECUTE ON FUNCTION platform.flags(uuid), platform.set_flag(uuid, text, text, uuid, boolean, text) TO gps_platform;
RESET ROLE;

-- Гэрээ дуусахад хамт устана.
DO $do$
DECLARE
  v_def text := pg_get_functiondef('app.tenant_purge_tables()'::regprocedure);
  v_old text := $q$'support_mails', $q$;
BEGIN
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'tenant_purge_tables: солих мөр яг нэг удаа олдсонгүй';
  END IF;
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(v_def, v_old, v_old || $q$'tenant_flags', $q$);
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;

-- migrate:down
DO $do$
BEGIN
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT TRUE, SET TRUE', current_user);
  EXECUTE replace(pg_get_functiondef('app.tenant_purge_tables()'::regprocedure), $q$'tenant_flags', $q$, '');
  EXECUTE format('GRANT gps_purge_writer TO %I WITH INHERIT FALSE, SET TRUE', current_user);
END $do$;
DROP FUNCTION platform.set_flag(uuid, text, text, uuid, boolean, text), platform.flags(uuid), platform.need_flag_staff(uuid);
DROP TABLE tenant_flags, app.feature_flags;
DROP DOMAIN app.flag;
