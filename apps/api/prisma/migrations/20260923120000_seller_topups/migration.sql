-- Seller top-ups: a payment a seller has sent us, with the slip, waiting for
-- a person to check it. Approval writes an ordinary SELLER_REMITTANCE
-- adjustment, so nothing here touches the balance or the ledger on its own.
CREATE TYPE "TopupStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TABLE "seller_topups" (
    "id"            BIGSERIAL NOT NULL,
    "companyId"     INTEGER NOT NULL DEFAULT 1,
    "sellerId"      INTEGER NOT NULL,
    "amountMinor"   BIGINT NOT NULL,
    "currency"      TEXT NOT NULL DEFAULT 'LKR',
    "method"        TEXT NOT NULL,
    "reference"     TEXT,
    "paidOn"        TIMESTAMP(3) NOT NULL,
    "note"          TEXT,
    "fileId"        BIGINT NOT NULL,
    "status"        "TopupStatus" NOT NULL DEFAULT 'PENDING',
    "submittedBy"   BIGINT,
    "reviewedBy"    BIGINT,
    "reviewedAt"    TIMESTAMP(3),
    "approvedMinor" BIGINT,
    "rejectReason"  TEXT,
    "adjustmentId"  BIGINT,
    "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"     TIMESTAMP(3) NOT NULL,

    CONSTRAINT "seller_topups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_topups_amount_positive" CHECK ("amountMinor" > 0)
);

CREATE UNIQUE INDEX "seller_topups_adjustmentId_key" ON "seller_topups"("adjustmentId");
CREATE INDEX "seller_topups_companyId_status_createdAt_idx" ON "seller_topups"("companyId", "status", "createdAt");
CREATE INDEX "seller_topups_sellerId_createdAt_idx" ON "seller_topups"("sellerId", "createdAt");

ALTER TABLE "seller_topups" ADD CONSTRAINT "seller_topups_sellerId_fkey"
    FOREIGN KEY ("sellerId") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Where sellers are told to send the money. Shown on the top-up screen;
-- edited by Super Admin in System settings.
INSERT INTO "system_settings" ("companyId", "key", "value", "valueType", "isSecret", "description", "updatedAt")
VALUES (1, 'topup.payTo', '""', 'string', false,
        'Bank details shown to sellers on the Pay / top-up screen — bank, branch, account name and number. One line per item; leave empty to hide the box.',
        CURRENT_TIMESTAMP)
ON CONFLICT ("companyId", "key") DO NOTHING;

