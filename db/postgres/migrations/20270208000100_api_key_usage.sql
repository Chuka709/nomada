-- API түлхүүрийн хэрэглээ (M09): өдөрт хэдэн хүсэлт, ямар хариутай. Харилцагч холболт нь зогссон, алдаа өгч байгааг эндээс харна.
--
-- Хүсэлт бүрд мөр бичихгүй: API процесс санах ойд тоолоод 10 секунд тутам өдрийн мөрд нэмнэ. Процесс гэнэт унавал
-- сүүлийн 10 секундийн тоо алдагдана. Төлбөр үүнээс хамаарахгүй. 90 хоногоос хуучныг API нэмэх үедээ устгана.

-- migrate:up
CREATE TABLE api_key_usage (
  tenant_id  uuid     NOT NULL,
  api_key_id uuid     NOT NULL,
  day        date     NOT NULL,   -- байгууллагын цагийн бүсээр
  status     smallint NOT NULL CHECK (status BETWEEN 100 AND 599),   -- HTTP; 499 — хариуг хүлээлгүй салсан
  requests   bigint   NOT NULL CHECK (requests > 0),
  PRIMARY KEY (tenant_id, api_key_id, day, status),
  FOREIGN KEY (tenant_id, api_key_id) REFERENCES api_keys (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE api_key_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_key_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON api_key_usage TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
REVOKE ALL ON api_key_usage FROM PUBLIC, gps_app;
GRANT SELECT, INSERT, UPDATE (requests), DELETE ON api_key_usage TO gps_app;

-- migrate:down
DROP TABLE api_key_usage;
