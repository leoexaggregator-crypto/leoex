-- Outbox for the WhatsApp notification service (webchat.lk).
--
-- A parcel's status change writes one row here inside the very transaction that
-- moves the parcel, and a worker drains the rows afterwards. That ordering is
-- the whole point: the HTTP call never blocks a request or holds a database
-- transaction open, and a status change that rolls back can never have
-- notified anybody.
--
-- Every change gets a row, including the statuses we deliberately do not
-- announce (PICKUP_REQUESTED, RETURN_REQUESTED, RETURNING) — those are written
-- straight to SKIPPED. A complete log is what lets the reconciliation sweep
-- distinguish "nobody told the bridge about this change" from "the bridge
-- decided, correctly, not to send anything".

-- SKIPPED is not a failure: the service sends nothing when the notification is
-- switched off, a duplicate, rate-capped, or has no template or phone number,
-- and retrying that would only get the same answer.
CREATE TYPE "WhatsAppDispatchStatus" AS ENUM ('QUEUED', 'SENT', 'SKIPPED', 'FAILED');

CREATE TABLE "whatsapp_dispatches" (
    "id"             BIGSERIAL NOT NULL,
    "companyId"      INTEGER NOT NULL DEFAULT 1,
    "shipmentId"     BIGINT NOT NULL,
    "internalStatus" "ShipmentStatus" NOT NULL,
    -- Null when our status has no counterpart in the service's twelve values.
    "serviceStatus"  TEXT,
    -- Denormalised: the service identifies a delivery by the tracking number
    -- and nothing else, and a dispatch must stay readable afterwards.
    "trackingNumber" TEXT NOT NULL,
    "status"         "WhatsAppDispatchStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts"       INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "messageId"      TEXT,
    "skipReason"     TEXT,
    "errorMessage"   TEXT,
    "occurredAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt"         TIMESTAMP(3),
    "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_dispatches_pkey" PRIMARY KEY ("id")
);

-- The worker's own query: what is due, oldest first.
CREATE INDEX "whatsapp_dispatches_status_nextAttemptAt_idx" ON "whatsapp_dispatches"("status", "nextAttemptAt");
-- The sweep's query: the latest row for a shipment.
CREATE INDEX "whatsapp_dispatches_shipmentId_id_idx" ON "whatsapp_dispatches"("shipmentId", "id");

ALTER TABLE "whatsapp_dispatches"
  ADD CONSTRAINT "whatsapp_dispatches_shipmentId_fkey" FOREIGN KEY ("shipmentId")
  REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
