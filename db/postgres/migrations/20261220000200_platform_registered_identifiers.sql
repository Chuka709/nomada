-- Танигдаагүй төхөөрөмжийн жагсаалт (ADR-0016 2/4): ClickHouse-ийн `unknown_device` танигчдаас одоо
-- бүртгэлтэй (идэвхтэй суурилуулалттай) байгааг хасна.
--
-- platform.registered_identifiers(text[]) — өгсөн танигчдаас идэвхтэй суурилуулалттай нь (бүх tenant даяар).
-- Зөвхөн танигчийг буцаана: аль tenant, аль машин гэдгийг задруулахгүй (жагсаалтад хэрэггүй).
-- Эзэн gps_platform_owner-т devices-ийн ЗӨВХӨН (device_identifier, removed_at) баганыг унших эрх ба тусдаа
-- policy өгнө (FORCE RLS; харилцагчийн gps_app-ийн policy өөрчлөгдөхгүй).

-- migrate:up
CREATE POLICY platform_owner_read ON devices FOR SELECT TO gps_platform_owner USING (true);
GRANT SELECT (device_identifier, removed_at) ON devices TO gps_platform_owner;

CREATE FUNCTION platform.registered_identifiers(p_identifiers text[])
  RETURNS SETOF text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- Жагсаалтын хуудас (≤ 1000) — их оролтыг татгалзана.
  IF cardinality(p_identifiers) > 1000 THEN
    RAISE EXCEPTION 'registered_identifiers: 1000-аас олон танигч' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT DISTINCT d.device_identifier
      FROM public.devices d
     WHERE d.device_identifier = ANY (p_identifiers) AND d.removed_at IS NULL;
END
$$;

ALTER FUNCTION platform.registered_identifiers(text[]) OWNER TO gps_platform_owner;
REVOKE EXECUTE ON FUNCTION platform.registered_identifiers(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.registered_identifiers(text[]) TO gps_platform;

-- migrate:down
DROP FUNCTION platform.registered_identifiers(text[]);
REVOKE SELECT (device_identifier, removed_at) ON devices FROM gps_platform_owner;
DROP POLICY platform_owner_read ON devices;
