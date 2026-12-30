-- Байгууллага устгахад холболтын түүх (ClickHouse device_connections, ADR-0046) ч устаж, тоо нь актад орно.
-- Дарааллаар: энэ migration → purge процесс.

-- migrate:up
CREATE OR REPLACE FUNCTION app.tenant_purge_count(p_id uuid, p_attempt integer, p_key text, p_n bigint) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM app.tenant_purge_lease(p_id, p_attempt);
  IF p_key NOT IN ('files', 'accounts', 'positions', 'raw_packets', 'device_connections') OR p_n < 0 THEN
    RAISE EXCEPTION 'tenant_purge_count: %', p_key USING ERRCODE = '22023';
  END IF;
  UPDATE platform.tenant_closings SET counts = counts || jsonb_build_object(p_key, coalesce((counts ->> p_key)::bigint, 0) + p_n) WHERE id = p_id;
END $$;

-- migrate:down
CREATE OR REPLACE FUNCTION app.tenant_purge_count(p_id uuid, p_attempt integer, p_key text, p_n bigint) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM app.tenant_purge_lease(p_id, p_attempt);
  IF p_key NOT IN ('files', 'accounts', 'positions', 'raw_packets') OR p_n < 0 THEN
    RAISE EXCEPTION 'tenant_purge_count: %', p_key USING ERRCODE = '22023';
  END IF;
  UPDATE platform.tenant_closings SET counts = counts || jsonb_build_object(p_key, coalesce((counts ->> p_key)::bigint, 0) + p_n) WHERE id = p_id;
END $$;
