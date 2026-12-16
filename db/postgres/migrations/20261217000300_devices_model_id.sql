-- M08: төхөөрөмжийг загварын санд (app.device_models, 20261217000200) холбоно. `model` (чөлөөт текст) хэвээр —
-- сан дахь загваргүй төхөөрөмжид. Протокол загвартай таарахыг API шалгана (CHECK өөр хүснэгтийг харж чадахгүй).
-- Загварыг устгахгүй (status = 'deprecated') тул FK-ийн RESTRICT хангалттай; индекс хэрэггүй.
-- Registry trigger энэ баганыг хардаггүй — gateway-д хамаагүй.

-- migrate:up
ALTER TABLE devices ADD COLUMN model_id text REFERENCES app.device_models (id);

-- migrate:down
ALTER TABLE devices DROP COLUMN model_id;
