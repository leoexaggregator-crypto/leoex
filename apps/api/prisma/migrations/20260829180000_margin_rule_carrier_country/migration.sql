-- Margin rules can be scoped to a carrier and/or a destination country, so an
-- international carrier's cost can carry its own markup ("DHL to UK: 20%").
ALTER TABLE "margin_rules" ADD COLUMN "courierId" INTEGER;
ALTER TABLE "margin_rules" ADD COLUMN "countryId" INTEGER;
ALTER TABLE "margin_rules" ADD CONSTRAINT "margin_rules_courierId_fkey" FOREIGN KEY ("courierId") REFERENCES "couriers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "margin_rules" ADD CONSTRAINT "margin_rules_countryId_fkey" FOREIGN KEY ("countryId") REFERENCES "countries"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "margin_rules_courierId_idx" ON "margin_rules"("courierId");
CREATE INDEX "margin_rules_countryId_idx" ON "margin_rules"("countryId");
