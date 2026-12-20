-- A branch as the delivery company knows it.
--
-- To a carrier, LEOEX is one shipper with many collection points, so every
-- branch has to exist on their side before a parcel can name it. `externalCode`
-- is globally unique across LEOEX because a branch's own `code` is only unique
-- per seller and the carrier has a single namespace for all of them.
CREATE TABLE "carrier_warehouses" (
    "id"               BIGSERIAL NOT NULL,
    "companyId"        INTEGER NOT NULL DEFAULT 1,
    "courierId"        INTEGER NOT NULL,
    "branchId"         INTEGER NOT NULL,
    "externalCode"     TEXT NOT NULL,
    "name"             TEXT NOT NULL,
    -- Their address id for our address, returned when they convert it. We
    -- cannot invent this value, so it is stored the moment they hand it over.
    "carrierAddressId" TEXT,
    "type"             TEXT NOT NULL DEFAULT 'NORMAL',
    "syncedAt"         TIMESTAMP(3),
    "lastError"        TEXT,
    "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"        TIMESTAMP(3) NOT NULL,

    CONSTRAINT "carrier_warehouses_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "carrier_warehouses_courierId_branchId_key" ON "carrier_warehouses"("courierId", "branchId");
CREATE UNIQUE INDEX "carrier_warehouses_courierId_externalCode_key" ON "carrier_warehouses"("courierId", "externalCode");
CREATE INDEX "carrier_warehouses_companyId_courierId_syncedAt_idx" ON "carrier_warehouses"("companyId", "courierId", "syncedAt");

ALTER TABLE "carrier_warehouses" ADD CONSTRAINT "carrier_warehouses_courierId_fkey"
    FOREIGN KEY ("courierId") REFERENCES "couriers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "carrier_warehouses" ADD CONSTRAINT "carrier_warehouses_branchId_fkey"
    FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
