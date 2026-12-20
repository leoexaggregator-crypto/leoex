-- ═══════════════════════════════════════════════════════════════════════════
--  Database-level guarantees that the application layer must not be trusted
--  to uphold on its own. Run after `prisma migrate deploy`.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. The tracking number is immutable ────────────────────────────────────
-- Commitment 01 of the architecture: AVC-2026-000458 never changes for the
-- life of the shipment. An ORM has no way to guarantee that; a trigger does.

CREATE OR REPLACE FUNCTION avc_reject_tracking_number_change()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.number IS DISTINCT FROM OLD.number
     OR NEW.prefix IS DISTINCT FROM OLD.prefix
     OR NEW.year IS DISTINCT FROM OLD.year
     OR NEW.sequence IS DISTINCT FROM OLD.sequence THEN
    RAISE EXCEPTION
      'Tracking number % is immutable (attempted change to %)', OLD.number, NEW.number
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tracking_number_immutable ON tracking_numbers;
CREATE TRIGGER trg_tracking_number_immutable
  BEFORE UPDATE ON tracking_numbers
  FOR EACH ROW EXECUTE FUNCTION avc_reject_tracking_number_change();

-- A tracking number is never reused, even for a cancelled or deleted shipment.
DROP TRIGGER IF EXISTS trg_tracking_number_no_delete ON tracking_numbers;
CREATE OR REPLACE FUNCTION avc_reject_tracking_number_delete()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Tracking number % cannot be deleted', OLD.number
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_tracking_number_no_delete
  BEFORE DELETE ON tracking_numbers
  FOR EACH ROW EXECUTE FUNCTION avc_reject_tracking_number_delete();


-- ── 2. Append-only ledger ──────────────────────────────────────────────────
-- Corrections are compensating entries, never edits. Enforced here so that no
-- future migration, script or ORM call can quietly rewrite financial history.

CREATE OR REPLACE FUNCTION avc_reject_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  -- TG_TABLE_NAME, not a hardcoded name: this trigger guards ledger_entries
  -- and audit_logs, and an incident is worse when the error names the wrong one.
  RAISE EXCEPTION
    '% is append-only — post a compensating entry instead of %', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_append_only ON ledger_entries;
CREATE TRIGGER trg_ledger_append_only
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION avc_reject_ledger_mutation();

-- Same rule for the raw carrier event log: it is the replay source and the
-- evidence trail for every carrier dispute.
DROP TRIGGER IF EXISTS trg_raw_events_no_update ON raw_carrier_events;
CREATE OR REPLACE FUNCTION avc_reject_raw_event_payload_change()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW."contentHash" IS DISTINCT FROM OLD."contentHash" THEN
    RAISE EXCEPTION 'raw_carrier_events payload is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_raw_events_no_update
  BEFORE UPDATE ON raw_carrier_events
  FOR EACH ROW EXECUTE FUNCTION avc_reject_raw_event_payload_change();

-- Audit log is append-only for the same reason.
DROP TRIGGER IF EXISTS trg_audit_append_only ON audit_logs;
CREATE TRIGGER trg_audit_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION avc_reject_ledger_mutation();


-- ── 3. Charge lines are frozen ─────────────────────────────────────────────
-- A rate card edited tomorrow cannot change what a shipment created today cost.

CREATE OR REPLACE FUNCTION avc_reject_charge_line_change()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION
    'charge_lines are frozen at confirmation — add a reversal line instead'
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_charge_lines_frozen ON charge_lines;
CREATE TRIGGER trg_charge_lines_frozen
  BEFORE UPDATE OR DELETE ON charge_lines
  FOR EACH ROW EXECUTE FUNCTION avc_reject_charge_line_change();


-- ── 4. Tracking-number sequence allocator ──────────────────────────────────
-- One sequence per (prefix, year), created lazily at first use. Non-blocking
-- under concurrency; gaps are expected and harmless because the number is an
-- identifier, not an audit count.

CREATE OR REPLACE FUNCTION avc_next_tracking_sequence(p_prefix TEXT, p_year INT)
RETURNS BIGINT AS $$
DECLARE
  seq_name TEXT := format('avc_tracking_%s_%s', lower(p_prefix), p_year);
  next_val BIGINT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relkind = 'S' AND relname = seq_name) THEN
    EXECUTE format('CREATE SEQUENCE IF NOT EXISTS %I START WITH 1', seq_name);
  END IF;
  EXECUTE format('SELECT nextval(%L)', seq_name) INTO next_val;
  RETURN next_val;
END;
$$ LANGUAGE plpgsql;


-- ── 5. Performance indexes Prisma cannot express ───────────────────────────

-- The tracking poller only ever looks at shipments still in motion. A partial
-- index keeps that scan small no matter how many delivered parcels accumulate.
CREATE INDEX IF NOT EXISTS idx_shipments_active_poll
  ON shipments (status, "lastEventAt")
  WHERE status NOT IN ('DELIVERED', 'RETURNED', 'CANCELLED', 'FAILED');

-- Admin search over both parties: recipients (delivered to) and customers
-- (handed the parcel over).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_recipients_phone_trgm
  ON recipients USING gin (phone gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_recipients_name_trgm
  ON recipients USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_customers_phone_trgm
  ON customers USING gin (phone gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_customers_name_trgm
  ON customers USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_addresses_line1_trgm
  ON addresses USING gin (line1 gin_trgm_ops);

-- COD ageing: the daily exposure report per carrier.
CREATE INDEX IF NOT EXISTS idx_cod_outstanding
  ON cod_transactions ("courierId", "collectedAt")
  WHERE status IN ('COLLECTED', 'IN_REMITTANCE');

-- The unmapped-event inbox.
CREATE INDEX IF NOT EXISTS idx_raw_events_unmapped
  ON raw_carrier_events ("receivedAt")
  WHERE "mapResult" = 'UNMAPPED';

-- One open cancellation request per shipment. Partial, so a refused request
-- never blocks the seller from asking again after they fix whatever was wrong.
CREATE UNIQUE INDEX IF NOT EXISTS cancellation_requests_one_open_per_shipment
  ON cancellation_requests ("shipmentId")
  WHERE status = 'REQUESTED';
