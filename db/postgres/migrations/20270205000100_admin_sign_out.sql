-- Администратор ажилтныхаа төхөөрөмжийг гаргахад (M09) үйлдлийн бүртгэлд хэн, хэнийг, аль төхөөрөмжөөс гаргасныг бичнэ.
-- Өөрийн төхөөрөмжийг гаргасныг бичихгүй: байгууллагын тохиргоо биш.

-- migrate:up
CREATE FUNCTION app.tg_audit_sign_out() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (nullif(current_setting('app.actor', true), '')::jsonb ->> 'id')::uuid IS DISTINCT FROM NEW.user_id THEN
    -- Session-ийн id-г бүртгэлд ил үлдээхгүй; hash нь нэг transaction дотор мөрүүдийг ялгахад хангалттай.
    PERFORM app.audit_write(NEW.tenant_id, 'user', NEW.user_id::text, app.audit_name(NEW.tenant_id, 'user', NEW.user_id), 'update',
      jsonb_build_object('signed_out', jsonb_build_object('added', '[]'::jsonb, 'removed', jsonb_build_array(jsonb_build_object(
        'id', left(md5(NEW.session_id), 12), 'name', coalesce(NEW.browser || ' (' || NEW.os || ')', NEW.browser, NEW.os, 'Танигдаагүй хөтөч'))))));
  END IF;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION app.tg_audit_sign_out() FROM PUBLIC;
CREATE TRIGGER user_sessions_audit_ins AFTER INSERT ON user_sessions FOR EACH ROW
  WHEN (NEW.revoked_at IS NOT NULL) EXECUTE FUNCTION app.tg_audit_sign_out();
CREATE TRIGGER user_sessions_audit_upd AFTER UPDATE OF revoked_at ON user_sessions FOR EACH ROW
  WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL) EXECUTE FUNCTION app.tg_audit_sign_out();

-- migrate:down
DROP FUNCTION app.tg_audit_sign_out() CASCADE;
