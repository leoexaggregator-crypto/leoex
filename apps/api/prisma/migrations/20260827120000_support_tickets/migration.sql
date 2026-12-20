-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'WAITING_ON_USER', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "TicketPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "TicketCategory" AS ENUM ('DELIVERY_ISSUE', 'COURIER_ISSUE', 'PAYMENT_ISSUE', 'COD_ISSUE', 'SELLER_ISSUE', 'TECHNICAL_ISSUE', 'OTHER');

-- DropIndex
DROP INDEX "idx_addresses_line1_trgm";

-- DropIndex
DROP INDEX "idx_customers_name_trgm";

-- DropIndex
DROP INDEX "idx_customers_phone_trgm";

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" BIGSERIAL NOT NULL,
    "companyId" INTEGER NOT NULL DEFAULT 1,
    "reference" TEXT NOT NULL,
    "category" "TicketCategory" NOT NULL,
    "priority" "TicketPriority" NOT NULL DEFAULT 'NORMAL',
    "status" "TicketStatus" NOT NULL DEFAULT 'OPEN',
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "sellerId" INTEGER,
    "customerId" BIGINT,
    "raisedByUserId" BIGINT,
    "contactName" TEXT,
    "contactPhone" TEXT,
    "contactEmail" TEXT,
    "shipmentId" BIGINT,
    "assignedToUserId" BIGINT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "firstResponseAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_messages" (
    "id" BIGSERIAL NOT NULL,
    "ticketId" BIGINT NOT NULL,
    "authorUserId" BIGINT,
    "authorName" TEXT NOT NULL,
    "isInternal" BOOLEAN NOT NULL DEFAULT false,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ticket_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_preferences" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT NOT NULL,
    "widgets" JSONB NOT NULL,
    "dateRange" TEXT NOT NULL DEFAULT '30d',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dashboard_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_reference_key" ON "support_tickets"("reference");

-- CreateIndex
CREATE INDEX "support_tickets_companyId_status_priority_createdAt_idx" ON "support_tickets"("companyId", "status", "priority", "createdAt");

-- CreateIndex
CREATE INDEX "support_tickets_sellerId_status_idx" ON "support_tickets"("sellerId", "status");

-- CreateIndex
CREATE INDEX "support_tickets_shipmentId_idx" ON "support_tickets"("shipmentId");

-- CreateIndex
CREATE INDEX "support_tickets_assignedToUserId_status_idx" ON "support_tickets"("assignedToUserId", "status");

-- CreateIndex
CREATE INDEX "ticket_messages_ticketId_createdAt_idx" ON "ticket_messages"("ticketId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "dashboard_preferences_userId_key" ON "dashboard_preferences"("userId");

-- AddForeignKey
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

