-- Keycloak-ийн сан (docs/06): бизнесийн сантай НЭГ PostgreSQL серверт, тусдаа сан, тусдаа login-той. pgBackRest серверийг
-- бүхэлд нь хуулдаг тул нэвтрэх бүртгэл, нууц үг, PIN, гарын үсгийн түлхүүр секунд хүртэл сэргээгдэнэ, хоёр сан нэг мөчид таарна.
-- SUPERUSER ажиллуулна, idempotent; дахин ажиллуулахад нууц үгийг л шинэчилнэ. `psql -f`-ээр (`\gexec` тул `-c` биш):
--   psql -X -v ON_ERROR_STOP=1 -v password="$KC_DB_PASSWORD" -d postgres -f db/postgres/bootstrap/keycloak.sql
SELECT 'CREATE ROLE keycloak' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'keycloak')
\gexec
ALTER ROLE keycloak LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'password';
SELECT 'CREATE DATABASE keycloak OWNER keycloak' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'keycloak')
\gexec
-- API-ийн login энэ санд холбогдохгүй: нууц үгийн hash, realm-ийн хувийн түлхүүр энд байна.
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
