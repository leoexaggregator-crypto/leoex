-- Cities carry their platform pricing zone directly (Curfox-style city → zone
-- mapping). Quote-time zone resolution reads this first and only falls back to
-- matching the carrier zone code when a city has not been mapped yet.
ALTER TABLE "cities" ADD COLUMN "zoneId" INTEGER;
ALTER TABLE "cities" ADD CONSTRAINT "cities_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "cities_zoneId_idx" ON "cities"("zoneId");

-- Backfill from the existing carrier-zone mapping so nothing that quotes today
-- stops quoting: a city inherits the platform zone whose code matches the
-- carrier zone it is already in.
UPDATE "cities" c SET "zoneId" = z.id
FROM "courier_zone_cities" czc
JOIN "courier_zones" cz ON cz.id = czc."courierZoneId"
JOIN "zones" z ON z.code = cz.code AND z."companyId" = 1
WHERE czc."cityId" = c.id AND c."zoneId" IS NULL;
