-- API түлхүүрийн `trips:read` эрх (M09, docs/16): аялал, зогсолт.

-- migrate:up
ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY[
  'units:read', 'states:read', 'tracks:read', 'trips:read', 'events:read', 'geofences:read', 'orders:read', 'orders:write']);

-- migrate:down
-- Зөвхөн `trips:read`-тэй түлхүүр хоосон эрхтэй үлдэж чадахгүй тул цуцлагдана.
UPDATE api_keys SET revoked_at = coalesce(revoked_at, now()), previous_hash = NULL, previous_expires_at = NULL, scopes = '{tracks:read}'
 WHERE scopes <@ ARRAY['trips:read'];
UPDATE api_keys SET scopes = array_remove(scopes, 'trips:read') WHERE 'trips:read' = ANY(scopes);
ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY[
  'units:read', 'states:read', 'tracks:read', 'events:read', 'geofences:read', 'orders:read', 'orders:write']);
