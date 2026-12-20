-- The carrier side of the book.
--
-- Freight was credited to CARRIER_PAYABLE on every delivery and nothing ever
-- debited it back, so what we owe a delivery company only ever grew. This adds
-- the payment record that closes it, plus the two facts about a carrier that
-- decide how its money behaves: whether it deducts freight before remitting,
-- and what day it bills on.

CREATE TYPE "CarrierPaymentMethod" AS ENUM ('BANK_TRANSFER', 'CASH', 'CHEQUE', 'NETTED_OFF_COD', 'WRITE_OFF');

ALTER TABLE "couriers" ADD COLUMN "remitsNetOfFreight" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "couriers" ADD COLUMN "billingDay" INTEGER;

CREATE TABLE "carrier_payments" (
    "id"           BIGSERIAL NOT NULL,
    "companyId"    INTEGER NOT NULL DEFAULT 1,
    "courierId"    INTEGER NOT NULL,
    "reference"    TEXT NOT NULL,
    "periodFrom"   TIMESTAMP(3),
    "periodTo"     TIMESTAMP(3),
    "amountMinor"  BIGINT NOT NULL,
    "currency"     TEXT NOT NULL DEFAULT 'LKR',
    "method"       "CarrierPaymentMethod" NOT NULL DEFAULT 'BANK_TRANSFER',
    "remittanceId" BIGINT,
    "note"         TEXT,
    "paidAt"       TIMESTAMP(3) NOT NULL,
    "createdBy"    BIGINT,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_payments_pkey" PRIMARY KEY ("id")
);

-- Paying the same carrier invoice twice is refused, not merely reported.
CREATE UNIQUE INDEX "carrier_payments_courierId_reference_key" ON "carrier_payments"("courierId", "reference");
CREATE INDEX "carrier_payments_companyId_paidAt_idx" ON "carrier_payments"("companyId", "paidAt");
CREATE INDEX "carrier_payments_courierId_paidAt_idx" ON "carrier_payments"("courierId", "paidAt");

ALTER TABLE "carrier_payments" ADD CONSTRAINT "carrier_payments_courierId_fkey"
    FOREIGN KEY ("courierId") REFERENCES "couriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
