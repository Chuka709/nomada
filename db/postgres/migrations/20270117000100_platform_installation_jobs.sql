-- Платформын дэмжлэг харилцагчийн өмнөөс суурилуулалтын ажил үүсгэнэ (ADR-0023, хэрэгжүүлэх дараалал 3; ADR-0016).
--
-- Үүрэг: support, super_admin. Функц бүр байгууллагаа аргументаар авч, platform.audit_log-д бичнэ. Өөрчлөлт бүрд
-- шалтгаан заавал; уншилт (жагсаалт, хайлт) шалтгаангүй, `dlq.read`-тэй адил.
-- Дүрэм нь харилцагчийн API-тай ижил (api/src/install/jobs.controller.ts): 30 хоног, 100 машин, холбоос 24 цаг,
-- PIN шинэчлэх холбоос нэг утсанд хоногт 3. Token-ийг API үүсгэнэ: санд, аудитад зөвхөн hash, эсвэл огт орохгүй.
--
-- Харилцагч `by_support`-оор хэн үүсгэснийг харна, өөрөө цуцалж чадна. Ажилтны нэр харилцагчид харагдахгүй.

-- migrate:up
-- gps_app уншина, бичихгүй: INSERT эрх нь баганаар олгогдсон.
ALTER TABLE installation_jobs ADD COLUMN by_support boolean NOT NULL DEFAULT false;

GRANT SELECT (name, plate_number, type) ON units TO gps_platform_owner;
GRANT SELECT (id, tenant_id, status, by_support, installer_name, installer_login, installer_id, accepted_at, detached_at, note,
              new_unit_limit, expires_at, closed_at, created_at, result_note),
      INSERT (tenant_id, by_support, installer_name, installer_login, note, new_unit_limit, expires_at),
      UPDATE (status, closed_at, expires_at) ON installation_jobs TO gps_platform_owner;
GRANT SELECT (tenant_id, job_id, unit_id, finished_at), INSERT (tenant_id, job_id, unit_id) ON installation_job_units TO gps_platform_owner;
GRANT SELECT (tenant_id, job_id, reset_pin, expires_at, used_at, revoked_at, created_at),
      INSERT (tenant_id, job_id, token_hash, reset_pin, expires_at),
      UPDATE (revoked_at) ON installation_invites TO gps_platform_owner;
CREATE POLICY platform_owner_all ON installation_jobs TO gps_platform_owner USING (true) WITH CHECK (true);
CREATE POLICY platform_owner_all ON installation_job_units TO gps_platform_owner USING (true) WITH CHECK (true);
CREATE POLICY platform_owner_all ON installation_invites TO gps_platform_owner USING (true) WITH CHECK (true);

-- Дотоод: үүрэг, шалтгаан. Доорх функц бүр эхэнд нь дуудна.
CREATE FUNCTION platform.need_support(p_staff uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT platform.staff_role_in(p_staff, ARRAY['super_admin', 'support']) THEN
    RAISE EXCEPTION 'support: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
END $$;
CREATE FUNCTION platform.need_support(p_staff uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_support(p_staff);
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'support: шалтгаан (3–1000 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
END $$;

-- Машиныг дугаар, нэрээр олох: ажилд, танигдаагүй төхөөрөмж оноход id хэрэгтэй. Бүх машиныг жагсаахгүй: хайлт заавал.
CREATE FUNCTION platform.search_units(p_staff uuid, p_tenant uuid, p_query text)
  RETURNS TABLE (id uuid, name text, plate_number text, type text, status text, device_identifier text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_q text := lower(regexp_replace(coalesce(p_query, ''), '[\s-]', '', 'g'));
BEGIN
  PERFORM platform.need_support(p_staff);
  IF length(v_q) NOT BETWEEN 2 AND 64 THEN
    RAISE EXCEPTION 'search_units: хайлт (2–64 тэмдэгт)' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = p_tenant) THEN
    RAISE EXCEPTION 'search_units: харилцагч олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  PERFORM platform.audit(p_staff, 'units.search', p_tenant, 'unit', NULL, NULL, NULL, jsonb_build_object('query', p_query));
  RETURN QUERY
  SELECT u.id, u.name, u.plate_number, u.type, u.status,
         (SELECT d.device_identifier FROM public.devices d WHERE d.tenant_id = u.tenant_id AND d.unit_id = u.id AND d.removed_at IS NULL)
    FROM public.units u
   WHERE u.tenant_id = p_tenant AND u.status <> 'deleted'
     AND (strpos(lower(regexp_replace(u.name, '[\s-]', '', 'g')), v_q) > 0
          OR strpos(lower(regexp_replace(coalesce(u.plate_number, ''), '[\s-]', '', 'g')), v_q) > 0)
   ORDER BY u.name, u.id
   LIMIT 50;
END $$;

-- Дотоод: харилцагчийн API-ийн `InstallationJob`-той ижил утга. Эрх шалгахгүй тул gps_platform шууд дуудахгүй.
CREATE FUNCTION platform.installation_job_rows(p_tenant uuid, p_job uuid, p_open boolean, p_after uuid, p_limit integer)
  RETURNS TABLE (id uuid, status text, over boolean, by_support boolean, installer_name text, installer_login text, note text,
                 new_unit_limit integer, expires_at timestamptz, expires_on text, linked boolean, accepted_at timestamptz,
                 detached_at timestamptz, closed_at timestamptz, created_at timestamptz, result_note text, finished_units integer,
                 invite_expires_at timestamptz, units json)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT j.id, j.status, j.expires_at <= now(), j.by_support, j.installer_name, j.installer_login, j.note, j.new_unit_limit, j.expires_at,
         to_char((j.expires_at - interval '1 second') AT TIME ZONE t.timezone, 'YYYY-MM-DD'),
         j.installer_id IS NOT NULL, j.accepted_at, j.detached_at, j.closed_at, j.created_at, j.result_note,
         (SELECT count(*)::integer FROM public.installation_job_units ju JOIN public.units u ON u.tenant_id = ju.tenant_id AND u.id = ju.unit_id
           WHERE ju.tenant_id = j.tenant_id AND ju.job_id = j.id AND u.status <> 'deleted' AND ju.finished_at IS NOT NULL),
         (SELECT i.expires_at FROM public.installation_invites i WHERE i.tenant_id = j.tenant_id AND i.job_id = j.id
             AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()),
         coalesce((SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number) ORDER BY u.name, u.id)
            FROM public.installation_job_units ju JOIN public.units u ON u.tenant_id = ju.tenant_id AND u.id = ju.unit_id
           WHERE ju.tenant_id = j.tenant_id AND ju.job_id = j.id AND u.status <> 'deleted'), '[]')
    FROM public.installation_jobs j JOIN public.tenants t ON t.id = j.tenant_id
   WHERE j.tenant_id = p_tenant AND (p_job IS NULL OR j.id = p_job)
     AND (p_open IS NULL OR (j.status = 'open' AND j.expires_at > now()) = p_open)
     AND (p_after IS NULL OR (j.created_at, j.id) <
          (SELECT a.created_at, a.id FROM public.installation_jobs a WHERE a.tenant_id = p_tenant AND a.id = p_after))
   ORDER BY j.created_at DESC, j.id DESC
   LIMIT p_limit
$$;

CREATE FUNCTION platform.list_installation_jobs(p_staff uuid, p_tenant uuid, p_open boolean, p_after uuid, p_limit integer)
  RETURNS TABLE (id uuid, status text, over boolean, by_support boolean, installer_name text, installer_login text, note text,
                 new_unit_limit integer, expires_at timestamptz, expires_on text, linked boolean, accepted_at timestamptz,
                 detached_at timestamptz, closed_at timestamptz, created_at timestamptz, result_note text, finished_units integer,
                 invite_expires_at timestamptz, units json)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_support(p_staff);
  IF NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = p_tenant) THEN
    RAISE EXCEPTION 'list_installation_jobs: харилцагч олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  PERFORM platform.audit(p_staff, 'installation_job.list', p_tenant, 'installation_job', NULL, NULL, NULL,
                         jsonb_build_object('open', p_open));
  RETURN QUERY SELECT * FROM platform.installation_job_rows(p_tenant, NULL, p_open, p_after, least(greatest(p_limit, 1), 101));
END $$;

-- Дотоод: дуусах өдрийн төгсгөл, байгууллагын цагаар. Өнөөдрөөс 30 хоногт багтана.
CREATE FUNCTION platform.installation_expiry(p_tenant uuid, p_day date) RETURNS timestamptz
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_at timestamptz;
BEGIN
  SELECT (p_day + 1)::timestamp AT TIME ZONE t.timezone INTO v_at FROM public.tenants t
   WHERE t.id = p_tenant AND p_day - (now() AT TIME ZONE t.timezone)::date BETWEEN 0 AND 30;
  IF v_at IS NULL THEN
    RAISE EXCEPTION 'expires_on: өнөөдрөөс 30 хоногийн дотор' USING ERRCODE = '22023';
  END IF;
  RETURN v_at;
END $$;

-- Дотоод: нээлттэй ажлыг түгжинэ.
CREATE FUNCTION platform.lock_installation_job(p_tenant uuid, p_job uuid)
  RETURNS TABLE (login text, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v record;
BEGIN
  SELECT j.status, j.installer_login, j.expires_at INTO v FROM public.installation_jobs j
   WHERE j.tenant_id = p_tenant AND j.id = p_job FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'installation_job: ажил олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  IF v.status <> 'open' THEN
    RAISE EXCEPTION 'installation_job: ажил хаагдсан' USING ERRCODE = '55000';
  END IF;
  RETURN QUERY SELECT v.installer_login, v.expires_at;
END $$;

CREATE FUNCTION platform.create_installation_job(p_staff uuid, p_tenant uuid, p_name text, p_login text, p_units uuid[],
                                                 p_new_units integer, p_note text, p_day date, p_hash bytea, p_reason text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_units uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_units, '{}')) AS x WHERE x IS NOT NULL);
  v_status text;
  v_until timestamptz;
  v_id uuid;
  v_n integer;
BEGIN
  PERFORM platform.need_support(p_staff, p_reason);
  SELECT t.status INTO v_status FROM public.tenants t WHERE t.id = p_tenant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'create_installation_job: харилцагч олдсонгүй' USING ERRCODE = 'P0002';
  END IF;
  -- Блоклосон харилцагчийн ажил суурилуулагчид харагддаггүй (app.installer_jobs).
  IF v_status <> 'active' THEN
    RAISE EXCEPTION 'create_installation_job: харилцагч идэвхгүй (%)', v_status USING ERRCODE = '55000';
  END IF;
  IF cardinality(v_units) > 100 OR p_new_units IS NULL OR (cardinality(v_units) = 0 AND p_new_units = 0) THEN
    RAISE EXCEPTION 'create_installation_job: 1–100 машин эсвэл шинэ машины тоо' USING ERRCODE = '22023';
  END IF;
  v_until := platform.installation_expiry(p_tenant, p_day);
  INSERT INTO public.installation_jobs (tenant_id, by_support, installer_name, installer_login, note, new_unit_limit, expires_at)
  VALUES (p_tenant, true, btrim(p_name), p_login, nullif(btrim(p_note), ''), p_new_units, v_until)
  RETURNING id INTO v_id;
  INSERT INTO public.installation_job_units (tenant_id, job_id, unit_id)
  SELECT p_tenant, v_id, u.id FROM public.units u
   WHERE u.tenant_id = p_tenant AND u.id = ANY (v_units) AND u.status <> 'deleted';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> cardinality(v_units) THEN
    RAISE EXCEPTION 'create_installation_job: машин олдсонгүй' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.installation_invites (tenant_id, job_id, token_hash, reset_pin, expires_at)
  VALUES (p_tenant, v_id, p_hash, false, now() + interval '24 hours');
  PERFORM platform.audit(p_staff, 'installation_job.create', p_tenant, 'installation_job', v_id::text, btrim(p_reason), NULL,
                         jsonb_build_object('installer_name', btrim(p_name), 'installer_login', p_login, 'unit_ids', v_units,
                                            'new_unit_limit', p_new_units, 'expires_at', v_until));
  RETURN v_id;
END $$;

CREATE FUNCTION platform.extend_installation_job(p_staff uuid, p_tenant uuid, p_job uuid, p_day date, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_job record;
  v_until timestamptz;
BEGIN
  PERFORM platform.need_support(p_staff, p_reason);
  SELECT * INTO v_job FROM platform.lock_installation_job(p_tenant, p_job);
  v_until := platform.installation_expiry(p_tenant, p_day);
  UPDATE public.installation_jobs SET expires_at = v_until WHERE tenant_id = p_tenant AND id = p_job;
  PERFORM platform.audit(p_staff, 'installation_job.extend', p_tenant, 'installation_job', p_job::text, btrim(p_reason),
                         jsonb_build_object('expires_at', v_job.expires_at), jsonb_build_object('expires_at', v_until));
END $$;

-- Шинэ холбоос: өмнөх нь хүчингүй. PIN шинэчлэх хязгаарыг харилцагчийн холбоостой хамт тоолно (ижил түгжээ).
CREATE FUNCTION platform.invite_installer(p_staff uuid, p_tenant uuid, p_job uuid, p_hash bytea, p_reset boolean, p_reason text)
  RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_job record;
  v_until timestamptz := now() + interval '24 hours';
BEGIN
  PERFORM platform.need_support(p_staff, p_reason);
  SELECT * INTO v_job FROM platform.lock_installation_job(p_tenant, p_job);
  IF v_job.expires_at <= now() THEN
    RAISE EXCEPTION 'invite_installer: ажлын хугацаа дууссан, эхлээд сунгана уу' USING ERRCODE = '55000';
  END IF;
  IF p_reset THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('installer_reset:' || p_tenant::text || ':' || v_job.login, 0));
    IF (SELECT count(*) FROM public.installation_invites i
          JOIN public.installation_jobs j ON j.tenant_id = i.tenant_id AND j.id = i.job_id
         WHERE i.tenant_id = p_tenant AND j.installer_login = v_job.login AND i.reset_pin
           AND i.created_at > now() - interval '1 day') >= 3 THEN
      RAISE EXCEPTION 'invite_installer: нэг хүний PIN-ийг хоногт 3 хүртэл удаа шинэчилнэ' USING ERRCODE = '54000';
    END IF;
  END IF;
  UPDATE public.installation_invites SET revoked_at = now() WHERE tenant_id = p_tenant AND job_id = p_job AND revoked_at IS NULL;
  INSERT INTO public.installation_invites (tenant_id, job_id, token_hash, reset_pin, expires_at)
  VALUES (p_tenant, p_job, p_hash, p_reset, v_until);
  PERFORM platform.audit(p_staff, 'installation_job.invite', p_tenant, 'installation_job', p_job::text, btrim(p_reason), NULL,
                         jsonb_build_object('reset_pin', p_reset, 'expires_at', v_until));
  RETURN v_until;
END $$;

CREATE FUNCTION platform.cancel_installation_job(p_staff uuid, p_tenant uuid, p_job uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_support(p_staff, p_reason);
  PERFORM platform.lock_installation_job(p_tenant, p_job);
  UPDATE public.installation_jobs SET status = 'cancelled', closed_at = now() WHERE tenant_id = p_tenant AND id = p_job;
  UPDATE public.installation_invites SET revoked_at = now() WHERE tenant_id = p_tenant AND job_id = p_job AND revoked_at IS NULL;
  PERFORM platform.audit(p_staff, 'installation_job.cancel', p_tenant, 'installation_job', p_job::text, btrim(p_reason), NULL, NULL);
END $$;

-- Үүсгэсэн, сунгасан ажлыг хариунд буцаах. Дээрх үйлдлийн аудит хангалттай тул тусад нь бичихгүй.
CREATE FUNCTION platform.get_installation_job(p_staff uuid, p_tenant uuid, p_job uuid)
  RETURNS TABLE (id uuid, status text, over boolean, by_support boolean, installer_name text, installer_login text, note text,
                 new_unit_limit integer, expires_at timestamptz, expires_on text, linked boolean, accepted_at timestamptz,
                 detached_at timestamptz, closed_at timestamptz, created_at timestamptz, result_note text, finished_units integer,
                 invite_expires_at timestamptz, units json)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM platform.need_support(p_staff);
  RETURN QUERY SELECT * FROM platform.installation_job_rows(p_tenant, p_job, NULL, NULL, 1);
END $$;

DO $$
DECLARE
  f text;
  inner_fns text[] := ARRAY[
    'platform.need_support(uuid)',
    'platform.need_support(uuid, text)',
    'platform.installation_job_rows(uuid, uuid, boolean, uuid, integer)',
    'platform.installation_expiry(uuid, date)',
    'platform.lock_installation_job(uuid, uuid)'];
  api_fns text[] := ARRAY[
    'platform.search_units(uuid, uuid, text)',
    'platform.list_installation_jobs(uuid, uuid, boolean, uuid, integer)',
    'platform.get_installation_job(uuid, uuid, uuid)',
    'platform.create_installation_job(uuid, uuid, text, text, uuid[], integer, text, date, bytea, text)',
    'platform.extend_installation_job(uuid, uuid, uuid, date, text)',
    'platform.invite_installer(uuid, uuid, uuid, bytea, boolean, text)',
    'platform.cancel_installation_job(uuid, uuid, uuid, text)'];
BEGIN
  FOREACH f IN ARRAY inner_fns || api_fns LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO gps_platform_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY api_fns LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO gps_platform', f);
  END LOOP;
END $$;

-- migrate:down
DROP FUNCTION platform.cancel_installation_job(uuid, uuid, uuid, text);
DROP FUNCTION platform.invite_installer(uuid, uuid, uuid, bytea, boolean, text);
DROP FUNCTION platform.extend_installation_job(uuid, uuid, uuid, date, text);
DROP FUNCTION platform.create_installation_job(uuid, uuid, text, text, uuid[], integer, text, date, bytea, text);
DROP FUNCTION platform.get_installation_job(uuid, uuid, uuid);
DROP FUNCTION platform.list_installation_jobs(uuid, uuid, boolean, uuid, integer);
DROP FUNCTION platform.search_units(uuid, uuid, text);
DROP FUNCTION platform.lock_installation_job(uuid, uuid);
DROP FUNCTION platform.installation_expiry(uuid, date);
DROP FUNCTION platform.installation_job_rows(uuid, uuid, boolean, uuid, integer);
DROP FUNCTION platform.need_support(uuid, text);
DROP FUNCTION platform.need_support(uuid);
DROP POLICY platform_owner_all ON installation_invites;
DROP POLICY platform_owner_all ON installation_job_units;
DROP POLICY platform_owner_all ON installation_jobs;
REVOKE SELECT (tenant_id, job_id, reset_pin, expires_at, used_at, revoked_at, created_at),
       INSERT (tenant_id, job_id, token_hash, reset_pin, expires_at),
       UPDATE (revoked_at) ON installation_invites FROM gps_platform_owner;
REVOKE SELECT (tenant_id, job_id, unit_id, finished_at), INSERT (tenant_id, job_id, unit_id) ON installation_job_units FROM gps_platform_owner;
REVOKE SELECT (id, tenant_id, status, by_support, installer_name, installer_login, installer_id, accepted_at, detached_at, note,
               new_unit_limit, expires_at, closed_at, created_at, result_note),
       INSERT (tenant_id, by_support, installer_name, installer_login, note, new_unit_limit, expires_at),
       UPDATE (status, closed_at, expires_at) ON installation_jobs FROM gps_platform_owner;
REVOKE SELECT (name, plate_number, type) ON units FROM gps_platform_owner;
ALTER TABLE installation_jobs DROP COLUMN by_support;
