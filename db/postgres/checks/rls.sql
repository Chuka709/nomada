-- RLS-ийн бүтцийн шалгалт (docs/14 «SQL ба migration»). Мөр буцаавал = зөрчил, CI унана.
-- Ажиллуулах: make db-check
WITH t AS (
  SELECT c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity,
         (SELECT a.attnum FROM pg_attribute a
           WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS tenant_attnum
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relkind IN ('r', 'p')
     -- dbmate-ийн хүснэгт, PostGIS-ийн лавлах (tenant-гүй, нийтийн).
     AND c.relname NOT IN ('schema_migrations', 'spatial_ref_sys')
),
app_policies AS (
  SELECT p.polrelid, p.polcmd, pg_get_expr(p.polqual, p.polrelid) AS using_expr,
         pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
    FROM pg_policy p
   WHERE 'gps_app'::regrole = ANY (p.polroles) OR p.polroles = '{0}'  -- 0 = PUBLIC
)
SELECT relname AS table_name, problem FROM (
  SELECT relname, 'tenant_id багана алга' AS problem
    FROM t WHERE tenant_attnum IS NULL AND relname <> 'tenants'
  UNION ALL
  SELECT relname, 'ROW LEVEL SECURITY идэвхгүй' FROM t WHERE NOT relrowsecurity
  UNION ALL
  SELECT relname, 'FORCE ROW LEVEL SECURITY алга' FROM t WHERE NOT relforcerowsecurity
  UNION ALL
  SELECT relname, 'gps_app-д policy алга'
    FROM t WHERE NOT EXISTS (SELECT 1 FROM app_policies p WHERE p.polrelid = t.oid)
  UNION ALL
  SELECT t.relname, 'gps_app-ийн policy USING/WITH CHECK-д app.current_tenant_id() алга: '
                    || coalesce(p.using_expr, '∅') || ' / ' || coalesce(p.check_expr, '∅')
    FROM t JOIN app_policies p ON p.polrelid = t.oid
   -- INSERT policy-д USING байдаггүй: зөвхөн WITH CHECK.
   WHERE (p.polcmd <> 'a' AND (p.using_expr IS NULL OR p.using_expr NOT LIKE '%app.current_tenant_id()%'))
      OR (p.polcmd <> 'r' AND (p.check_expr IS NULL OR p.check_expr NOT LIKE '%app.current_tenant_id()%'))
  UNION ALL
  SELECT relname, 'tenant_id-аар эхэлсэн индекс алга'
    FROM t WHERE tenant_attnum IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = t.oid AND i.indkey[0] = t.tenant_attnum)
  UNION ALL
  SELECT c.relname, 'хүснэгтийн эзэн нь апп-ын role'
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND pg_get_userbyid(c.relowner) IN ('gps_app', 'gps_relay')
  UNION ALL
  SELECT rolname, 'role нь SUPERUSER/BYPASSRLS'
    FROM pg_roles WHERE rolname IN ('gps_app', 'gps_relay') AND (rolsuper OR rolbypassrls)
) v
ORDER BY 1, 2;
