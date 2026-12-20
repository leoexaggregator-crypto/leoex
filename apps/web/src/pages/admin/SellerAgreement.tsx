import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { useResource } from '../../components/DataPage';
import { useOptions } from '../../components/Form';
import { openPrintable } from '../../components/printable';
import { Page } from '../../components/Shell';
import { useToast } from '../../components/Toast';
import { Badge, ErrorNote, Spinner } from '../../components/ui';
import { human } from '../../components/human';

interface SellerDetail {
  business_name: string; owner_name: string; status: string;
  registration_no: string | null; nic: string | null;
  current_plan: { id: number; name: string } | null;
  branches: { id: number; name: string; address: string | null }[];
  bank_accounts: { id: string; bank: string; last4: string; verified: boolean }[];
}

const today = () => new Date().toISOString().slice(0, 10);

/**
 * The signing document for a partner.
 *
 * Pick a seller and the agreement is filled from their own record — details,
 * pickup locations, the rate card the pricing engine actually quotes them, our
 * charges and our terms — then printed or saved as a PDF from the browser's
 * print dialog, which is how every other document on this platform is produced.
 *
 * The readiness list is the point of the screen as much as the button: a
 * contract printed before the plan or the bank account exists is a contract
 * that has to be signed twice.
 */
export function SellerAgreement() {
  const toast = useToast();
  const [sellerId, setSellerId] = useState('');
  const [effective, setEffective] = useState(today());
  const [busy, setBusy] = useState(false);

  const sellers = useOptions<{ id: number; business_name: string; status: string }>(
    '/v1/admin/sellers?per_page=200',
    (s) => ({ value: String(s.id), label: `${s.business_name} · ${s.status.toLowerCase()}` }),
  );
  const { data, error, loading } = useResource<SellerDetail>(sellerId ? `/v1/admin/sellers/${sellerId}` : null, [sellerId]);

  const open = async () => {
    if (!sellerId) return;
    const tab = window.open('', '_blank');
    setBusy(true);
    try {
      const html = await api<string>(
        `/v1/admin/sellers/${sellerId}/agreement?effective_from=${encodeURIComponent(effective)}`,
        { raw: true },
      );
      // autoPrint off: the agreement is read on screen before anyone prints it.
      if (!openPrintable(tab, html, { autoPrint: false })) {
        toast.err('Allow pop-ups', 'The browser blocked the agreement tab.');
      }
    } catch (e) {
      tab?.close();
      toast.err('Could not build the agreement', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const bank = data?.bank_accounts[0];
  const checks: { ok: boolean; label: string; hint: string }[] = data ? [
    { ok: data.status === 'APPROVED', label: 'Seller approved', hint: `Status is ${data.status.toLowerCase()}` },
    { ok: Boolean(data.current_plan), label: 'Pricing plan assigned', hint: data.current_plan ? data.current_plan.name : 'Schedule B prints empty without one' },
    { ok: data.branches.length > 0, label: 'Pickup location registered', hint: `${data.branches.length} branch${data.branches.length === 1 ? '' : 'es'}` },
    { ok: Boolean(bank), label: 'Settlement account on file', hint: bank ? `${bank.bank} ••••${bank.last4}${bank.verified ? '' : ' (unverified)'}` : 'Settlement cannot be paid without one' },
    { ok: Boolean(data.registration_no || data.nic), label: 'Business registration or NIC recorded', hint: data.registration_no ?? data.nic ?? 'Neither is on the record' },
  ] : [];

  return (
    <Page
      title="Seller agreement"
      description="Our terms, their details and the rates they are actually quoted, on one document to sign.
        Pick the seller, check what is missing, then open it and save it as a PDF from the print dialog."
    >
      <div className="grid g2" style={{ alignItems: 'start' }}>
        <div className="card">
          <h3>Build the agreement</h3>
          <label className="field"><span>Seller</span>
            <select value={sellerId} onChange={(e) => setSellerId(e.target.value)}>
              <option value="">Select a seller…</option>
              {sellers.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="field"><span>Effective from</span>
            <input type="date" value={effective} onChange={(e) => setEffective(e.target.value)} />
          </label>
          <div className="row" style={{ gap: 8, marginTop: 4 }}>
            <button className="btn primary" disabled={!sellerId || busy} onClick={open}>
              {busy ? <Spinner /> : 'Open agreement'}
            </button>
            {sellerId ? <Link className="btn" to={`/admin/sellers/${sellerId}`}>Open seller</Link> : null}
          </div>
          <p className="hint" style={{ marginTop: 12 }}>
            The document opens in a new tab. Use its <b>Print / Save as PDF</b> button, then choose
            “Save as PDF” as the destination to keep or e-mail a copy.
          </p>
        </div>

        <div className="card">
          <h3>What will be on it {loading ? <Spinner /> : null}</h3>
          {error ? <ErrorNote error={error} /> : null}
          {!sellerId ? (
            <p className="hint">Select a seller to see what is ready and what is missing.</p>
          ) : data ? (
            <>
              <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                <strong>{data.business_name}</strong>
                <Badge tone={data.status === 'APPROVED' ? 'go' : data.status === 'PENDING' ? 'warn' : 'bad'}>
                  {human(data.status)}
                </Badge>
              </div>
              <ul className="checks">
                {checks.map((c) => (
                  <li key={c.label} className={c.ok ? 'ok' : 'miss'}>
                    <span className="mark">{c.ok ? '✓' : '!'}</span>
                    <span><b>{c.label}</b><span className="hint"> — {c.hint}</span></span>
                  </li>
                ))}
              </ul>
              <p className="hint" style={{ marginTop: 10 }}>
                Schedule A lists every pickup location, Schedule B the zone and weight rate grid this seller is
                quoted, Schedule C the COD and return charges, settlement cycle and payout account.
              </p>
            </>
          ) : null}
        </div>
      </div>
    </Page>
  );
}
