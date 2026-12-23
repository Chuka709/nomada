-- Сангийн «хурууны хээ»: хүснэгт бүрийн мөрийн тоо, агуулгын нийлбэр hash, sequence, role, эрх, RLS policy, функц.
-- Сэргээсэн сан эх сантайгаа ижил эсэхийг мөр мөрөөр нь харьцуулна. Superuser-ээр: RLS мөр нууж болохгүй.
-- `drill` схем нь туршилтын тэмдэглэгээ тул орохгүй.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep ' '
SET timezone = 'UTC';
SET extra_float_digits = 3;
SELECT format($f$SELECT 'table', %L, count(*), coalesce(sum(hashtextextended(t::text, 0)::numeric), 0) FROM ONLY %s t$f$,
              c.oid::regclass, c.oid::regclass)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind = 'r' AND n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'drill')
 ORDER BY n.nspname, c.relname
\gexec
SELECT 'sequence', schemaname, sequencename, coalesce(last_value, 0) FROM pg_sequences WHERE schemaname <> 'drill' ORDER BY 2, 3;
SELECT 'role', rolname, rolsuper, rolcanlogin, rolbypassrls, md5(coalesce(rolpassword, '')) FROM pg_authid WHERE rolname !~ '^pg_' ORDER BY 2;
SELECT 'member', roleid::regrole, member::regrole, inherit_option, set_option FROM pg_auth_members ORDER BY 2, 3;
SELECT 'acl', count(*), sum(hashtextextended(oid::regclass::text || coalesce(relacl::text, ''), 0)::numeric) FROM pg_class
 WHERE relnamespace::regnamespace::text NOT IN ('drill', 'pg_toast') AND relnamespace::regnamespace::text !~ '^pg_temp';
SELECT 'policy', count(*), md5(string_agg(p::text, '|' ORDER BY schemaname, tablename, policyname)) FROM pg_policies p;
SELECT 'function', count(*), md5(string_agg(oid::regprocedure::text || coalesce(proacl::text, '') || md5(prosrc), '|' ORDER BY oid))
  FROM pg_proc WHERE pronamespace::regnamespace::text NOT IN ('information_schema');
