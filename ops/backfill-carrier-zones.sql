-- 2026-09-05: the 71 towns added on 2026-09-01 got a platform zone but no
-- carrier zone, so every quote to them returned zero options ("Delivery city
-- is not in this carrier network") and the booking form could not be saved.
-- District -> carrier zone is 1:1 in the existing data for both couriers, so
-- each missing city inherits its district's zone. Insert-only, idempotent.
BEGIN;

WITH district_zone AS (
  SELECT DISTINCT c.district, cz."courierId", cz.id AS zone_id
  FROM cities c
  JOIN courier_zone_cities czc ON czc."cityId" = c.id
  JOIN courier_zones cz ON cz.id = czc."courierZoneId"
),
missing AS (
  SELECT c.id, c.district FROM cities c
  WHERE c."isActive"
    AND NOT EXISTS (SELECT 1 FROM courier_zone_cities z WHERE z."cityId" = c.id)
)
INSERT INTO courier_zone_cities ("courierZoneId", "cityId")
SELECT dz.zone_id, m.id
FROM missing m
JOIN district_zone dz ON dz.district = m.district
ON CONFLICT ("courierZoneId", "cityId") DO NOTHING;

-- Anything still unmapped needs a zone chosen by hand.
SELECT c.id, c.name, c.district, c."zoneId" AS platform_zone
FROM cities c
WHERE c."isActive"
  AND NOT EXISTS (SELECT 1 FROM courier_zone_cities z WHERE z."cityId" = c.id)
ORDER BY c.district, c.name;

COMMIT;
