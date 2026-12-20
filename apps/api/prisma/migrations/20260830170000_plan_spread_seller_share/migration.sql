-- Revenue share: the part of (sell price − courier cost) that goes to the seller.
ALTER TABLE "pricing_plans" ADD COLUMN "spreadSellerShareBp" INTEGER NOT NULL DEFAULT 0;
