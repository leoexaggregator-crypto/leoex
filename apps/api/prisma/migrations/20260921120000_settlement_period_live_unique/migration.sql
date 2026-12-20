-- A voided (FAILED) statement releases its period for a re-run — that is what
-- voiding is for — but the unique key on (seller, period) still counted the
-- FAILED row, so re-running the same period hit a unique violation and the
-- shop's payout slipped a whole cycle. Only live statements hold a period now.
--
-- Prisma cannot express a partial unique index, so the schema carries a plain
-- index under the name Prisma expects and the rule lives here.
DROP INDEX IF EXISTS "settlements_sellerId_periodFrom_periodTo_key";
CREATE INDEX IF NOT EXISTS "settlements_sellerId_periodFrom_periodTo_idx"
  ON "settlements" ("sellerId", "periodFrom", "periodTo");
CREATE UNIQUE INDEX IF NOT EXISTS "settlements_live_period_key"
  ON "settlements" ("sellerId", "periodFrom", "periodTo")
  WHERE "status" <> 'FAILED';
