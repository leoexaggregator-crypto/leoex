import { useState } from 'react';
import { api, money } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';
import { PageGuide } from '../../components/FinanceHelp';
import { human } from '../../components/human';

interface Check { key: string; label: string; ok: boolean; severity: 'error' | 'warning'; count: number; repair: string | null; items: { ref: string; detail: string; repaired?: boolean }[] }
interface Report {
  balanced: boolean; warnings: number; checked_at: string; applied: boolean;
  ledger: { entries: number; debit_side_minor: string; credit_side_minor: string };
  balances: { code: string; type: string; owner_type: string | null; owner_id: string | null; debit_minor: string; credit_minor: string; balance_minor: string }[];
  checks: Check[];
}

const LABEL: Record<string, string> = {
  CARRIER_COD_RECEIVABLE: 'COD held by carrier', PLATFORM_CASH: 'Platform cash', SELLER_PAYABLE: 'Owed to seller',
  CARRIER_PAYABLE: 'Owed to carrier', PLATFORM_REVENUE: 'Platform revenue', SELLER_WALLET: 'Seller wallet',
  COD_VARIANCE: 'COD variance', CARRIER_EXPENSE: 'Carrier charges absorbed',
};

/**
 * One page that answers "does the money balance?" — the ledger's trial
 * balance, every account with its balance, and a list of cross-checks between
 * charge lines, ledger, settlements and COD rows. Anything that fails names
 * its repair, and Repair applies them all.
 */
export function BalanceCheck() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Report>('/v1/admin/finance/reconciliation');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Report | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const failing = data?.checks.filter((c) => !c.ok && c.severity === 'error') ?? [];
  const warnings = data?.checks.filter((c) => !c.ok && c.severity === 'warning') ?? [];
  const repairable = failing.filter((c) => c.repair);

  const repair = async () => {
    setBusy(true); setActionError(null);
    try { setResult(await api<Report>('/v1/admin/finance/reconciliation/repair', { method: 'POST', body: {} })); reload(); }
    catch (e) { setActionError(e); } finally { setBusy(false); }
  };

  return (
    <Page title="Reconciliation"
      description="Checks that parcels, COD, payouts and the ledger all agree."
      guide={<PageGuide id="reconciliation" />}
      actions={can('admin.manage') && repairable.length > 0 ? <button className="btn primary" disabled={busy} onClick={repair}>{busy ? 'Repairing…' : `Repair ${repairable.reduce((a, c) => a + c.count, 0)} item(s)`}</button> : null}>
      {error ? <ErrorNote error={error} /> : null}
      {actionError ? <ErrorNote error={actionError} /> : null}
      {result ? <div className="note" style={{ marginBottom: 12 }}><strong>Repair run.</strong>{result.checks.reduce((a, c) => a + c.items.filter((i) => i.repaired).length, 0)} item(s) fixed; the checks below have been re-run.</div> : null}
      {!data && !error ? <Spinner /> : null}
      {data ? (
        <>
          <div className="grid g4" style={{ marginBottom: 16 }}>
            <div className={`stat ${data.balanced ? 'h-pine' : 'alert'}`}><div className="k">Everything balances</div><div className="v">{data.balanced ? 'Yes' : 'No'}</div><div className="s">{failing.length === 0 ? (warnings.length ? `all checks pass · ${warnings.length} note${warnings.length === 1 ? '' : 's'} on history` : 'all checks pass') : `${failing.length} check${failing.length === 1 ? '' : 's'} failing`}</div></div>
            <div className="stat"><div className="k">Ledger entries</div><div className="v">{data.ledger.entries}</div><div className="s">{data.ledger.debit_side_minor === data.ledger.credit_side_minor ? 'debits = credits' : 'trial balance broken'}</div></div>
            <div className="stat"><div className="k">Assets + expenses</div><div className="v">{money(data.ledger.debit_side_minor)}</div></div>
            <div className="stat"><div className="k">Liabilities + income</div><div className="v">{money(data.ledger.credit_side_minor)}</div></div>
          </div>

          <h3 style={{ margin: '18px 0 8px' }}>Checks</h3>
          <div className="tablewrap"><table>
            <thead><tr><th>Check</th><th>Status</th><th>Findings</th><th>Repair</th></tr></thead>
            <tbody>{data.checks.map((c) => (
              <tr key={c.key}>
                <td>{c.label}</td>
                <td><Badge tone={c.ok ? 'go' : c.severity === 'warning' ? 'warn' : 'bad'}>{c.ok ? 'OK' : `${c.count} ${c.severity === 'warning' ? 'note' : 'issue'}${c.count === 1 ? '' : 's'}`}</Badge></td>
                <td>{c.items.length === 0 ? <span className="hint">—</span> : <ul style={{ margin: 0, paddingLeft: 18 }}>{c.items.slice(0, 20).map((i, n) => <li key={n}><span className="mono">{i.ref}</span> — {i.detail}{i.repaired ? <Badge tone="go">repaired</Badge> : null}</li>)}{c.items.length > 20 ? <li className="hint">… and {c.items.length - 20} more</li> : null}</ul>}</td>
                <td className="hint">{c.repair ?? (c.ok ? '' : c.severity === 'warning' ? 'Nothing to repair — historic parcels, listed so the numbers are explainable' : 'Manual — see detail')}</td>
              </tr>
            ))}</tbody>
          </table></div>

          <h3 style={{ margin: '18px 0 8px' }}>Ledger balances</h3>
          <div className="tablewrap"><table>
            <thead><tr><th>Account</th><th>Owner</th><th>Type</th><th className="num">Debits</th><th className="num">Credits</th><th className="num">Balance</th></tr></thead>
            <tbody>{data.balances.map((b) => (
              <tr key={`${b.code}-${b.owner_type}-${b.owner_id}`}>
                <td><strong>{LABEL[b.code] ?? b.code}</strong><div className="hint mono">{b.code}</div></td>
                <td>{b.owner_type ? `${b.owner_type.toLowerCase()} #${b.owner_id}` : <span className="hint">platform</span>}</td>
                <td><Badge>{human(b.type)}</Badge></td>
                <td className="num">{money(b.debit_minor)}</td>
                <td className="num">{money(b.credit_minor)}</td>
                <td className="num"><strong>{money(b.balance_minor)}</strong></td>
              </tr>
            ))}</tbody>
          </table></div>
          <p className="hint" style={{ marginTop: 10 }}>Checked {new Date(data.checked_at).toLocaleString()}. Balances are in each account's natural sign: what carriers hold and what we have spent on the left, what we owe and have earned on the right.</p>
        </>
      ) : null}
    </Page>
  );
}
