-- load.sh ачаалсан geo_raw.* → app.geo_areas, app.geo_streets. Нэг transaction: ачаалж байхад хуучин хаяг хэвээр.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TEMP TABLE sums ON COMMIT DROP AS
  SELECT s.id, s.parent_id, public.ST_MakeValid(s.geom) AS geom,
         CASE WHEN s.parent_id = 11
              THEN coalesce((ARRAY['БНД','БХД','БГД','БЗД','НД','СХД','СБД','ХУД','ЧД'])[array_position(ARRAY[1101,1104,1107,1110,1113,1116,1119,1121,1125], s.id::int)],
                            btrim(s.name_l1) || ' дүүрэг')
              ELSE btrim(a.name) || ' аймаг, ' || btrim(s.name_l1) || ' сум' END AS label
    FROM geo_raw.sum s JOIN geo_raw.aimag a ON a.au1_code::int = s.parent_id;

-- Баг, хорооны файлын сумын код хуучирсан (жишээ нь Хан-Уул 01122): нэг кодтой багууд хамгийн олноороо аль суманд
-- байгаагаар нь тааруулна.
CREATE TEMP TABLE homes ON COMMIT DROP AS
  SELECT DISTINCT ON (k.au2_code) k.au2_code, s.id
    FROM geo_raw.khoroo k JOIN sums s ON public.ST_Contains(s.geom, public.ST_PointOnSurface(k.geom))
   GROUP BY k.au2_code, s.id ORDER BY k.au2_code, count(*) DESC, (k.au2_code::int = s.id) DESC, s.id;

-- TRUNCATE биш: тэр нь дуустал хаяг уншилт, анхааруулга үүсгэлтийг түгжинэ.
DELETE FROM app.geo_areas;
DELETE FROM app.geo_streets;
INSERT INTO app.geo_areas (level, label, geom)
  SELECT x.level, x.label, (public.ST_Dump(public.ST_CollectionExtract(p.g, 3))).geom
    FROM (
      -- «3-р баг, Тийрэг», «1- баг, Лүн», «35-хороо», «Суугаант 5-р баг» → «3-р баг», «35-р хороо».
      SELECT 1 AS level, s.label || ', ' || coalesce(m.p[1] || '-р ' || coalesce(m.p[2], 'баг'), btrim(k.name)) AS label, public.ST_MakeValid(k.geom) AS geom
        FROM geo_raw.khoroo k JOIN homes h USING (au2_code) JOIN sums s ON s.id = h.id
        LEFT JOIN LATERAL regexp_match(k.name, '(\d+)\s*-+\s*(?:р\s*)?(?:(баг|хороо|хэсэг)|ба\M|,)') m (p) ON true
      UNION ALL SELECT 2, label, geom FROM sums
      UNION ALL SELECT 3, CASE WHEN au1_code = '011' THEN 'Улаанбаатар' ELSE btrim(name) || ' аймаг' END, public.ST_MakeValid(geom) FROM geo_raw.aimag
    ) x, LATERAL public.ST_Subdivide(x.geom, 128) p (g);

-- Гудамж, зам. Монгол нэргүй, хилийн гаднах, зураг зурсан хүний тэмдэглэлтэйг орхино.
INSERT INTO app.geo_streets (name, geom)
  SELECT n.name, p.g
    FROM (
      SELECT s.geom, s.highway, btrim(regexp_replace(regexp_replace(
               CASE WHEN r.name ~ '[A-Za-zÀ-ɏ][^А-Яа-яЁёӨөҮү]*-\s*[А-Яа-яЁёӨөҮү]' THEN NULL
                    ELSE regexp_replace(r.name, '[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ0-9 .,''’–-]*', ' ', 'g') END,
               '\s+[–—-]\s+', ' – ', 'g'), '\s+', ' ', 'g'), ' ,;"-') AS name
        FROM geo_raw.streets s, LATERAL (
          -- Хаалт доторх тайлбар, цэгтэй таслалын араас залгасан нэр, монгол бичгийг авахгүй.
          SELECT regexp_replace(split_part(coalesce(substring(s.other_tags FROM '"name:mn"=>"([^"]+)"'), s.name), ';', 1), '\([^)]*\)|[᠀-᢯·]', ' ', 'g') AS name) r
       WHERE s.highway IN ('motorway','trunk','primary','secondary','tertiary','unclassified','residential','living_street','pedestrian','road')
    ) c,
    LATERAL (SELECT CASE WHEN c.name LIKE '% – %' AND c.name !~* '(зам|гудамж|чөлөө|тойруу)$' THEN c.name || ' зам' ELSE c.name END AS name) n,
    LATERAL public.ST_Subdivide(c.geom, 32) p (g)
   WHERE length(n.name) BETWEEN 3 AND 60 AND n.name ~ '[А-Яа-яӨөҮү]{2}' AND n.name !~* '(анхбаяр|явсан|цооног|[/{}<>→\\])'
     AND EXISTS (SELECT 1 FROM geo_raw.aimag a WHERE public.ST_Intersects(a.geom, c.geom));

DO $$
DECLARE a int; s int;
BEGIN
  SELECT count(DISTINCT label) INTO a FROM app.geo_areas WHERE level = 1;
  SELECT count(DISTINCT name) INTO s FROM app.geo_streets;
  -- Дутуу файл ачаалж, ажиллаж байгаа хаягийг дарахгүй.
  IF a < 1500 OR s < 500 THEN RAISE EXCEPTION 'Өгөгдөл дутуу: % баг/хороо, % гудамж. Юу ч өөрчлөөгүй.', a, s; END IF;
  RAISE WARNING 'Хаяг: % баг/хороо, % гудамж, зам', a, s;
END $$;
COMMIT;
VACUUM (ANALYZE) app.geo_areas, app.geo_streets;
