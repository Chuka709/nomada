-- M08 «Бүртгэл: SIM (ICCID, дугаар, оператор)». sim_phone өмнө нь бий.
-- * sim_iccid: ITU-T E.118 — 89-өөр эхэлсэн 18–22 орон (зарим оператор төгсгөлд F, Luhn-ийг шалгахгүй:
--   хэвлэсэн дугаар заримдаа шалгах оронгүй). Нэг SIM нэг л идэвхтэй төхөөрөмжид — бүх tenant даяар
--   (IMEI-тэй ижил: SIM-ийг биетээр шилжүүлдэг, давхар бүртгэл нь алдаа).
-- * sim_operator: чөлөөт текст (Mobicom, Unitel, Skytel, G-Mobile, ONDO, гадаадын роуминг …) — жагсаалт
--   өөрчлөгддөг тул CHECK-гүй, урт л хязгаарлана.
-- Registry trigger (20261216000100) эдгээр баганыг хардаггүй — gateway-д хамаагүй.

-- migrate:up
ALTER TABLE devices
  ADD COLUMN sim_iccid    text CHECK (sim_iccid ~ '^89[0-9]{16,20}F?$'),
  ADD COLUMN sim_operator text CHECK (length(sim_operator) BETWEEN 1 AND 50);

CREATE UNIQUE INDEX devices_sim_iccid_active_key ON devices (sim_iccid)
  WHERE removed_at IS NULL AND sim_iccid IS NOT NULL;

-- migrate:down
DROP INDEX devices_sim_iccid_active_key;
ALTER TABLE devices DROP COLUMN sim_operator, DROP COLUMN sim_iccid;
