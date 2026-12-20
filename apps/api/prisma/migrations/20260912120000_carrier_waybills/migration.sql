-- The carrier's own waybill, stored as the carrier issued it.
--
-- Daraz Express prints its own waybill and its hub will not act on anything
-- else: the barcode, the routing code and the layout are theirs. So the page
-- is kept whole — one PDF page per shipment, in the file store — and every
-- surface that prints it rasterises that page rather than rebuilding it.
--
-- The columns beside the file are read off the page and are knowledge, not
-- output: `awb` is the number staff used to type in by hand (recording it here
-- is what lifts the label's waybill gate), `routingCode` is the hub sort code
-- printed large on the page, and `text` is everything the page says, kept so a
-- page that matched nothing on upload can be matched later without re-reading
-- the PDF.
CREATE TABLE "carrier_waybills" (
    "id"          BIGSERIAL NOT NULL,
    "shipmentId"  BIGINT NOT NULL,
    "courierId"   INTEGER,
    "fileId"      BIGINT NOT NULL,
    "awb"         TEXT,
    "routingCode" TEXT,
    "isCod"       BOOLEAN,
    -- Page geometry in PDF points, so a renderer can size the page without
    -- opening the file first.
    "widthPt"     DOUBLE PRECISION,
    "heightPt"    DOUBLE PRECISION,
    "text"        TEXT,
    -- What the admin actually dropped on the upload screen, and which page of
    -- it this was — a Daraz bulk print is one PDF of many parcels.
    "sourceName"  TEXT,
    "sourcePage"  INTEGER,
    "uploadedBy"  BIGINT,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_waybills_pkey" PRIMARY KEY ("id")
);

-- One waybill per shipment. Re-uploading replaces it rather than accumulating
-- pages, because two waybills for one parcel is two parcels to a hub.
CREATE UNIQUE INDEX "carrier_waybills_shipmentId_key" ON "carrier_waybills"("shipmentId");
CREATE INDEX "carrier_waybills_awb_idx" ON "carrier_waybills"("awb");
CREATE INDEX "carrier_waybills_createdAt_idx" ON "carrier_waybills"("createdAt");

ALTER TABLE "carrier_waybills"
  ADD CONSTRAINT "carrier_waybills_shipmentId_fkey" FOREIGN KEY ("shipmentId")
  REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "carrier_waybills"
  ADD CONSTRAINT "carrier_waybills_courierId_fkey" FOREIGN KEY ("courierId")
  REFERENCES "couriers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
