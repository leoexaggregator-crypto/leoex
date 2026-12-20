-- ═══════════════════════════════════════════════════════════════════════════
--  Two parties, two tables.
--
--  What the platform called a "customer" was always the party a parcel is
--  delivered TO. That is a recipient. The customer is the party the parcel
--  comes FROM — the shop, agent or walk-in sender who hands it over.
--
--  Step 1 renames the old table (and every column pointing at it) to
--  `recipients`. Step 2 creates a genuinely new `customers` table for senders
--  and hangs an optional `orders.customerId` off it. The rename must land
--  first: the new table reuses the freed-up name.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. customers → recipients ──────────────────────────────────────────────
ALTER TABLE "customers" RENAME TO "recipients";
ALTER TABLE "recipients" RENAME CONSTRAINT "customers_pkey" TO "recipients_pkey";
ALTER INDEX "customers_companyId_isRegistered_idx" RENAME TO "recipients_companyId_isRegistered_idx";
ALTER INDEX "customers_companyId_phone_key" RENAME TO "recipients_companyId_phone_key";
ALTER INDEX "customers_userId_key" RENAME TO "recipients_userId_key";
ALTER INDEX "idx_customers_phone_trgm" RENAME TO "idx_recipients_phone_trgm";
ALTER INDEX "idx_customers_name_trgm" RENAME TO "idx_recipients_name_trgm";

ALTER TABLE "addresses" RENAME COLUMN "customerId" TO "recipientId";
ALTER TABLE "addresses" RENAME CONSTRAINT "addresses_customerId_fkey" TO "addresses_recipientId_fkey";
ALTER INDEX "addresses_companyId_customerId_idx" RENAME TO "addresses_companyId_recipientId_idx";

ALTER TABLE "orders" RENAME COLUMN "customerId" TO "recipientId";
ALTER TABLE "orders" RENAME CONSTRAINT "orders_customerId_fkey" TO "orders_recipientId_fkey";

ALTER TABLE "notifications" RENAME COLUMN "customerId" TO "recipientId";
ALTER INDEX "notifications_customerId_createdAt_idx" RENAME TO "notifications_recipientId_createdAt_idx";

ALTER TABLE "support_tickets" RENAME COLUMN "customerId" TO "recipientId";

-- ── 2. The sender ──────────────────────────────────────────────────────────
CREATE TABLE "customers" (
    "id" BIGSERIAL NOT NULL,
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "sellerId" INTEGER NOT NULL,
    "code" TEXT,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "altPhone" TEXT,
    "email" TEXT,
    "nic" TEXT,
    "addressLine1" TEXT,
    "cityId" INTEGER,
    "notes" TEXT,
    "blockedAt" TIMESTAMP(3),
    "createdBy" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "customers_companyId_sellerId_phone_key" ON "customers"("companyId", "sellerId", "phone");
CREATE INDEX "customers_companyId_sellerId_name_idx" ON "customers"("companyId", "sellerId", "name");

ALTER TABLE "customers" ADD CONSTRAINT "customers_sellerId_fkey"
  FOREIGN KEY ("sellerId") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customers" ADD CONSTRAINT "customers_cityId_fkey"
  FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Free-text search over the sender list, same shape as the recipient indexes.
CREATE INDEX IF NOT EXISTS "idx_customers_phone_trgm" ON "customers" USING gin (phone gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "idx_customers_name_trgm" ON "customers" USING gin (name gin_trgm_ops);

-- Nullable: orders booked before senders were recorded have none, and a legacy
-- API client that only sends a recipient still books.
ALTER TABLE "orders" ADD COLUMN "customerId" BIGINT;
CREATE INDEX "orders_companyId_customerId_createdAt_idx" ON "orders"("companyId", "customerId", "createdAt");
ALTER TABLE "orders" ADD CONSTRAINT "orders_customerId_fkey"
  FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── 3. Permissions follow the rename ───────────────────────────────────────
-- Updating the slug in place keeps every role_permissions grant intact.
UPDATE "permissions" SET "slug" = 'recipient.read',  "resource" = 'recipient' WHERE "slug" = 'customer.read';
UPDATE "permissions" SET "slug" = 'recipient.block', "resource" = 'recipient' WHERE "slug" = 'customer.block';

-- ── 4. Notification templates follow the same vocabulary ───────────────────
-- `{{customer_name}}` always rendered the party the parcel goes to. That is
-- `{{recipient_name}}` now, which frees `{{customer_name}}` to mean the sender.
UPDATE "notification_templates"
   SET "body"    = REPLACE("body", '{{customer_name}}', '{{recipient_name}}'),
       "subject" = NULLIF(REPLACE(COALESCE("subject", ''), '{{customer_name}}', '{{recipient_name}}'), '')
 WHERE "body" LIKE '%{{customer_name}}%' OR "subject" LIKE '%{{customer_name}}%';

UPDATE "notification_templates"
   SET "variables" = (
     SELECT jsonb_agg(CASE WHEN v = '"customer_name"'::jsonb THEN '"recipient_name"'::jsonb ELSE v END)
       FROM jsonb_array_elements("variables") AS v
   ) || '["customer_name"]'::jsonb
 WHERE "variables" @> '["customer_name"]'::jsonb;
