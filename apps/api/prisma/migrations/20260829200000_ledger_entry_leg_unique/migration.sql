-- Ledger postings were made idempotent by a count-then-insert on
-- transactionId, which two concurrent webhook replays can both pass. This
-- gives each leg a position within its transaction and makes
-- (transactionId, legIndex) unique, so the database — not application
-- timing — decides that a transaction is posted once.
--
-- Before applying in production, look for transactions that were already
-- double-posted by the old race. Each returned transactionId has at least one
-- leg (same accounts, same amount) written more than once; those need a
-- reversing entry by an operator — this migration does not delete money:
--
--   SELECT "transactionId", "debitAccountId", "creditAccountId", "amountMinor", COUNT(*)
--   FROM "ledger_entries"
--   GROUP BY 1, 2, 3, 4
--   HAVING COUNT(*) > 1
--   ORDER BY 1;
--
-- Existing rows are numbered in insertion order within their transaction so
-- the unique index can be created without failing on today's data.

ALTER TABLE "ledger_entries" ADD COLUMN "legIndex" INTEGER NOT NULL DEFAULT 0;

-- The append-only trigger rejects every UPDATE on this table, by design. The
-- one-off numbering below touches no money column, so the trigger is paused
-- for exactly this statement and re-armed before the index is built.
ALTER TABLE "ledger_entries" DISABLE TRIGGER trg_ledger_append_only;

UPDATE "ledger_entries" AS e
SET "legIndex" = numbered.rn - 1
FROM (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "transactionId" ORDER BY "id") AS rn
  FROM "ledger_entries"
) AS numbered
WHERE e."id" = numbered."id";

ALTER TABLE "ledger_entries" ENABLE TRIGGER trg_ledger_append_only;

DROP INDEX IF EXISTS "ledger_entries_transactionId_idx";
CREATE UNIQUE INDEX "ledger_entries_transactionId_legIndex_key" ON "ledger_entries"("transactionId", "legIndex");
