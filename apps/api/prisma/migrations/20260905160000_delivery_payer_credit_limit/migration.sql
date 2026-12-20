-- Who pays the delivery charge, per order, and how far a seller may go into debt.
CREATE TYPE "DeliveryPayer" AS ENUM ('SENDER', 'RECIPIENT');

-- RECIPIENT is what every existing order did: the delivery charge rode along
-- with the goods on a COD-inclusive booking.
ALTER TABLE "orders" ADD COLUMN "deliveryPayer" "DeliveryPayer" NOT NULL DEFAULT 'RECIPIENT';

-- Zero means no limit, so no existing seller starts blocked.
ALTER TABLE "sellers" ADD COLUMN "creditLimitMinor" BIGINT NOT NULL DEFAULT 0;
