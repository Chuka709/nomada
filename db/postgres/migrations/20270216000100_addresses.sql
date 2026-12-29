-- M01: координатыг хаяг болгоно: «СБД, 8-р хороо, Их тойруу», «Төв аймаг, Заамар сум, 3-р баг».
-- Өгөгдөл нь нийтийн (байгууллагынх биш) тул tenant_id, RLS-гүй. Repo-д орохгүй: `make geo-load` ачаална
-- (scripts/geo/load.sh). Ачаалаагүй бол хаяг NULL, координат хэвээр харагдана.

-- migrate:up
-- Нэг нутаг олон хэсэгт хуваагдсан (ST_Subdivide). level: 1 — баг, хороо; 2 — сум, дүүрэг; 3 — аймаг, нийслэл.
CREATE TABLE app.geo_areas (
  level smallint NOT NULL CHECK (level BETWEEN 1 AND 3),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  geom  public.geometry(Polygon, 4326) NOT NULL
);
CREATE INDEX geo_areas_geom ON app.geo_areas USING gist (geom);
CREATE TABLE app.geo_streets (
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  geom public.geometry(LineString, 4326) NOT NULL
);
CREATE INDEX geo_streets_geom ON app.geo_streets USING gist (geom);

-- Нутгийн нэр. Хилийн цоорхойд том нэгжээр нь хариулна. Монголоос гадуур — NULL.
CREATE FUNCTION app.area_name(p_lat double precision, p_lon double precision) RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT a.label FROM app.geo_areas a
   WHERE public.ST_Intersects(a.geom, public.ST_SetSRID(public.ST_MakePoint(p_lon, p_lat), 4326))
   ORDER BY a.level, a.label LIMIT 1
$$;

-- Нутаг + 60 метрийн доторх хамгийн ойр нэртэй гудамж, зам. 0.0009° нь Монголд ≥ 60 м.
CREATE FUNCTION app.address(p_lat double precision, p_lon double precision) RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT CASE WHEN a.label IS NOT NULL THEN concat_ws(', ', a.label, (
      SELECT x.name FROM (
        SELECT s.name, public.ST_Distance(s.geom::public.geography, p.g::public.geography) AS away
          FROM app.geo_streets s, (SELECT public.ST_SetSRID(public.ST_MakePoint(p_lon, p_lat), 4326) AS g) p
         WHERE s.geom OPERATOR(public.&&) public.ST_Expand(p.g, 0.0009)) x
       WHERE x.away <= 60 ORDER BY x.away, x.name LIMIT 1)) END
    FROM (SELECT app.area_name(p_lat, p_lon) AS label) a
$$;

-- Байгууллагын геозон дотор байвал түүний нэр; давхацсан бол хамгийн жижиг нь. Дуудагчийн эрх, RLS-ээр.
CREATE FUNCTION app.geofence_at(p_tenant uuid, p_lat double precision, p_lon double precision) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT g.name
    FROM (SELECT f.name, f.geometry, f.radius_m, f.width_m, p.g AS point
            FROM public.geofences f, (SELECT public.ST_SetSRID(public.ST_MakePoint(p_lon, p_lat), 4326) AS g) p
           WHERE f.tenant_id = p_tenant ORDER BY f.geometry OPERATOR(public.<->) p.g LIMIT 50) g
   WHERE public.ST_DWithin(g.geometry::public.geography, g.point::public.geography, coalesce(g.radius_m, g.width_m / 2, 0))
   ORDER BY coalesce(g.radius_m, g.width_m / 2, sqrt(public.ST_Area(g.geometry::public.geography))), g.name LIMIT 1
$$;

-- Тайланд олон цэгийг нэг дор: оролтын дарааллаар.
CREATE FUNCTION app.report_addresses(p_lat double precision[], p_lon double precision[]) RETURNS SETOF text
  LANGUAGE sql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$ SELECT app.address(x.lat, x.lon) FROM unnest(p_lat, p_lon) WITH ORDINALITY x (lat, lon, n) ORDER BY x.n $$;

-- Дүрмийн текстийн {place}: ойр геозонгүй бол «тэмдэглээгүй газар»-ын оронд баг, хороо. Гадаад сувагт гардаг тул
-- гудамжийг бичихгүй (ADR-0019 §7: яг байршил гаргахгүй).
CREATE OR REPLACE FUNCTION app.geofence_place(p_tenant uuid, p_lat double precision, p_lon double precision) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_point public.geometry;
  v_name  text;
  v_away  double precision;
BEGIN
  IF p_lat IS NULL OR p_lon IS NULL THEN
    RETURN 'байршил тодорхойгүй';
  END IF;
  v_point := public.ST_SetSRID(public.ST_MakePoint(p_lon, p_lat), 4326);
  SELECT x.name, x.away INTO v_name, v_away
    FROM (SELECT g.name, coalesce(g.radius_m, g.width_m / 2, sqrt(public.ST_Area(g.geometry::public.geography))) AS size,
                 greatest(0, public.ST_Distance(g.geometry::public.geography, v_point::public.geography)
                             - coalesce(g.radius_m, g.width_m / 2, 0)) AS away
            FROM (SELECT f.name, f.geometry, f.radius_m, f.width_m FROM public.geofences f
                   WHERE f.tenant_id = p_tenant ORDER BY f.geometry OPERATOR(public.<->) v_point LIMIT 50) g) x
   ORDER BY x.away, x.size, x.name LIMIT 1;
  RETURN CASE
    WHEN v_name IS NULL OR v_away > 50000 THEN coalesce(app.area_name(p_lat, p_lon), 'тэмдэглээгүй газар')
    WHEN v_away = 0 THEN v_name
    WHEN v_away < 950 THEN format('%s (%s м зайд)', v_name, greatest(100, round(v_away / 100) * 100))
    ELSE format('%s (%s км зайд)', v_name, trim_scale(round(v_away::numeric / 1000, 1)))
  END;
END $$;

GRANT SELECT ON app.geo_areas, app.geo_streets TO gps_app, gps_reports_writer, gps_alert_writer;
GRANT CREATE ON SCHEMA app TO gps_reports_writer;
ALTER FUNCTION app.report_addresses(double precision[], double precision[]) OWNER TO gps_reports_writer;
REVOKE CREATE ON SCHEMA app FROM gps_reports_writer;
REVOKE EXECUTE ON FUNCTION app.area_name(double precision, double precision), app.address(double precision, double precision),
  app.geofence_at(uuid, double precision, double precision), app.report_addresses(double precision[], double precision[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.area_name(double precision, double precision) TO gps_app, gps_reports_writer, gps_alert_writer;
GRANT EXECUTE ON FUNCTION app.address(double precision, double precision) TO gps_app, gps_reports_writer;
GRANT EXECUTE ON FUNCTION app.geofence_at(uuid, double precision, double precision) TO gps_app;
GRANT EXECUTE ON FUNCTION app.report_addresses(double precision[], double precision[]) TO gps_reports;

-- migrate:down
CREATE OR REPLACE FUNCTION app.geofence_place(p_tenant uuid, p_lat double precision, p_lon double precision) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_point public.geometry;
  v_name  text;
  v_away  double precision;
BEGIN
  IF p_lat IS NULL OR p_lon IS NULL THEN
    RETURN 'байршил тодорхойгүй';
  END IF;
  v_point := public.ST_SetSRID(public.ST_MakePoint(p_lon, p_lat), 4326);
  SELECT x.name, x.away INTO v_name, v_away
    FROM (SELECT g.name, coalesce(g.radius_m, g.width_m / 2, sqrt(public.ST_Area(g.geometry::public.geography))) AS size,
                 greatest(0, public.ST_Distance(g.geometry::public.geography, v_point::public.geography)
                             - coalesce(g.radius_m, g.width_m / 2, 0)) AS away
            FROM (SELECT f.name, f.geometry, f.radius_m, f.width_m FROM public.geofences f
                   WHERE f.tenant_id = p_tenant ORDER BY f.geometry OPERATOR(public.<->) v_point LIMIT 50) g) x
   ORDER BY x.away, x.size, x.name LIMIT 1;
  RETURN CASE
    WHEN v_name IS NULL OR v_away > 50000 THEN 'тэмдэглээгүй газар'
    WHEN v_away = 0 THEN v_name
    WHEN v_away < 950 THEN format('%s (%s м зайд)', v_name, greatest(100, round(v_away / 100) * 100))
    ELSE format('%s (%s км зайд)', v_name, trim_scale(round(v_away::numeric / 1000, 1)))
  END;
END $$;

DROP FUNCTION app.report_addresses(double precision[], double precision[]);
DROP FUNCTION app.geofence_at(uuid, double precision, double precision);
DROP FUNCTION app.address(double precision, double precision);
DROP FUNCTION app.area_name(double precision, double precision);
DROP TABLE app.geo_streets;
DROP TABLE app.geo_areas;
