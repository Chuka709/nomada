-- API түлхүүрийн унших эрхүүд (M09, docs/16): машин, байршил, зам, анхааруулга, геозон. Урьд зөвхөн захиалга.

-- migrate:up
ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_scopes_check CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY[
  'units:read', 'states:read', 'tracks:read', 'events:read', 'geofences:read', 'orders:read', 'orders:write']);

-- migrate:down
-- Зөвхөн шинэ эрхтэй түлхүүр хоосон эрхтэй үлдэж чадахгүй тул цуцлагдана.
UPDATE api_keys SET revoked_at = coalesce(revoked_at, now()), previous_hash = NULL, previous_expires_at = NULL, scopes = '{orders:read}'
 WHERE NOT scopes && ARRAY['orders:read', 'orders:write'];
UPDATE api_keys SET scopes = ARRAY(SELECT s FROM unnest(scopes) s WHERE s IN ('orders:read', 'orders:write'))
 WHERE NOT scopes <@ ARRAY['orders:read', 'orders:write'];
ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_check;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_scopes_check
  CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['orders:read', 'orders:write']);
