import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, day, money, newIdempotencyKey, when } from '../../api';
import { useAuth } from '../../auth';
import { Column, DataPage } from '../../components/DataPage';
import { RowActions } from '../../components/Form';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { PageGuide } from '../../components/FinanceHelp';
import { human } from '../../components/human';

/**
 * Payment slips sellers have uploaded from the app's "Pay LEOEX" screen.
 *
 * Nothing a seller sends moves their balance on its own. Approving a slip
 * books it exactly like "Record cash" on Seller money — the same adjustment,
 * the same ledger posting — so a top-up and a counter collection are one kind
 * of money on every statement and in the balance check.
 */

interface Row {
  id: string; seller_id: number; seller: string; seller_phone: string | null;
  amount_minor: string; currency: string; method: string; reference: string | null;
  paid_on: string; note: string | null; status: string;
  approved_minor: string | null; reject_reason: string | null;
  reviewed_at: string | null; submitted_at: string;
  seller_owes_minor: string | null;
}

const TONE: Record<string, string> = { PENDING: 'warn', APPROVED: 'go', REJECTED: 'bad', CANCELLED: '' };
const METHOD: Record<string, string> = { BANK_TRANSFER: 'Bank transfer', BANK_DEPOSIT: 'Bank deposit', ONLINE: 'Online payment', CHEQUE: 'Cheque' };

export function SellerPayments() {
  const { can } = useAuth();
  const toast = useToast();
  const [refresh, setRefresh] = useState(0);
  const [approving, setApproving] = useState<Row | null>(null);
  const [rejecting, setRejecting] = useState<Row | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const reviewer = can('adjustment.approve');

  const viewSlip = async (r: Row) => {
    setActionError(null);
    try {
      const blob = await api<Blob>(`/v1/admin/topups/${r.id}/file`, { blob: true });
      window.open(URL.createObjectURL(blob), '_blank', 'noopener');
    } catch (e) { setActionError(e); }
  };

  const columns: Column<Row>[] = [
    { key: 'submitted', header: 'Sent', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(r.submitted_at)}</span> },
    {
      key: 'seller', header: 'Seller', render: (r) => (
        <>
          <Link to={`/admin/sellers/${r.seller_id}`}><strong>{r.seller}</strong></Link>
          <div className="hint">{r.seller_phone ?? '—'}</div>
        </>
      ),
    },
    {
      key: 'paid', header: 'Payment', render: (r) => (
        <>
          {METHOD[r.method] ?? r.method} · {day(r.paid_on)}
          {r.reference ? <div className="hint mono">{r.reference}</div> : null}
          {r.note ? <div className="hint" style={{ maxWidth: 240 }}>{r.note}</div> : null}
        </>
      ),
    },
    {
      key: 'amount', header: 'Amount', numeric: true, render: (r) => (
        <>
          <strong>{money(r.amount_minor)}</strong>
          {r.approved_minor && r.approved_minor !== r.amount_minor ? <div className="hint">booked {money(r.approved_minor)}</div> : null}
        </>
      ),
    },
    {
      key: 'owes', header: 'Seller owes now', numeric: true,
      render: (r) => (r.seller_owes_minor == null ? '—' : r.seller_owes_minor === '0' ? <span className="hint">nothing</span> : money(r.seller_owes_minor)),
    },
    {
      key: 'status', header: 'Status', render: (r) => (
        <>
          <Badge tone={TONE[r.status] ?? ''}>{human(r.status)}</Badge>
          {r.reject_reason ? <div className="hint" style={{ maxWidth: 220 }}>{r.reject_reason}</div> : null}
        </>
      ),
    },
    {
      key: 'actions', header: '', width: 240, render: (r) => (
        <RowActions>
          <button className="btn sm" onClick={() => viewSlip(r)}>View slip</button>
          {reviewer && r.status === 'PENDING' ? <>
            <button className="btn sm primary" onClick={() => setApproving(r)}>Approve</button>
            <button className="btn sm danger" onClick={() => setRejecting(r)}>Reject</button>
          </> : null}
        </RowActions>
      ),
    },
  ];

  return (
    <>
      <DataPage
        title="Top-ups (slips)"
        description="Bank slips merchants uploaded when paying what they owe LEOEX."
        guide={<PageGuide id="topups" />}
        endpoint="/v1/admin/topups" columns={columns} rowKey={(r) => r.id} refreshKey={refresh}
        exportName="seller-payments" exportDateLabel="date the slip was sent" searchPlaceholder="Seller or reference"
        filters={[{ key: 'status', label: 'All statuses', options: Object.keys(TONE).map((v) => ({ value: v, label: human(v) })) }]}
        banner={(raw) => {
          const s = raw.summary as { pending_count: number; pending_minor: string } | undefined;
          return (
            <>
              {s && s.pending_count > 0 ? (
                <div className="note warn" style={{ marginBottom: 14 }}>
                  <strong>{s.pending_count} slip{s.pending_count === 1 ? '' : 's'} waiting — {money(s.pending_minor)}.</strong>
                  <span className="hint"> Match each one against the bank statement before approving.</span>
                </div>
              ) : null}
              {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}
            </>
          );
        }}
        emptyTitle="No payment slips" emptyHint="When a seller pays from the app, their slip lands here for review."
      />

      {approving ? (
        <ApproveModal
          row={approving}
          onView={() => viewSlip(approving)}
          onClose={() => setApproving(null)}
          onSaved={(amount) => { toast.ok('Approved', `${money(amount)} credited to ${approving.seller}`); setApproving(null); bump(); }}
        />
      ) : null}

      <Confirm
        open={Boolean(rejecting)}
        danger
        title="Reject this slip?"
        body={<>{rejecting?.seller} · {money(rejecting?.amount_minor ?? '0')}. Nothing is credited. The seller sees your reason in the app, so write it for them — e.g. “No such transfer on our statement”.</>}
        requireReason
        confirmLabel="Reject"
        onCancel={() => setRejecting(null)}
        onConfirm={async (reason) => {
          const row = rejecting!;
          setRejecting(null); setActionError(null);
          try { await api(`/v1/admin/topups/${row.id}/reject`, { method: 'POST', body: { reason } }); toast.ok('Rejected', row.seller); bump(); }
          catch (e) { setActionError(e); }
        }}
      />
    </>
  );
}

function ApproveModal({ row, onView, onClose, onSaved }: { row: Row; onView: () => void; onClose: () => void; onSaved: (minor: string) => void }) {
  const [amount, setAmount] = useState((Number(row.amount_minor) / 100).toFixed(2));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [idemKey] = useState(newIdempotencyKey);

  const submit = async () => {
    const minor = BigInt(Math.round(Number(amount.replace(/,/g, '')) * 100));
    if (!(minor > 0n)) { setError({ code: 'INVALID_AMOUNT', message: 'Enter the amount that actually arrived' }); return; }
    setBusy(true); setError(null);
    try {
      await api(`/v1/admin/topups/${row.id}/approve`, {
        method: 'POST', headers: { 'Idempotency-Key': idemKey },
        body: { receivedMinor: minor.toString(), note: note.trim() || undefined },
      });
      onSaved(minor.toString());
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  return (
    <div className="modal-bg" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <h3>Approve payment from {row.seller}</h3>
        <p className="hint" style={{ marginTop: -4 }}>
          Slip says {money(row.amount_minor)} by {(METHOD[row.method] ?? row.method).toLowerCase()} on {day(row.paid_on)}
          {row.reference ? <> · ref <span className="mono">{row.reference}</span></> : null}.
          {row.seller_owes_minor ? <> They owe {money(row.seller_owes_minor)} right now.</> : null}
        </p>
        <p style={{ margin: '8px 0 12px' }}><button className="btn sm" onClick={onView}>Open the slip</button></p>
        {error ? <div style={{ margin: '10px 0' }}><ErrorNote error={error} /></div> : null}
        <label className="f"><span>Amount that arrived <span className="hint">change it if the bank shows a different figure</span></span>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoFocus />
        </label>
        <label className="f"><span>Note <span className="hint">optional — shown on their statement line</span></span>
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="row" style={{ gap: 8, marginTop: 14 }}>
          <button className="btn" style={{ flex: 1 }} onClick={onClose}>Cancel</button>
          <button className="btn primary" style={{ flex: 1 }} disabled={busy} onClick={submit}>{busy ? <Spinner /> : 'Approve and credit'}</button>
        </div>
      </div>
    </div>
  );
}
