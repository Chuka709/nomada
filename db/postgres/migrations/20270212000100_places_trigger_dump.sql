-- migrate:up
-- pg_dump нь search_path-гүй бичдэг: `geometry IS DISTINCT FROM geometry`-ийн оператор тэнд олон утгатай болж, хуулбар
-- сэргээхэд trigger үүсдэггүй байв (урт хугацааны архив, pg_upgrade). Утга ижил: цэгийн хоёртын хэлбэрийг жишнэ.
SET LOCAL lock_timeout = '5s';
DROP TRIGGER places_orders ON places;
CREATE TRIGGER places_orders AFTER UPDATE ON places
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.address IS DISTINCT FROM NEW.address
                     OR ST_AsEWKB(OLD.location) IS DISTINCT FROM ST_AsEWKB(NEW.location))
  EXECUTE FUNCTION app.tg_places_orders();

-- migrate:down
SET LOCAL lock_timeout = '5s';
DROP TRIGGER places_orders ON places;
CREATE TRIGGER places_orders AFTER UPDATE ON places
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.address IS DISTINCT FROM NEW.address
                     OR OLD.location IS DISTINCT FROM NEW.location)
  EXECUTE FUNCTION app.tg_places_orders();
