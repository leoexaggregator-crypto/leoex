import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money, when, day, newIdempotencyKey } from '../../api';
import { useAuth } from '../../auth';
import { Column, DataPage, Tabs } from '../../components/DataPage';
import { FormModal, RowActions, useOptions } from '../../components/Form';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';
import { PageGuide } from '../../components/FinanceHelp';
import { human } from '../../components/human';

const COD_TONE: Record<string, string> = {
  PENDING: '', COLLECTED: 'info', IN_REMITTANCE: 'info', REMITTED: 'go', SETTLED: 'go',
  DISPUTED: 'bad', FAILED: 'bad', RETURNED: 'warn', WRITTEN_OFF: 'bad',
};

interface ImportResult {
  id: string; status: string; received_minor: string; expected_minor: string; variance_minor: string;
  matched: number; disputed: number;
  unmatched_lines: { reference: string; amount_minor: string }[];
  still_outstanding: { tracking_number: string; expected_minor: string }[];
}

/**
 * Parses a pasted remittance. Accepts "REF,AMOUNT" or "REF<tab>AMOUNT" per
 * line, with or without a header row, amounts in rupees. Carriers send
 * these as spreadsheets; a paste box beats a file upload for a 40-line file.
 */
function parseLines(text: string): { reference: string; amountMinor: string }[] {
  const out: { reference: string; amountMinor: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [ref = '', amt = ''] = line.split(/[,\t;]+/).map((x) => x.trim().replace(/^"|"$/g, ''));
    const cleaned = amt.replace(/[^\d.-]/g, '');
    if (!ref || !cleaned || !/\d/.test(cleaned)) continue;
    if (/^(ref|reference|tracking|awb)/i.test(ref)) continue;
    const negative = cleaned.startsWith('-');
    const [whole = '0', fraction = ''] = cleaned.replace('-', '').split('.');
    const minor = `${whole}${fraction.padEnd(2, '0').slice(0, 2)}`.replace(/^0+(?=\d)/, '') || '0';
    out.push({ reference: ref, amountMinor: negative ? `-${minor}` : minor });
  }
  return out;
}

export function Cod() {
  const { can } = useAuth();
  const [tab, setTab] = useState('transactions');
  const [refresh, setRefresh] = useState(0);
  const [importing, setImporting] = useState(false);
  const [byParcel, setByParcel] = useState<{ courierId?: string; tracking?: string } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [deciding, setDeciding] = useState<{ row: Record<string, string>; action: string } | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const couriers = useOptions<{ id: number; name: string }>('/v1/admin/couriers', (c) => ({ value: String(c.id), label: c.name }));
  const reconciler = can('cod.reconcile');

  const txColumns: Column<Record<string, string>>[] = [
    { key: 'tn', header: 'Tracking number', render: (r) => <Link className="mono" to={`/admin/shipments/${r.tracking_number}`}>{r.tracking_number}</Link> },
    { key: 'seller', header: 'Seller', render: (r) => r.seller },
    { key: 'courier', header: 'Carrier', render: (r) => r.courier },
    { key: 'expected', header: 'Expected', numeric: true, render: (r) => money(r.expected_minor) },
    { key: 'collected', header: 'Collected', numeric: true, render: (r) => (r.collected_minor === '0' ? '—' : money(r.collected_minor)) },
    { key: 'variance', header: 'Variance', numeric: true, render: (r) => (r.variance_minor === '0' ? '—' : <span style={{ color: 'var(--rust)', fontWeight: 600 }}>{money(r.variance_minor)}</span>) },
    { key: 'status', header: 'Status', render: (r) => <><Badge tone={COD_TONE[r.status] ?? ''}>{human(r.status)}</Badge>{r.dispute_note ? <div className="hint" style={{ maxWidth: 220 }}>{r.dispute_note}</div> : null}</> },
    { key: 'at', header: 'Collected', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(r.collected_at)}</span> },
    ...(reconciler ? [{
      key: 'actions', header: '', width: 200,
      render: (r: Record<string, string>) => (
        <RowActions>
          {r.status === 'DISPUTED' ? <>
            <button className="btn sm primary" onClick={() => setDeciding({ row: r, action: 'ACCEPT_VARIANCE' })}>Accept</button>
            <button className="btn sm danger" onClick={() => setDeciding({ row: r, action: 'WRITE_OFF' })}>Write off</button>
          </> : null}
          {r.status === 'COLLECTED' || r.status === 'IN_REMITTANCE' ? <button className="btn sm primary" onClick={() => setByParcel({ courierId: r.courier_id, tracking: r.tracking_number })}>Record payment</button> : null}
          {r.status === 'COLLECTED' ? <button className="btn sm" onClick={() => setDeciding({ row: r, action: 'MARK_REMITTED' })}>Mark remitted</button> : null}
          {r.status === 'WRITTEN_OFF' ? <button className="btn sm" onClick={() => setDeciding({ row: r, action: 'REOPEN' })}>Reopen</button> : null}
        </RowActions>
      ),
    }] : []),
  ];

  const remColumns: Column<Record<string, string | number>>[] = [
    { key: 'received_at', header: 'Received', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{day(String(r.received_at))}</span> },
    { key: 'courier', header: 'Carrier', render: (r) => <strong>{String(r.courier)}</strong> },
    { key: 'reference', header: 'Reference', render: (r) => <span className="mono">{String(r.reference)}</span> },
    { key: 'received', header: 'Amount', numeric: true, render: (r) => money(String(r.received_minor)) },
    { key: 'variance', header: 'Variance', numeric: true, render: (r) => (r.variance_minor === '0' ? '—' : <span style={{ color: 'var(--rust)' }}>{money(String(r.variance_minor))}</span>) },
    { key: 'matched', header: 'Matched', numeric: true, render: (r) => r.matched },
    { key: 'unmatched', header: 'Unmatched', numeric: true, render: (r) => (Number(r.unmatched) > 0 ? <Badge tone="warn">{r.unmatched}</Badge> : 0) },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'RECONCILED' ? 'go' : 'bad'}>{human(String(r.status))}</Badge> },
  ];

  const decisions: Record<string, { title: string; body: string; danger?: boolean; word?: string }> = {
    ACCEPT_VARIANCE: { title: 'Accept the variance?', body: 'The carrier\'s amount is taken as final. The shortfall is absorbed by the platform, not the seller, and the parcel becomes eligible for settlement.' },
    WRITE_OFF: { title: 'Write this off?', body: 'The seller will never be paid for this parcel. Use only when the carrier has formally refused and the claim is closed.', danger: true, word: 'WRITE OFF' },
    MARK_REMITTED: { title: 'Mark as remitted without an import?', body: 'Records that the carrier paid this in full outside a remittance file. Prefer importing the file — this leaves no line-level trail.' },
    REOPEN: { title: 'Reopen this record?', body: 'Returns it to collected so it can be matched against a future remittance.' },
  };

  const header = (
    <>
      <Tabs active={tab} onChange={setTab} tabs={[{ key: 'transactions', label: 'Parcels' }, { key: 'remittances', label: 'Remittances' }]} />
      {result ? (
        <div className={`note ${result.status === 'RECONCILED' ? '' : 'warn'}`} style={{ marginBottom: 14 }}>
          <strong>
            Imported {money(result.received_minor)} — {result.matched} matched
            {result.disputed ? `, ${result.disputed} disputed` : ''}
            {result.unmatched_lines.length ? `, ${result.unmatched_lines.length} line(s) we could not match` : ''}.
          </strong>
          {result.variance_minor !== '0' ? <div className="hint">Net variance {money(result.variance_minor)} posted to the carrier variance account.</div> : null}
          {result.unmatched_lines.length ? (
            <details style={{ marginTop: 6 }}>
              <summary className="hint" style={{ cursor: 'pointer' }}>Unmatched lines — the carrier paid for parcels we do not have collected</summary>
              <ul style={{ margin: '6px 0 0 18px', fontSize: 12.5 }}>{result.unmatched_lines.map((l, i) => <li key={i} className="mono">{l.reference} · {money(l.amount_minor)}</li>)}</ul>
            </details>
          ) : null}
          {result.still_outstanding.length ? (
            <details style={{ marginTop: 6 }}>
              <summary className="hint" style={{ cursor: 'pointer' }}>{result.still_outstanding.length} collected parcel(s) still not paid by this carrier</summary>
              <ul style={{ margin: '6px 0 0 18px', fontSize: 12.5 }}>{result.still_outstanding.slice(0, 30).map((l, i) => <li key={i} className="mono">{l.tracking_number} · {money(l.expected_minor)}</li>)}</ul>
            </details>
          ) : null}
          <div style={{ marginTop: 8 }}><button className="btn sm" onClick={() => setResult(null)}>Dismiss</button></div>
        </div>
      ) : null}
      {actionError ? <div className="note bad" style={{ marginBottom: 14 }}><strong>{String((actionError as { message?: string }).message ?? actionError)}</strong></div> : null}
    </>
  );

  return (
    <>
      {tab === 'transactions' ? (
        <DataPage
          title="Cash on delivery"
          description="Every COD parcel and where its cash is now."
          guide={<PageGuide id="cod" />}
          endpoint="/v1/admin/cod" columns={txColumns} rowKey={(r) => r.tracking_number} refreshKey={refresh}
          exportName="cod" exportDateLabel="booking date"
          filters={[{ key: 'status', label: 'All statuses', options: Object.keys(COD_TONE).map((v) => ({ value: v, label: human(v) })) }]}
          actions={reconciler ? <><button className="btn primary" onClick={() => setByParcel({})}>Record payment by parcel</button><button className="btn" onClick={() => setImporting(true)}>Paste remittance</button></> : null}
          banner={(raw) => {
            const summary = (raw.summary as { status: string; count: number; expected_minor: string }[]) ?? [];
            const ageing = (raw.ageing as { band: string; amount_minor: string }[]) ?? [];
            return (
              <>
                {header}
                {summary.length ? (
                  <div className="grid g4" style={{ marginBottom: 14 }}>
                    {summary.map((s) => (
                      <div className="stat" key={s.status}>
                        <div className="k">{human(s.status)}</div>
                        <div className="v sm">{money(s.expected_minor)}</div>
                        <div className="s">{s.count} parcel{s.count === 1 ? '' : 's'}</div>
                      </div>
                    ))}
                  </div>
                ) : null}
                {ageing.some((a) => a.amount_minor !== '0') ? (
                  <div className="card" style={{ marginBottom: 14 }}>
                    <h3>Unremitted COD by age</h3>
                    <div className="grid g4">
                      {ageing.map((a) => <div className="stat" key={a.band}><div className="k">{a.band}</div><div className="v sm">{money(a.amount_minor)}</div></div>)}
                    </div>
                    <p className="hint" style={{ marginTop: 10 }}>Money in the older bands is money a carrier is sitting on. That is the exposure that matters, and it is the reason settlement waits on remittance rather than delivery.</p>
                  </div>
                ) : null}
              </>
            );
          }}
          emptyTitle="No COD parcels" emptyHint="Cash-on-delivery shipments appear here as they are created."
        />
      ) : (
        <DataPage
          title="Cash on delivery"
          description="COD remittances received from couriers. Each one is matched parcel by parcel; a disputed remittance has a short payment or an unknown parcel."
          guide={<PageGuide id="cod" />}
          endpoint="/v1/admin/cod/remittances" columns={remColumns} rowKey={(r) => String(r.id)} refreshKey={refresh}
          exportName="remittances" exportDateLabel="date the carrier's money arrived"
          actions={reconciler ? <><button className="btn primary" onClick={() => setByParcel({})}>Record payment by parcel</button><button className="btn" onClick={() => setImporting(true)}>Paste remittance</button></> : null}
          banner={() => header}
          emptyTitle="No remittances imported" emptyHint="Import the first carrier payment file to start reconciling."
        />
      )}

      <FormModal
        open={importing}
        title="Import a carrier remittance"
        description="Paste the carrier's payment lines — one per line as reference and amount in rupees, e.g. LEO-2026-000123, 4500.00. We match on our tracking number or the carrier AWB, flag every short payment above the tolerance as a dispute, and never release a rupee that was not received."
        fields={[
          { name: 'courierId', label: 'Carrier', type: 'select', required: true, options: couriers, half: true },
          { name: 'receivedAt', label: 'Received on', type: 'date', required: true, half: true },
          { name: 'reference', label: 'Remittance reference', required: true, placeholder: 'Bank reference or carrier statement number', hint: 'Importing the same reference twice is refused.' },
          { name: 'lines', label: 'Lines', type: 'textarea', required: true, placeholder: 'LEO-2026-000123, 4500.00\nAWB998877, 1200.00' },
        ]}
        endpoint="/v1/admin/cod/remittances"
        transform={(v) => ({ courierId: Number(v.courierId), receivedAt: v.receivedAt, reference: v.reference, lines: parseLines(v.lines) })}
        submitLabel="Import and reconcile"
        onClose={() => setImporting(false)}
        onSaved={(r) => { setResult(r as ImportResult); bump(); }}
      />

      {byParcel ? (
        <ParcelPaymentModal
          couriers={couriers}
          initialCourierId={byParcel.courierId}
          focusTracking={byParcel.tracking}
          onClose={() => setByParcel(null)}
          onSaved={(r) => { setByParcel(null); setResult(r); bump(); }}
        />
      ) : null}

      <Confirm
        open={Boolean(deciding)}
        danger={decisions[deciding?.action ?? 'REOPEN']!.danger}
        confirmWord={decisions[deciding?.action ?? 'REOPEN']!.word}
        title={decisions[deciding?.action ?? 'REOPEN']!.title}
        body={<>{deciding?.row.tracking_number} · {money(deciding?.row.expected_minor ?? '0')} expected. {decisions[deciding?.action ?? 'REOPEN']!.body}</>}
        requireReason
        onCancel={() => setDeciding(null)}
        onConfirm={async (reason) => {
          const { row, action } = deciding!;
          setDeciding(null); setActionError(null);
          try { await api(`/v1/admin/cod/transactions/${row.id}/decision`, { method: 'POST', body: { action, note: reason } }); bump(); }
          catch (e) { setActionError(e); }
        }}
      />
    </>
  );
}

interface OpenParcel {
  id: string; tracking_number: string | null; awb: string | null; seller: string; status: string;
  collected_minor: string; freight_minor: string; expected_minor: string;
  collected_at: string | null; delivered_at: string | null;
}
interface OpenRes {
  courier: { id: number; name: string; remits_net_of_freight: boolean };
  items: OpenParcel[]; total_expected_minor: string;
}

const toMinor = (v: string): string | null => {
  const c = v.replace(/[^\d.]/g, '');
  if (!c || !/\d/.test(c)) return null;
  const [w = '0', f = ''] = c.split('.');
  return `${w}${f.padEnd(2, '0').slice(0, 2)}`.replace(/^0+(?=\d)/, '') || '0';
};

/**
 * What a delivery company paid us, entered parcel by parcel.
 *
 * Lists every parcel the carrier still owes COD on, with what their payment
 * *should* say. Tick the ones they paid, correct any amount that differs, and
 * it is posted through the same reconcile-and-post import as a pasted file —
 * a short payment becomes a dispute, never a silent loss.
 */
function ParcelPaymentModal({ couriers, initialCourierId, focusTracking, onClose, onSaved }: {
  couriers: { value: string; label: string }[];
  initialCourierId?: string; focusTracking?: string;
  onClose: () => void; onSaved: (r: ImportResult) => void;
}) {
  const [courierId, setCourierId] = useState(initialCourierId ?? '');
  const [data, setData] = useState<OpenRes | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState(focusTracking ?? '');
  const [reference, setReference] = useState('');
  const [receivedAt, setReceivedAt] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [idemKey] = useState(newIdempotencyKey);

  useEffect(() => {
    if (!courierId) { setData(null); return; }
    setLoading(true); setError(null);
    api<OpenRes>(`/v1/admin/cod/open?courier_id=${encodeURIComponent(courierId)}`)
      .then((d) => {
        setData(d);
        setAmounts(Object.fromEntries(d.items.map((i) => [i.id, (Number(i.expected_minor) / 100).toFixed(2)])));
        // Opened from one parcel's row: that parcel starts ticked.
        setPicked(focusTracking ? Object.fromEntries(d.items.filter((i) => i.tracking_number === focusTracking).map((i) => [i.id, true])) : {});
      })
      .catch(setError).finally(() => setLoading(false));
  }, [courierId, focusTracking]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (data?.items ?? []).filter((i) => !q || i.tracking_number?.toLowerCase().includes(q) || i.awb?.toLowerCase().includes(q) || i.seller.toLowerCase().includes(q));
  }, [data, filter]);
  const chosen = (data?.items ?? []).filter((i) => picked[i.id]);
  const total = chosen.reduce((a, i) => a + BigInt(toMinor(amounts[i.id] ?? '') ?? '0'), 0n);
  const expected = chosen.reduce((a, i) => a + BigInt(i.expected_minor), 0n);
  const allShown = shown.length > 0 && shown.every((i) => picked[i.id]);

  const submit = async () => {
    if (!data || chosen.length === 0) return;
    const lines = chosen.map((i) => ({ reference: i.tracking_number ?? i.awb ?? '', amountMinor: toMinor(amounts[i.id] ?? '') ?? '' }));
    if (lines.some((l) => !l.reference || l.amountMinor === '')) { setError({ code: 'AMOUNT', message: 'Every ticked parcel needs an amount' }); return; }
    if (reference.trim().length < 2) { setError({ code: 'REFERENCE', message: 'Enter the bank or carrier payment reference' }); return; }
    setBusy(true); setError(null);
    try {
      const r = await api<ImportResult>('/v1/admin/cod/remittances', {
        method: 'POST', headers: { 'Idempotency-Key': idemKey },
        body: { courierId: data.courier.id, reference: reference.trim(), receivedAt, lines },
      });
      onSaved(r);
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  return (
    <div className="modal-bg" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 920, width: '100%' }}>
        <h3>Record what a delivery company paid — by parcel</h3>
        <p className="hint" style={{ marginTop: -4 }}>
          Tick each parcel the carrier paid for and check the amount against their statement.
          {data?.courier.remits_net_of_freight ? ' This carrier keeps its delivery fee, so the expected amount is COD minus freight.' : ''}
          {' '}A lower amount is kept as a dispute with the carrier — the seller is not short-paid.
        </p>
        {error ? <div style={{ margin: '10px 0' }}><ErrorNote error={error} /></div> : null}
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="f" style={{ flex: '1 1 180px', marginBottom: 0 }}><span>Delivery company</span>
            <select value={courierId} onChange={(e) => setCourierId(e.target.value)}>
              <option value="">Choose…</option>
              {couriers.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </label>
          <label className="f" style={{ flex: '1 1 180px', marginBottom: 0 }}><span>Payment reference</span>
            <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Bank ref or carrier statement no." />
          </label>
          <label className="f" style={{ flex: '0 1 160px', marginBottom: 0 }}><span>Received on</span>
            <input type="date" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} />
          </label>
        </div>

        {loading ? <div style={{ padding: 20 }}><Spinner /></div> : data ? (
          <>
            <div className="row" style={{ margin: '12px 0 8px', gap: 10, alignItems: 'center' }}>
              <input style={{ flex: 1 }} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a tracking number, AWB or seller" />
              <span className="hint">{data.items.length} unpaid · {money(data.total_expected_minor)} expected</span>
            </div>
            <div className="tablewrap keep-table" style={{ maxHeight: 360, overflow: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 32 }}><input type="checkbox" aria-label="Tick all shown" checked={allShown} onChange={(e) => setPicked((p) => ({ ...p, ...Object.fromEntries(shown.map((i) => [i.id, e.target.checked])) }))} /></th>
                    <th>Parcel</th><th>Seller</th>
                    <th style={{ textAlign: 'right' }}>COD</th>
                    {data.courier.remits_net_of_freight ? <th style={{ textAlign: 'right' }}>Their fee</th> : null}
                    <th style={{ textAlign: 'right' }}>Expected</th>
                    <th style={{ textAlign: 'right', width: 130 }}>Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 ? (
                    <tr><td colSpan={7} className="empty">{data.items.length ? 'Nothing matches.' : `${data.courier.name} owes nothing on collected parcels.`}</td></tr>
                  ) : shown.map((i) => {
                    const typed = toMinor(amounts[i.id] ?? '');
                    const off = picked[i.id] && typed != null && typed !== i.expected_minor;
                    return (
                      <tr key={i.id}>
                        <td><input type="checkbox" checked={Boolean(picked[i.id])} onChange={(e) => setPicked((p) => ({ ...p, [i.id]: e.target.checked }))} /></td>
                        <td><span className="mono">{i.tracking_number}</span>{i.awb ? <div className="hint mono">{i.awb}</div> : null}<div className="hint">{i.delivered_at ? `delivered ${day(i.delivered_at)}` : i.collected_at ? `collected ${day(i.collected_at)}` : ''}</div></td>
                        <td>{i.seller}</td>
                        <td className="num">{money(i.collected_minor)}</td>
                        {data.courier.remits_net_of_freight ? <td className="num">{money(i.freight_minor)}</td> : null}
                        <td className="num">{money(i.expected_minor)}</td>
                        <td className="num">
                          <input style={{ width: 110, textAlign: 'right', borderColor: off ? 'var(--rust)' : undefined }} inputMode="decimal"
                            value={amounts[i.id] ?? ''} onChange={(e) => { const v = e.target.value; setAmounts((a) => ({ ...a, [i.id]: v })); setPicked((p) => ({ ...p, [i.id]: true })); }} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        ) : <p className="hint" style={{ marginTop: 14 }}>Choose the delivery company to see what it still owes.</p>}

        <div className="row" style={{ gap: 8, marginTop: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1 }}>
            <strong>{chosen.length} parcel{chosen.length === 1 ? '' : 's'} · {money(total.toString())}</strong>
            {chosen.length && total !== expected ? <span className="hint" style={{ color: 'var(--rust)' }}> · {money((total - expected).toString())} against expected</span> : null}
          </span>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || chosen.length === 0} onClick={submit}>{busy ? <Spinner /> : 'Record payment'}</button>
        </div>
      </div>
    </div>
  );
}
