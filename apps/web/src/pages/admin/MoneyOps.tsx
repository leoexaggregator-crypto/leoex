import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money, when, day } from '../../api';
import { useAuth } from '../../auth';
import { Column, DataPage } from '../../components/DataPage';
import { FormModal, RowActions, useOptions } from '../../components/Form';
import { Badge, Confirm, ErrorNote } from '../../components/ui';
import { PageGuide } from '../../components/FinanceHelp';
import { human } from '../../components/human';

const toMinorSafe = (input: string): string => {
  const cleaned = (input ?? '').trim().replace(/[^\d.]/g, '');
  if (!cleaned) return '0';
  const [whole = '0', fraction = ''] = cleaned.split('.');
  return `${whole}${fraction.padEnd(2, '0').slice(0, 2)}`.replace(/^0+(?=\d)/, '') || '0';
};

// ═══ Settlements ════════════════════════════════════════════════════════

export function SellerSettlements() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [running, setRunning] = useState(false);
  const [approving, setApproving] = useState<Record<string, string> | null>(null);
  const [paying, setPaying] = useState<Record<string, string> | null>(null);
  const [result, setResult] = useState<{ included: number; excluded: { trackingNumber: string; reason: string }[]; net_minor: string } | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [voiding, setVoiding] = useState<Record<string, string> | null>(null);
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const sellers = useOptions<{ id: number; business_name: string }>('/v1/admin/sellers?per_page=200',
    (s) => ({ value: String(s.id), label: s.business_name }));

  const columns: Column<Record<string, string | number>>[] = [
    { key: 'seller', header: 'Seller', render: (r) => <><strong>{String(r.seller)}</strong><div className="hint">{human(String(r.cycle))}</div></> },
    { key: 'period', header: 'Period', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{day(String(r.period_from))} – {day(String(r.period_to))}</span> },
    { key: 'gross', header: 'Gross', numeric: true, render: (r) => money(String(r.gross_minor)) },
    { key: 'ded', header: 'Deductions', numeric: true, render: (r) => money(String(r.deductions_minor)) },
    { key: 'net', header: 'Net payable', numeric: true, render: (r) => <strong>{money(String(r.net_minor))}</strong> },
    { key: 'items', header: 'Parcels', numeric: true, render: (r) => r.items },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'PAID' ? 'go' : r.status === 'FAILED' ? 'bad' : 'warn'}>{human(String(r.status))}</Badge> },
    { key: 'ref', header: 'Reference', render: (r) => <span className="mono" style={{ fontSize: 11 }}>{r.payment_reference || '—'}</span> },
    {
      key: 'actions', header: '', width: 190,
      render: (r: Record<string, string | number>) => (
        <RowActions>
          {can('settlement.approve') && ['DRAFT', 'PENDING_APPROVAL'].includes(String(r.status)) ? (
            <button className="btn sm primary" onClick={() => setApproving(r as Record<string, string>)}>Approve</button>
          ) : null}
          {can('settlement.approve') && r.status === 'APPROVED' ? (
            <button className="btn sm primary" onClick={() => setPaying(r as Record<string, string>)}>Mark paid</button>
          ) : null}
          {can('settlement.approve') && ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PROCESSING'].includes(String(r.status)) ? (
            <button className="btn sm" onClick={() => setVoiding(r as Record<string, string>)}>Void</button>
          ) : null}
        </RowActions>
      ),
    },
  ];

  return (
    <>
      {actionError ? <div style={{ padding: '0 28px 12px' }}><ErrorNote error={actionError} /></div> : null}
      {result ? (
        <div style={{ padding: '16px 24px 0' }}>
          <div className="note">
            <strong>Settlement drafted — {money(result.net_minor)} across {result.included} parcel(s).</strong>
            {result.excluded.length > 0 ? (
              <details style={{ marginTop: 6 }}>
                <summary className="hint" style={{ cursor: 'pointer' }}>
                  {result.excluded.length} parcel(s) were left out — see why
                </summary>
                <ul style={{ margin: '6px 0 0 18px', fontSize: 12.5, color: 'var(--ink-3)' }}>
                  {result.excluded.slice(0, 20).map((x, i) => <li key={i}>{x.trackingNumber}: {x.reason}</li>)}
                </ul>
              </details>
            ) : null}
            <div style={{ marginTop: 8 }}>
              <button className="btn sm" onClick={() => setResult(null)}>Dismiss</button>
            </div>
          </div>
        </div>
      ) : null}

      <DataPage
        title="Payout history"
        description="Every payout statement made to a merchant, and whether it has been paid."
        guide={<PageGuide id="settlements" />}
        endpoint="/v1/admin/settlements"
        columns={columns} rowKey={(r) => String(r.id)} refreshKey={refresh}
        filters={[{ key: 'status', label: 'All statuses', options: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PROCESSING', 'PAID', 'ADJUSTED', 'FAILED'].map((v) => ({ value: v, label: human(v) })) }]}
        actions={can('settlement.run') ? <button className="btn primary" onClick={() => setRunning(true)}>Run settlement</button> : null}
        banner={(raw) => {
          const summary = (raw.summary as { status: string; count: number; net_minor: string }[]) ?? [];
          if (!summary.length) return null;
          return (
            <div className="grid g4" style={{ marginBottom: 14 }}>
              {summary.map((s) => (
                <div className="stat" key={s.status}>
                  <div className="k">{human(s.status)}</div>
                  <div className="v sm">{money(s.net_minor)}</div>
                  <div className="s">{s.count} statement{s.count === 1 ? '' : 's'}</div>
                </div>
              ))}
            </div>
          );
        }}
        emptyTitle="No settlements yet"
        emptyHint="Run one for a seller and period to generate a draft statement."
      />

      <FormModal
        open={running}
        title="Run a settlement"
        description="Builds a draft using the same calculation the final statement uses. Nothing is paid — a second person still has to approve it."
        fields={[
          { name: 'sellerId', label: 'Seller', type: 'select', required: true, options: sellers },
          { name: 'periodFrom', label: 'Period from', type: 'date', required: true, half: true },
          { name: 'periodTo', label: 'Period to', type: 'date', required: true, half: true },
        ]}
        endpoint="/v1/admin/settlements/run"
        transform={(v) => ({ sellerId: Number(v.sellerId), periodFrom: v.periodFrom, periodTo: v.periodTo })}
        submitLabel="Run"
        onClose={() => setRunning(false)}
        onSaved={(r) => { setResult(r as never); bump(); }}
      />

      <Confirm
        open={Boolean(approving)}
        title="Approve this settlement?"
        body={`${money(String(approving?.net_minor ?? '0'))} to ${approving?.seller ?? ''}. Once approved the statement is frozen — a correction has to be a separate compensating settlement.`}
        confirmWord="APPROVE"
        onCancel={() => setApproving(null)}
        onConfirm={async () => {
          const id = approving?.id;
          setApproving(null); setActionError(null);
          try { await api(`/v1/admin/settlements/${id}/approve`, { method: 'POST' }); bump(); }
          catch (e) { setActionError(e); }
        }}
      />

      <FormModal
        open={Boolean(voiding)}
        title="Void this statement?"
        description={`${money(String(voiding?.net_minor ?? '0'))} to ${voiding?.seller ?? ''} will not be paid. Its parcels and adjustments are released for the next run, and the period can be run again. Recorded in the audit log under your name.`}
        fields={[{ name: 'reason', label: 'Why', required: true, placeholder: 'Wrong period — re-running with the correct dates' }]}
        endpoint={`/v1/admin/settlements/${voiding?.id}/void`}
        submitLabel="Void statement"
        onClose={() => setVoiding(null)}
        onSaved={bump}
      />

      <FormModal
        open={Boolean(paying)}
        title="Mark as paid"
        description="Record the bank transfer reference. Without it a disputed payout cannot be traced back to a transaction."
        fields={[{ name: 'reference', label: 'Bank transfer reference', required: true, placeholder: 'FT26082700123' }]}
        endpoint={`/v1/admin/settlements/${paying?.id}/mark-paid`}
        submitLabel="Mark paid"
        onClose={() => setPaying(null)}
        onSaved={bump}
      />
    </>
  );
}

// ═══ Adjustments ════════════════════════════════════════════════════════

export function Adjustments() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [creating, setCreating] = useState(false);
  const [approving, setApproving] = useState<Record<string, string> | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const sellers = useOptions<{ id: number; business_name: string }>('/v1/admin/sellers?per_page=200',
    (s) => ({ value: String(s.id), label: s.business_name }));

  const columns: Column<Record<string, string | boolean>>[] = [
    { key: 'at', header: 'Created', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(String(r.created_at))}</span> },
    { key: 'seller', header: 'Seller', render: (r) => String(r.seller) },
    { key: 'dir', header: 'Direction', render: (r) => <Badge tone={r.direction === 'CREDIT' ? 'go' : 'bad'}>{human(String(r.direction))}</Badge> },
    { key: 'amount', header: 'Amount', numeric: true, render: (r) => money(String(r.amount_minor)) },
    { key: 'reason', header: 'Reason', render: (r) => <>{String(r.reason_code)}{r.note ? <div className="hint">{String(r.note)}</div> : null}</> },
    { key: 'approved', header: 'Approved', render: (r) => (r.approved ? <Badge tone="go">yes</Badge> : <Badge tone="warn">not approved</Badge>) },
    {
      key: 'actions', header: '', width: 110,
      render: (r) => (!r.approved && can('adjustment.approve') ? (
        <RowActions>
          <button className="btn sm primary" onClick={() => setApproving(r as Record<string, string>)}>Approve</button>
        </RowActions>
      ) : null),
    },
  ];

  return (
    <>
      {actionError ? <div style={{ padding: '0 28px 12px' }}><ErrorNote error={actionError} /></div> : null}
      <DataPage
        title="Credit / debit notes"
        description="Manual corrections on a merchant account. Nothing moves until a second person approves."
        guide={<PageGuide id="adjustments" />}
        endpoint="/v1/admin/adjustments"
        columns={columns} rowKey={(r) => String(r.id)} refreshKey={refresh}
        actions={can('adjustment.create') ? <button className="btn primary" onClick={() => setCreating(true)}>New adjustment</button> : null}
        emptyTitle="No adjustments" emptyHint="Manual corrections to a seller's balance appear here."
      />

      <FormModal
        open={creating}
        title="New adjustment"
        description="Created unapproved. You cannot approve your own adjustment — someone else must release the money."
        fields={[
          { name: 'sellerId', label: 'Seller', type: 'select', required: true, options: sellers },
          { name: 'direction', label: 'Direction', type: 'select', required: true, half: true, options: [
            { value: 'CREDIT', label: 'Credit — we owe them more' },
            { value: 'DEBIT', label: 'Debit — they owe us' },
          ] },
          { name: 'amountMinor', label: 'Amount (Rs.)', type: 'money', required: true, half: true },
          { name: 'reasonCode', label: 'Reason code', required: true, placeholder: 'GOODWILL', hint: 'Short and consistent — these get reported on' },
          { name: 'note', label: 'Note', type: 'textarea', placeholder: 'What happened and why this amount' },
        ]}
        endpoint="/v1/admin/adjustments"
        transform={(v) => ({
          sellerId: Number(v.sellerId), direction: v.direction,
          amountMinor: toMinorSafe(v.amountMinor),
          reasonCode: v.reasonCode, note: v.note || undefined,
        })}
        onClose={() => setCreating(false)} onSaved={bump}
      />

      <Confirm
        open={Boolean(approving)}
        title="Approve this adjustment?"
        body={`${money(String(approving?.amount_minor ?? '0'))} ${String(approving?.direction ?? '').toLowerCase()} for ${approving?.seller ?? ''}. Once approved it is included in the next settlement.`}
        confirmWord="APPROVE"
        onCancel={() => setApproving(null)}
        onConfirm={async () => {
          const id = approving?.id;
          setApproving(null); setActionError(null);
          try { await api(`/v1/admin/adjustments/${id}/approve`, { method: 'POST' }); bump(); }
          catch (e) { setActionError(e); }
        }}
      />
    </>
  );
}

// ═══ Returns ════════════════════════════════════════════════════════════

export function Returns() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [acting, setActing] = useState<{ row: Record<string, string>; action: string } | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const editable = can('return.manage');

  const columns: Column<Record<string, string | boolean>>[] = [
    { key: 'tn', header: 'Tracking number', render: (r) => <Link className="mono" to={`/admin/shipments/${r.tracking_number}`}>{String(r.tracking_number)}</Link> },
    { key: 'seller', header: 'Seller', render: (r) => String(r.seller) },
    { key: 'recipient', header: 'Recipient', render: (r) => String(r.recipient) },
    { key: 'origin', header: 'Origin', render: (r) => <span className="hint">{human(String(r.origin))}</span> },
    { key: 'reason', header: 'Reason', render: (r) => String(r.reason || '—') },
    { key: 'fee', header: 'Return fee', numeric: true, render: (r) => (r.fee_waived ? <Badge tone="go">waived</Badge> : money(String(r.fee_minor))) },
    { key: 'fault', header: 'Fault', render: (r) => (r.carrier_at_fault ? <Badge tone="info">carrier</Badge> : <Badge>seller</Badge>) },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'RECEIVED' ? 'go' : r.status === 'REJECTED' ? 'bad' : 'warn'}>{human(String(r.status))}</Badge> },
    ...(editable ? [{
      key: 'actions', header: '', width: 230,
      render: (r: Record<string, string | boolean>) => (
        <RowActions>
          {r.status === 'REQUESTED' ? (
            <button className="btn sm primary" onClick={() => setActing({ row: r as Record<string, string>, action: 'ACCEPT' })}>Accept</button>
          ) : null}
          {['ACCEPTED', 'RETURNING'].includes(String(r.status)) ? (
            <button className="btn sm primary" onClick={() => setActing({ row: r as Record<string, string>, action: 'RECEIVE' })}>Received</button>
          ) : null}
          {!r.fee_waived ? (
            <button className="btn sm" onClick={() => setActing({ row: r as Record<string, string>, action: 'WAIVE_FEE' })}>Waive fee</button>
          ) : null}
        </RowActions>
      ),
    }] : []),
  ];

  const labels: Record<string, { title: string; body: string; word?: string }> = {
    ACCEPT: { title: 'Accept this return?', body: 'The parcel starts its journey back to the seller and the return fee becomes chargeable.' },
    RECEIVE: { title: 'Confirm the seller received it?', body: 'This closes the return. Any return fee is finalised onto their next settlement.' },
    WAIVE_FEE: { title: 'Waive the return fee?', body: 'The seller is not charged. Use this where the carrier is at fault — we then claim from the carrier instead.', word: 'WAIVE' },
  };

  return (
    <>
      {actionError ? <div style={{ padding: '0 28px 12px' }}><ErrorNote error={actionError} /></div> : null}
      <DataPage
        title="Returns"
        description="Parcels coming back. Where the carrier is at fault the return fee is waived and a claim is raised against them instead of charging the seller."
        endpoint="/v1/admin/returns"
        columns={columns} rowKey={(r) => String(r.id)} refreshKey={refresh}
        filters={[{ key: 'status', label: 'All statuses', options: ['REQUESTED', 'ACCEPTED', 'RETURNING', 'RECEIVED', 'REJECTED'].map((v) => ({ value: v, label: human(v) })) }]}
        banner={(raw) => {
          const summary = (raw.summary as { status: string; count: number }[]) ?? [];
          if (!summary.length) return null;
          return (
            <div className="grid g4" style={{ marginBottom: 14 }}>
              {summary.map((s) => (
                <div className="stat" key={s.status}>
                  <div className="k">{human(s.status)}</div><div className="v">{s.count}</div>
                </div>
              ))}
            </div>
          );
        }}
        emptyTitle="No returns" emptyHint="Nothing has come back."
      />

      <Confirm
        open={Boolean(acting)}
        danger={acting?.action === 'WAIVE_FEE'}
        title={labels[acting?.action ?? 'ACCEPT']!.title}
        body={labels[acting?.action ?? 'ACCEPT']!.body}
        confirmWord={labels[acting?.action ?? 'ACCEPT']!.word}
        requireReason={acting?.action === 'WAIVE_FEE'}
        onCancel={() => setActing(null)}
        onConfirm={async (reason) => {
          const { row, action } = acting!;
          setActing(null); setActionError(null);
          try {
            await api(`/v1/admin/returns/${row.id}/decision`, {
              method: 'POST',
              body: { action, note: reason || undefined, carrierAtFault: action === 'WAIVE_FEE' ? true : undefined },
            });
            bump();
          } catch (e) { setActionError(e); }
        }}
      />
    </>
  );
}
