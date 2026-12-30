-- API түлхүүрийн `drivers:read` эрх (M09, docs/16): жолоочийн жагсаалт, төлөв дэх `driver_id`.
-- Дарааллаар: энэ migration → API → вэб.

-- migrate:up
ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY[
  'units:read', 'states:read', 'tracks:read', 'trips:read', 'events:read', 'drivers:read', 'geofences:read', 'geofences:write',
  'orders:read', 'orders:write']);

-- Түлхүүрт ч ажиллана (app.visible_unit_ids-тэй ижил): өмнө нь зөвхөн машинд оноогдсон жолооч гардаг байв.
CREATE OR REPLACE FUNCTION app.visible_driver_ids(p_user_id uuid) RETURNS TABLE (driver_id uuid)
  LANGUAGE sql STABLE
  AS $$
  WITH RECURSIVE u AS (
    SELECT id, tenant_id, unit_access FROM public.users
     WHERE id = p_user_id AND tenant_id = (SELECT app.current_tenant_id()) AND status = 'active'
    UNION ALL
    SELECT id, tenant_id, unit_access FROM public.api_keys
     WHERE id = p_user_id AND tenant_id = (SELECT app.current_tenant_id()) AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > now())
  ), g0 AS (
    SELECT ug.tenant_id, ug.user_id, ug.group_id FROM public.user_unit_groups ug
     WHERE ug.tenant_id = (SELECT app.current_tenant_id()) AND ug.user_id = p_user_id
    UNION ALL
    SELECT kg.tenant_id, kg.api_key_id, kg.group_id FROM public.api_key_groups kg
     WHERE kg.tenant_id = (SELECT app.current_tenant_id()) AND kg.api_key_id = p_user_id
  ), g AS (
    SELECT ug.group_id AS id
      FROM g0 ug JOIN u ON ug.tenant_id = u.tenant_id AND ug.user_id = u.id
     WHERE u.unit_access = 'groups'
    UNION
    SELECT c.id
      FROM public.unit_groups c JOIN g ON c.parent_id = g.id
     WHERE c.tenant_id = (SELECT app.current_tenant_id())
  )
  SELECT d.id FROM public.drivers d JOIN u ON d.tenant_id = u.tenant_id WHERE u.unit_access = 'all'
  UNION
  SELECT d.id FROM public.drivers d JOIN g ON d.group_id = g.id WHERE d.tenant_id = (SELECT app.current_tenant_id())
  UNION
  SELECT a.driver_id FROM public.driver_assignments a JOIN app.visible_unit_ids(p_user_id) v ON v.unit_id = a.unit_id
   WHERE a.tenant_id = (SELECT app.current_tenant_id()) AND a.ended_at IS NULL
$$;

-- migrate:down
-- Зөвхөн `drivers:read`-тэй түлхүүр хоосон эрхтэй үлдэж чадахгүй тул цуцлагдана.
UPDATE api_keys SET revoked_at = coalesce(revoked_at, now()), previous_hash = NULL, previous_expires_at = NULL, scopes = '{units:read}'
 WHERE scopes <@ ARRAY['drivers:read'];
UPDATE api_keys SET scopes = array_remove(scopes, 'drivers:read') WHERE 'drivers:read' = ANY(scopes);
ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY[
  'units:read', 'states:read', 'tracks:read', 'trips:read', 'events:read', 'geofences:read', 'geofences:write',
  'orders:read', 'orders:write']);

CREATE OR REPLACE FUNCTION app.visible_driver_ids(p_user_id uuid) RETURNS TABLE (driver_id uuid)
  LANGUAGE sql STABLE
  AS $$
  WITH RECURSIVE u AS (
    SELECT id, tenant_id, unit_access FROM public.users
     WHERE id = p_user_id AND tenant_id = (SELECT app.current_tenant_id()) AND status = 'active'
  ), g AS (
    SELECT ug.group_id AS id
      FROM public.user_unit_groups ug JOIN u ON ug.tenant_id = u.tenant_id AND ug.user_id = u.id
     WHERE u.unit_access = 'groups'
    UNION
    SELECT c.id
      FROM public.unit_groups c JOIN g ON c.parent_id = g.id
     WHERE c.tenant_id = (SELECT app.current_tenant_id())
  )
  SELECT d.id FROM public.drivers d JOIN u ON d.tenant_id = u.tenant_id WHERE u.unit_access = 'all'
  UNION
  SELECT d.id FROM public.drivers d JOIN g ON d.group_id = g.id WHERE d.tenant_id = (SELECT app.current_tenant_id())
  UNION
  SELECT a.driver_id FROM public.driver_assignments a JOIN app.visible_unit_ids(p_user_id) v ON v.unit_id = a.unit_id
   WHERE a.tenant_id = (SELECT app.current_tenant_id()) AND a.ended_at IS NULL
$$;
