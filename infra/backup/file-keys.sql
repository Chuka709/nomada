-- Сангийн бүртгэлтэй зураг бүрийн объектын түлхүүр (`t/`-гүй): сэргээсний дараа файлын сантай тулгана. Superuser-ээр
-- (бүх байгууллага). Түлхүүрийн хэлбэр нь api/src-ийн photoKey, orderFileKey, chatPhotoKey, installationPhotoKey, documentFileKey, unitPhotoKey-тэй ижил;
-- шинэ төрлийн зураг нэмбэл энд нэмнэ (api/test/unit/file-keys.test.ts сануулна).
SELECT tenant_id || '/places/' || place_id || '/' || id FROM place_photos
UNION ALL SELECT tenant_id || '/orders/' || order_id || '/' || id FROM order_files
UNION ALL SELECT tenant_id || '/documents/' || document_id || '/' || id FROM unit_document_files
UNION ALL SELECT tenant_id || '/units/' || unit_id || '/' || id FROM unit_photos
UNION ALL SELECT tenant_id || '/installations/' || job_id || '/' || id FROM installation_photos
UNION ALL SELECT tenant_id || '/drivers/' || driver_id || '/chat/' || photo_id FROM chat_messages WHERE photo_id IS NOT NULL
UNION ALL SELECT tenant_id || '/drivers/' || id || '/' || photo_id FROM drivers WHERE photo_id IS NOT NULL
ORDER BY 1;
