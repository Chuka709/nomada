-- Decode болоогүй пакетын түүхий байтыг ажилтан уншихыг аудитад бичих (ADR-0016 4/4, docs/12).
--
-- Пакет нь tenant-ийн төхөөрөмжийнх байж болно (parse_error, inactive_device …) — түүхий байтад байршил бий.
-- Тиймээс API түүхий байтыг буцаахаасаа ӨМНӨ энэ функцээр аудит бичнэ; аудит бүтэлгүйтвэл юу ч буцаахгүй.
-- Нэгтгэсэн тоо (байтгүй) аудит шаардахгүй.
--
-- platform.record_dlq_read(staff, identifier, filter, tenants) → аудитын мөрийн id.
--   * ажилтан идэвхтэй, үүрэг support/super_admin (staff-roles.ts `dlq.view`-тэй ижил);
--   * tenants: буцаах мөрүүдийн tenant (танигдаагүй төхөөрөмжийнх тэг UUID-г API хасна).

-- migrate:up
CREATE FUNCTION platform.record_dlq_read(p_staff uuid, p_identifier text, p_filter jsonb, p_tenants uuid[])
  RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_role text;
BEGIN
  SELECT s.role::text INTO v_role FROM platform.staff s WHERE s.id = p_staff AND s.status = 'active';
  IF v_role IS NULL OR v_role NOT IN ('support', 'super_admin') THEN
    RAISE EXCEPTION 'record_dlq_read: ажилтны эрх хүрэхгүй' USING ERRCODE = '42501';
  END IF;
  IF p_identifier IS NULL OR p_identifier !~ '^[0-9A-Za-z_-]{4,32}$' THEN
    RAISE EXCEPTION 'record_dlq_read: танигч' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_tenants) > 100 THEN
    RAISE EXCEPTION 'record_dlq_read: tenant хэт олон' USING ERRCODE = '22023';
  END IF;
  -- Нэг tenant бол tenant_id баганад (tenant-аар аудит шүүхэд), олон бол after-д.
  RETURN platform.audit(p_staff, 'dlq.read',
                        CASE WHEN cardinality(p_tenants) = 1 THEN p_tenants[1] END,
                        'device', p_identifier, NULL, NULL,
                        jsonb_build_object('filter', coalesce(p_filter, '{}'::jsonb),
                                           'tenants', to_jsonb(coalesce(p_tenants, '{}'::uuid[]))));
END
$$;

ALTER FUNCTION platform.record_dlq_read(uuid, text, jsonb, uuid[]) OWNER TO gps_platform_owner;
REVOKE EXECUTE ON FUNCTION platform.record_dlq_read(uuid, text, jsonb, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.record_dlq_read(uuid, text, jsonb, uuid[]) TO gps_platform;

-- migrate:down
DROP FUNCTION platform.record_dlq_read(uuid, text, jsonb, uuid[]);
