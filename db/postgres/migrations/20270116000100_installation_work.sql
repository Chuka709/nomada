-- Суурилуулалтын явц (ADR-0023 §3–4): юу холбосон, шалгалтын дүн, зураг, үйлдлийн бүртгэл.
--
-- * installation_job_units: машин бүрийн дүн. `checks` нь дуусгах мөчийн хуулбар: төхөөрөмж дараа нь чимээгүй болсон ч
--   суурилуулах үед ямар байсан нь үлдэнэ.
-- * installation_devices: энэ ажлаар холбосон төхөөрөмж. Суурилуулагч зөвхөн эдгээрийн, холбосноос хойших өгөгдлийг харна.
-- * installation_events: хэн, хэзээ, юу хийсэн. Зөвхөн нэмнэ. Утсыг хуулж хадгална: `app.installers`-ийг апп уншдаггүй.

-- migrate:up
ALTER TABLE installation_jobs
  ADD COLUMN result_note text CHECK (length(result_note) BETWEEN 1 AND 1000),
  -- Бүлгээр хязгаарлагдсан хүн ажил үүсгэвэл шинэ машин нь энэ бүлэгт орно: үгүй бол өөрт нь харагдахгүй.
  ADD COLUMN new_unit_group_id uuid,
  ADD FOREIGN KEY (tenant_id, new_unit_group_id) REFERENCES unit_groups (tenant_id, id) ON DELETE SET NULL (new_unit_group_id);
CREATE INDEX installation_jobs_group_idx ON installation_jobs (tenant_id, new_unit_group_id) WHERE new_unit_group_id IS NOT NULL;
GRANT INSERT (new_unit_group_id), UPDATE (result_note) ON installation_jobs TO gps_app;

ALTER TABLE installation_job_units
  -- Суурилуулагч аппаас бүртгэсэн машин: `new_unit_limit`-д тооцогдоно.
  ADD COLUMN added boolean NOT NULL DEFAULT false,
  ADD COLUMN note text CHECK (length(note) BETWEEN 1 AND 1000),
  ADD COLUMN checks jsonb CHECK (jsonb_typeof(checks) = 'object'),
  ADD COLUMN finished_at timestamptz,
  ADD CHECK ((finished_at IS NULL) = (checks IS NULL));
GRANT UPDATE (note, checks, finished_at) ON installation_job_units TO gps_app;

CREATE TABLE installation_devices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  job_id       uuid NOT NULL,
  unit_id      uuid NOT NULL,
  device_id    uuid NOT NULL,
  -- Оронд нь салгасан төхөөрөмж.
  replaced_id  uuid,
  installed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, device_id),
  FOREIGN KEY (tenant_id, job_id, unit_id) REFERENCES installation_job_units (tenant_id, job_id, unit_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, replaced_id) REFERENCES devices (tenant_id, id) ON DELETE SET NULL (replaced_id)
);
CREATE INDEX installation_devices_unit_idx ON installation_devices (tenant_id, job_id, unit_id, installed_at DESC);
CREATE INDEX installation_devices_replaced_idx ON installation_devices (tenant_id, replaced_id) WHERE replaced_id IS NOT NULL;

CREATE TABLE installation_photos (
  -- Аппын үүсгэсэн id: сүлжээ тасарч дахин илгээхэд давхардахгүй.
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL,
  job_id       uuid NOT NULL,
  unit_id      uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('placement', 'wiring', 'plate')),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes   integer NOT NULL CHECK (size_bytes > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, job_id, unit_id) REFERENCES installation_job_units (tenant_id, job_id, unit_id) ON DELETE CASCADE
);
CREATE INDEX installation_photos_unit_idx ON installation_photos (tenant_id, job_id, unit_id, created_at);

CREATE TABLE installation_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id       uuid NOT NULL,
  job_id          uuid NOT NULL,
  unit_id         uuid,
  kind            text NOT NULL CHECK (kind IN ('unit_added', 'device_installed', 'device_removed', 'ignition_none',
                                                'ignition_connected', 'photo_removed', 'unit_finished', 'job_finished')),
  installer_login text NOT NULL CHECK (installer_login ~ '^[0-9]{6,15}$'),
  detail          jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object'),
  at              timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, job_id) REFERENCES installation_jobs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units (tenant_id, id) ON DELETE SET NULL (unit_id)
);
CREATE INDEX installation_events_job_idx ON installation_events (tenant_id, job_id, id);
CREATE INDEX installation_events_unit_idx ON installation_events (tenant_id, unit_id) WHERE unit_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['installation_devices', 'installation_photos', 'installation_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO gps_app
      USING (tenant_id = (SELECT app.current_tenant_id())) WITH CHECK (tenant_id = (SELECT app.current_tenant_id()))', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON installation_devices, installation_events TO gps_app;
GRANT SELECT, INSERT, DELETE ON installation_photos TO gps_app;

-- migrate:down
DROP TABLE installation_events;
DROP TABLE installation_photos;
DROP TABLE installation_devices;
REVOKE UPDATE (note, checks, finished_at) ON installation_job_units FROM gps_app;
ALTER TABLE installation_job_units DROP COLUMN finished_at, DROP COLUMN checks, DROP COLUMN note, DROP COLUMN added;
ALTER TABLE installation_jobs DROP COLUMN new_unit_group_id, DROP COLUMN result_note;
