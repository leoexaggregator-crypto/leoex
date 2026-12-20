-- Price-list tariffs: a rate cell can carry what we sell it for, and say how
-- much weight the base covers (per-kg beyond that, even inside a wide slab).
ALTER TABLE "pricing_rules" ADD COLUMN "includedGrams" INTEGER;
ALTER TABLE "pricing_rules" ADD COLUMN "sellBaseMinor" BIGINT;
ALTER TABLE "pricing_rules" ADD COLUMN "sellPerUnitMinor" BIGINT;
-- What the carrier charges us for a fee event (return, re-attempt).
ALTER TABLE "fee_rules" ADD COLUMN "courierCostMinor" BIGINT NOT NULL DEFAULT 0;
