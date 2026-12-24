-- Үйлдлийн бүртгэлийг 1 жил хадгална (M09). Notify процесс цаг тутам `app.purge_audit_log`-оор хуучныг устгана.
--
-- 1 жил болоогүй мөрийг хэн ч, функцийн алдаа ч устгахгүй: trigger ба RLS policy хоёулаа шалгана.
-- `platform.audit_log` (манай ажилтны үйлдэл) энд хамаарахгүй, хэвээр хадгалагдана.

-- migrate:up
CREATE INDEX audit_log_at_idx ON audit_log (at);

CREATE OR REPLACE FUNCTION app.tg_audit_log_append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP <> 'TRUNCATE' THEN
    IF OLD.txid = pg_current_xact_id()::text::bigint AND OLD.at = now() THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
    IF TG_OP = 'DELETE' AND OLD.at < now() - interval '1 year' THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'audit_log: зөвхөн INSERT (%)', TG_OP USING ERRCODE = '42501';
END $$;

CREATE POLICY notify_writer_expired_read ON audit_log FOR SELECT TO gps_notify_writer USING (at < now() - interval '1 year');
CREATE POLICY notify_writer_expired_delete ON audit_log FOR DELETE TO gps_notify_writer USING (at < now() - interval '1 year');
GRANT SELECT (ctid, at), DELETE ON audit_log TO gps_notify_writer;

-- Хамгийн хуучнаас нь `p_limit` хүртэл мөр. Буцаах нь устгасан тоо: `p_limit`-д хүрсэн бол дахин дуудна.
CREATE FUNCTION app.purge_audit_log(p_limit integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_n integer;
BEGIN
  -- ctid: мөр засагддаггүй тул тогтмол. id-аар холбовол статистик хуучирсан үед planner квадрат төлөвлөгөө сонгож гацдаг.
  DELETE FROM public.audit_log l WHERE l.ctid = ANY (ARRAY(
    SELECT o.ctid FROM public.audit_log o WHERE o.at < now() - interval '1 year' ORDER BY o.at LIMIT p_limit));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
GRANT CREATE ON SCHEMA app TO gps_notify_writer;
ALTER FUNCTION app.purge_audit_log(integer) OWNER TO gps_notify_writer;
REVOKE CREATE ON SCHEMA app FROM gps_notify_writer;
REVOKE EXECUTE ON FUNCTION app.purge_audit_log(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_audit_log(integer) TO gps_notify;

-- migrate:down
DROP FUNCTION app.purge_audit_log(integer);
REVOKE SELECT (ctid, at), DELETE ON audit_log FROM gps_notify_writer;
DROP POLICY notify_writer_expired_delete ON audit_log;
DROP POLICY notify_writer_expired_read ON audit_log;
CREATE OR REPLACE FUNCTION app.tg_audit_log_append_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP <> 'TRUNCATE' THEN
    IF OLD.txid = pg_current_xact_id()::text::bigint AND OLD.at = now() THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
  END IF;
  RAISE EXCEPTION 'audit_log: зөвхөн INSERT (%)', TG_OP USING ERRCODE = '42501';
END $$;
DROP INDEX audit_log_at_idx;
