-- ═══════════════════════════════════════════════════════════════════════════
--  Seller-requested cancellations, and the label gate behind the carrier AWB.
--
--  1. `cancellation_requests` — a seller asks us to stop a parcel before it is
--     collected; platform staff approve or refuse. One open request per
--     shipment, enforced by a partial unique index rather than a plain unique
--     constraint, so a refused request never blocks a second attempt.
--
--  2. `couriers.requireAwbForLabel` — a seller may print the label only once
--     this carrier's own waybill is recorded against the parcel. Defaults to
--     true: every carrier we resell (Daraz Express included) hands out its own
--     waybill number, and a label printed before it exists cannot be scanned.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TYPE "CancellationStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'WITHDRAWN');

CREATE TABLE "cancellation_requests" (
    "id"           BIGSERIAL NOT NULL,
    "companyId"    INTEGER NOT NULL DEFAULT 1,
    "shipmentId"   BIGINT NOT NULL,
    "status"       "CancellationStatus" NOT NULL DEFAULT 'REQUESTED',
    "reason"       TEXT NOT NULL,
    "requestedBy"  BIGINT,
    "requestedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy"    BIGINT,
    "decidedAt"    TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"    TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cancellation_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "cancellation_requests_companyId_status_requestedAt_idx"
    ON "cancellation_requests"("companyId", "status", "requestedAt");
CREATE INDEX "cancellation_requests_shipmentId_idx"
    ON "cancellation_requests"("shipmentId");

ALTER TABLE "cancellation_requests"
    ADD CONSTRAINT "cancellation_requests_shipmentId_fkey"
    FOREIGN KEY ("shipmentId") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only one request may be open at a time. Decided rows are left alone so the
-- history of "they asked, we said no, they asked again" survives.
CREATE UNIQUE INDEX "cancellation_requests_one_open_per_shipment"
    ON "cancellation_requests"("shipmentId")
    WHERE "status" = 'REQUESTED';

ALTER TABLE "couriers" ADD COLUMN "requireAwbForLabel" BOOLEAN NOT NULL DEFAULT true;
