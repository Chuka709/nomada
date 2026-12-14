-- Хэрэглэгч, үүрэг (RBAC), unit-ийн хандалт (ACL) — docs/07 «Эрхийн загвар».
--
-- Хоёр давхарга:
--   үүрэг (roles + role_permissions) — ЮУ хийж болох;
--   ACL (users.unit_access + user_unit_groups) — АЛЬ unit дээр. 'all' = tenant-ийн бүх unit;
--   'groups' = олгосон бүлэг ба тэдгээрийн дэд бүлгийн (unit_groups.parent_id мод) unit.
-- Нэвтрэлт нь Keycloak (OIDC): users.idp_subject = токены `sub`. Tenant-ийг токены claim-аас авч withTenant()-ийн
-- дор хайна, тиймээс нэг Keycloak хэрэглэгч tenant бүрт тусдаа мөртэй байж болно (дилер, ADR 0005).
-- Үүрэг, ACL-ийн эх сурвалж нь энэ сан (tenant эзэн API-аар удирдана), Keycloak биш.

-- migrate:up
-- Эрхийн каталог (api/src/access/builtin-roles.ts-тэй ижил). Шинэ эрх = шинэ migration:
--   ALTER DOMAIN app.permission DROP CONSTRAINT permission_known;
--   ALTER DOMAIN app.permission ADD CONSTRAINT permission_known CHECK (VALUE IN (…, 'шинэ'));
-- (ADD CONSTRAINT ганцаараа хуучин CHECK-тэй AND болж шинэ утгыг хэзээ ч зөвшөөрөхгүй.)
CREATE DOMAIN app.permission AS text CONSTRAINT permission_known CHECK (VALUE IN (
  'positions.view',   -- одоогийн байршил
  'history.view',     -- түүх, трек
  'reports.view',     -- тайлан
  'geofences.edit',   -- геозон, мэдэгдэл засах
  'units.configure',  -- мэдрэгч, unit-ийн тохиргоо
  'commands.send',    -- төхөөрөмж рүү команд (MFA заавал — docs/05)
  'orders.manage',    -- захиалга, маршрут
  'users.manage',     -- хэрэглэгч, эрх удирдах
  'billing.manage'    -- нэхэмжлэл, төлбөр
));

CREATE TABLE roles (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  -- Анхны үүрэг (docs/07 хүснэгт); NULL = tenant эзний үүсгэсэн үүрэг.
  builtin    text CHECK (builtin IN ('owner', 'fleet_manager', 'dispatcher', 'accountant', 'viewer', 'driver')),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
CREATE UNIQUE INDEX roles_builtin_key ON roles (tenant_id, builtin) WHERE builtin IS NOT NULL;

CREATE TABLE role_permissions (
  tenant_id  uuid NOT NULL,
  role_id    uuid NOT NULL,
  permission app.permission NOT NULL,
  PRIMARY KEY (tenant_id, role_id, permission),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE users (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  -- Keycloak-ийн `sub`. NULL = урилга илгээсэн, хараахан нэвтрээгүй.
  idp_subject  text CHECK (length(idp_subject) BETWEEN 1 AND 255),
  email        text NOT NULL CHECK (length(email) <= 254 AND email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+$'),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  role_id      uuid NOT NULL,
  unit_access  text NOT NULL DEFAULT 'groups' CHECK (unit_access IN ('all', 'groups')),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, email),
  -- Ашиглагдаж буй үүргийг устгахгүй (RESTRICT).
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id)
);
-- Нэвтрэх бүрт: токены tenant + sub → хэрэглэгч.
CREATE UNIQUE INDEX users_idp_subject_key ON users (tenant_id, idp_subject) WHERE idp_subject IS NOT NULL;
CREATE INDEX users_role_idx ON users (tenant_id, role_id);

CREATE TABLE user_unit_groups (
  tenant_id  uuid NOT NULL,
  user_id    uuid NOT NULL,
  group_id   uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, group_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, group_id) REFERENCES unit_groups (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX user_unit_groups_group_idx ON user_unit_groups (tenant_id, group_id);

CREATE TRIGGER roles_touch BEFORE UPDATE ON roles
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER users_touch BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- RLS
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON roles TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON role_permissions TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON users TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

ALTER TABLE user_unit_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_unit_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_unit_groups TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON roles, role_permissions, users, user_unit_groups TO gps_app;

-- Хэрэглэгчийн харах unit-ууд (ACL-ийн ганц тодорхойлолт: API, Centrifugo-гийн токен, тайлан бүгд үүнийг ашиглана).
-- SECURITY INVOKER: дуудагчийн RLS үйлчилнэ — өөр tenant-ийн хэрэглэгчийн ID өгвөл хоосон. Идэвхгүй хэрэглэгч,
-- устгасан unit → хоосон. UNION нь бүлгийн модонд цикл байсан ч дуусна.
CREATE FUNCTION app.visible_unit_ids(p_user_id uuid) RETURNS TABLE (unit_id uuid)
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
  SELECT un.id FROM public.units un JOIN u ON un.tenant_id = u.tenant_id
   WHERE u.unit_access = 'all' AND un.status <> 'deleted'
  UNION
  SELECT m.unit_id
    FROM public.unit_group_members m
    JOIN g ON m.group_id = g.id
    JOIN public.units un ON un.tenant_id = m.tenant_id AND un.id = m.unit_id
   WHERE m.tenant_id = (SELECT app.current_tenant_id()) AND un.status <> 'deleted'
$$;

-- Идэвхтэй хэрэглэгч тухайн эрхтэй эсэх.
CREATE FUNCTION app.has_permission(p_user_id uuid, p_permission app.permission) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users u
      JOIN public.role_permissions rp ON rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id
     WHERE u.id = p_user_id AND u.tenant_id = (SELECT app.current_tenant_id()) AND u.status = 'active'
       AND rp.permission = p_permission
  )
$$;

REVOKE EXECUTE ON FUNCTION app.visible_unit_ids(uuid), app.has_permission(uuid, app.permission) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.visible_unit_ids(uuid), app.has_permission(uuid, app.permission) TO gps_app;

-- migrate:down
DROP FUNCTION app.has_permission(uuid, app.permission);
DROP FUNCTION app.visible_unit_ids(uuid);
DROP TABLE user_unit_groups;
DROP TABLE users;
DROP TABLE role_permissions;
DROP TABLE roles;
DROP DOMAIN app.permission;
