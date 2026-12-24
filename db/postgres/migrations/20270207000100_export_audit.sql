-- Татсан файлын бүртгэл (M09): хэн, хэзээ, ямар тайлан, мессежийн түүхийг компьютер дээрээ буулгасан.
-- Өөрчлөлт биш тул trigger байхгүй: апп татах агшинд энэ функцийг дуудна. Хэн, аль байгууллага гэдгийг дуудагч
-- заахгүй (`app.actor`, `app.tenant_id`), зөвхөн татах үйлдлийг бичнэ.

-- migrate:up
ALTER TABLE audit_log DROP CONSTRAINT audit_log_action_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check
  CHECK (action IN ('create', 'update', 'delete', 'restore', 'export')) NOT VALID;
ALTER TABLE audit_log VALIDATE CONSTRAINT audit_log_action_check;

CREATE FUNCTION app.audit_export(p_type text, p_id uuid, p_name text, p_details jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR p_id IS NULL OR p_type IS NULL OR p_type NOT IN ('report', 'unit_messages')
     OR jsonb_typeof(p_details) IS DISTINCT FROM 'object' OR length(p_details::text) > 2000 THEN
    RAISE EXCEPTION 'audit_export: буруу бичлэг' USING ERRCODE = '22023';
  END IF;
  PERFORM app.audit_write(v_tenant, p_type, p_id::text, left(p_name, 300), 'export',
    (SELECT coalesce(jsonb_object_agg(d.key, jsonb_build_object('new', d.value)), '{}') FROM jsonb_each(p_details) d));
END $$;
REVOKE EXECUTE ON FUNCTION app.audit_export(text, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.audit_export(text, uuid, text, jsonb) TO gps_app;

-- migrate:down
DROP FUNCTION app.audit_export(text, uuid, text, jsonb);
ALTER TABLE audit_log DROP CONSTRAINT audit_log_action_check;
-- Бүртгэлийг устгахгүй: байгаа `export` мөрүүд үлдэнэ.
ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check
  CHECK (action IN ('create', 'update', 'delete', 'restore')) NOT VALID;
