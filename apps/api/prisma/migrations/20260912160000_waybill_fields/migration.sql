-- What the carrier's waybill says, kept as fields rather than as a page.
--
-- An A6 waybill does not survive being squeezed onto a 58 mm roll: the type
-- comes out at two millimetres and the barcode stops scanning. So the details
-- are lifted off the page at upload and the roll printer sets them again,
-- large. Holding them here means printing is a database read — no PDF is
-- opened, nothing is rendered, and a strip comes out in milliseconds.
--
-- `qrText` is what the carrier's own QR encodes, decoded off the rendered page
-- rather than rebuilt from the fields below: the order they pack it in is
-- theirs, and a reconstruction would be our data wearing their label.
ALTER TABLE "carrier_waybills" ADD COLUMN "qrText" TEXT;
ALTER TABLE "carrier_waybills" ADD COLUMN "fields" JSONB;
