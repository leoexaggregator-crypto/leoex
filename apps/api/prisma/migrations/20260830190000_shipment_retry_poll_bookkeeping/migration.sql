-- Carrier booking retries back off and tracking polls rotate instead of starving.
ALTER TABLE "shipments" ADD COLUMN "nextBookingAttemptAt" TIMESTAMP(3);
ALTER TABLE "shipments" ADD COLUMN "lastPolledAt" TIMESTAMP(3);
