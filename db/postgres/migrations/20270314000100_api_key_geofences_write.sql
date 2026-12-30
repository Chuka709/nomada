-- API түлхүүрийн `geofences:write` эрх (M09, docs/16): геозон үүсгэх, засах, устгах.
-- Дарааллаар: энэ migration → API → вэб.

-- migrate:up
ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY[
  'units:read', 'states:read', 'tracks:read', 'trips:read', 'events:read', 'geofences:read', 'geofences:write',
  'orders:read', 'orders:write']);

-- migrate:down
-- Зөвхөн `geofences:write`-тэй түлхүүр хоосон эрхтэй үлдэж чадахгүй тул цуцлагдана.
UPDATE api_keys SET revoked_at = coalesce(revoked_at, now()), previous_hash = NULL, previous_expires_at = NULL, scopes = '{geofences:read}'
 WHERE scopes <@ ARRAY['geofences:write'];
UPDATE api_keys SET scopes = array_remove(scopes, 'geofences:write') WHERE 'geofences:write' = ANY(scopes);
ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY[
  'units:read', 'states:read', 'tracks:read', 'trips:read', 'events:read', 'geofences:read', 'orders:read', 'orders:write']);
