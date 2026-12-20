-- Bookings that could not be priced, kept exactly as they were typed.
CREATE TYPE "OrderDraftStatus" AS ENUM ('OPEN', 'CONVERTED', 'DISCARDED');

CREATE TABLE "order_drafts" (
    "id" BIGSERIAL NOT NULL,
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "sellerId" INTEGER NOT NULL,
    "branchId" INTEGER,
    "status" "OrderDraftStatus" NOT NULL DEFAULT 'OPEN',
    "reasonCode" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "recipientName" TEXT NOT NULL,
    "recipientPhone" TEXT NOT NULL,
    "cityLabel" TEXT,
    "destCityId" INTEGER,
    "weightGrams" INTEGER NOT NULL,
    "codAmountMinor" BIGINT NOT NULL DEFAULT 0,
    "createdBy" BIGINT,
    "resolvedBy" BIGINT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "convertedOrderId" BIGINT,
    "convertedTrackingNumber" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "order_drafts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "order_drafts_companyId_status_createdAt_idx" ON "order_drafts"("companyId", "status", "createdAt");
CREATE INDEX "order_drafts_companyId_sellerId_createdAt_idx" ON "order_drafts"("companyId", "sellerId", "createdAt");
CREATE INDEX "order_drafts_companyId_destCityId_status_idx" ON "order_drafts"("companyId", "destCityId", "status");

ALTER TABLE "order_drafts" ADD CONSTRAINT "order_drafts_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_drafts" ADD CONSTRAINT "order_drafts_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "order_drafts" ADD CONSTRAINT "order_drafts_destCityId_fkey" FOREIGN KEY ("destCityId") REFERENCES "cities"("id") ON DELETE SET NULL ON UPDATE CASCADE;
