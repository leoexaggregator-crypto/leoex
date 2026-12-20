import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, money, when, day } from '../../api';
import { useAuth } from '../../auth';
import { Tabs, useResource } from '../../components/DataPage';
import { FormModal, useOptions, toMinor } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner, Stat } from '../../components/ui';
import { openPrintable } from '../../components/printable';
import { useToast } from '../../components/Toast';
import { SellerEarningsTab } from './SellerEarnings';
import { SellerOrdersTab } from './FinanceOverview';
import { human } from '../../components/human';

interface Seller {
  id: number; business_name: string; owner_name: string; phone: string; email: string | null;
  status: string; status_reason: string | null; registration_no: string | null; nic: string | null;
  cod_mode: string; settlement_cycle: string; settlement_hold_days: number;
  risk_limit_minor: string; credit_limit_minor: string; selection_strategy: string;
  is_test: boolean;
  current_plan: { id: number; name: string } | null;
  plan_history: { plan: string; from: string }[];
  created_at: string; approved_at: string | null;
  stats: {
    orders: number; shipments: number; delivered: number; failed: number;
    success_rate: number | null; settlements: number;
    cod_volume_minor: string | null; platform_revenue_minor: string | null;
  };
  branches: { id: number; name: string; code: string | null; phone: string | null; is_active: boolean; address: string | null; line1: string | null; city_id: number | null; postal_code: string | null; orders: number; staff: number }[];
  bank_accounts: { id: string; bank: string; last4: string; holder: string; is_primary: boolean; verified: boolean }[];
  documents: { id: string; type: string; status: string; reject_reason: string | null }[];
}

const CYCLES = ['DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'ON_DEMAND', 'THRESHOLD']
  .map((v) => ({ value: v, label: human(v) }));

interface SellerAccount {
  balance_minor: string; outstanding_minor: string;
  credit_limit_minor: string; available_minor: string | null;
  has_limit: boolean; blocked: boolean;
  breakdown: {
    delivery_charges_minor: string; seller_margin_minor: string;
    service_fees_minor: string; cod_collected_minor: string; adjustments_minor: string;
  };
}

export function SellerDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const [search] = useSearchParams();
  const [tab, setTab] = useState(search.get('tab') ?? 'overview');
  const [modal, setModal] = useState<'edit' | 'commercial' | 'branch' | null>(null);
  const [testing, setTesting] = useState(false);
  const [editingBranch, setEditingBranch] = useState<Seller['branches'][number] | null>(null);
  const [rejecting, setRejecting] = useState<Seller['documents'][number] | null>(null);
  const [verifying, setVerifying] = useState<Seller['bank_accounts'][number] | null>(null);
  const [statusChange, setStatusChange] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [resetting, setResetting] = useState<{ id: string; name: string; email: string | null; phone: string | null } | null>(null);
  const logins = useResource<{ id: string; name: string; email: string | null; phone: string | null; status: string; role: string; branch: string | null; last_login_at: string | null }[]>(`/v1/admin/sellers/${id}/users`);
  const [actionError, setActionError] = useState<unknown>(null);
  const { data, error, reload } = useResource<Seller>(`/v1/admin/sellers/${id}`);

  const plans = useOptions<{ id: number; name: string }>('/v1/admin/pricing/plans', (p) => ({ value: String(p.id), label: p.name }));
  const cities = useOptions<{ id: number; name: string; district: string | null }>('/v1/public/cities',
    (c) => ({ value: String(c.id), label: c.district && c.district !== c.name ? `${c.name} — ${c.district}` : c.name }));

  if (error) return <Page title="Seller"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Seller"><Spinner /></Page>;

  const editable = can('seller.update');

  return (
    <Page title={data.business_name} actions={
      <div className="row">
        {editable ? <button className="btn" onClick={() => setModal('edit')}>Edit details</button> : null}
        {can('seller.impersonate') ? (
          <button className="btn" onClick={() => {
            // One login → straight to the reset form; several → show the list to pick from.
            if (logins.data?.length === 1) setResetting(logins.data[0]!);
            else setTab('logins');
          }}>Reset password</button>
        ) : null}
        {editable && can('finance.view') ? (
          <button className="btn" onClick={() => setTesting(true)}>{data.is_test ? 'Make real account' : 'Mark as test account'}</button>
        ) : null}
        {can('seller.approve') ? (
          data.status === 'APPROVED'
            ? <button className="btn danger" onClick={() => setStatusChange('SUSPENDED')}>Suspend</button>
            : <button className="btn primary" onClick={() => setApproving(true)}>Approve</button>
        ) : null}
      </div>
    }>
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}

      <div className="row" style={{ gap: 8, marginBottom: 16 }}>
        <Badge tone={data.status === 'APPROVED' ? 'go' : data.status === 'PENDING' ? 'warn' : 'bad'}>{human(data.status)}</Badge>
        {data.current_plan ? <Badge tone="info">{data.current_plan.name}</Badge> : <Badge tone="bad">no pricing plan</Badge>}
        <Badge>{human(data.cod_mode)}</Badge>
        <Badge>{human(data.settlement_cycle)} settlement</Badge>
        {data.is_test ? <Badge tone="warn">TEST ACCOUNT</Badge> : null}
      </div>

      {data.is_test ? (
        <div className="note warn" style={{ marginBottom: 16 }}>
          <strong>This is a test account.</strong>
          <div className="hint" style={{ marginTop: 3 }}>
            Its parcels and money are left out of the dashboard, finance, merchant money, payout runs,
            analytics and the delivery companies' bills. The numbers on this page are still its own, so testing works as normal.
          </div>
        </div>
      ) : null}

      {data.status_reason ? (
        <div className="note warn" style={{ marginBottom: 16 }}>
          <strong>Status reason</strong>
          <div className="hint" style={{ marginTop: 3 }}>{data.status_reason}</div>
        </div>
      ) : null}

      {!data.current_plan ? (
        <div className="note bad" style={{ marginBottom: 16 }}>
          <strong>No pricing plan assigned.</strong>
          <div className="hint" style={{ marginTop: 3 }}>
            This seller can sign in but every quote will fail. Assign a plan under Commercial terms.
          </div>
        </div>
      ) : null}

      <Tabs active={tab} onChange={setTab} tabs={[
        { key: 'overview', label: 'Overview' },
        { key: 'commercial', label: 'Commercial terms' },
        { key: 'branches', label: 'Branches', badge: data.branches.length },
        { key: 'bank', label: 'Bank & documents' },
        { key: 'logins', label: 'Logins & password', badge: logins.data?.length },
        { key: 'statement', label: 'Statement' },
        ...(can('finance.view') ? [{ key: 'orders', label: 'Orders statement' }, { key: 'earnings', label: 'Earnings' }] : []),
      ]} />

      {tab === 'statement' ? <SellerStatement sellerId={data.id} /> : null}
      {tab === 'orders' && can('finance.view') ? <SellerOrdersTab sellerId={data.id} /> : null}
      {tab === 'earnings' && can('finance.view') ? <SellerEarningsTab sellerId={data.id} /> : null}

      {tab === 'overview' ? (
        <>
          <div className="grid g4">
            <Stat label="Shipments" value={data.stats.shipments} />
            <Stat label="Delivered" value={data.stats.delivered} tone="good" />
            <Stat label="Failed / returned" value={data.stats.failed}
              tone={data.stats.failed > 0 ? 'alert' : undefined} />
            <Stat label="Success rate" value={data.stats.success_rate != null ? `${data.stats.success_rate}%` : '—'}
              sub={data.stats.success_rate == null ? 'nothing completed yet' : undefined} />
          </div>
          <div className="grid g3" style={{ marginTop: 12 }}>
            {data.stats.cod_volume_minor != null ? <Stat label="COD volume" value={money(data.stats.cod_volume_minor)} /> : null}
            {data.stats.platform_revenue_minor != null ? <Stat label="Platform revenue from them" value={money(data.stats.platform_revenue_minor)} tone="good" /> : null}
            <Stat label="Settlements" value={data.stats.settlements} />
          </div>
          <div className="card" style={{ marginTop: 16 }}>
            <h3>Contact</h3>
            <dl className="kv">
              <dt>Owner</dt><dd>{data.owner_name}</dd>
              <dt>Phone</dt><dd className="mono">{data.phone}</dd>
              <dt>Email</dt><dd>{data.email ?? '—'}</dd>
              <dt>Registration</dt><dd className="mono">{data.registration_no || data.nic || '—'}</dd>
              <dt>Joined</dt><dd>{when(data.created_at)}</dd>
              <dt>Approved</dt><dd>{when(data.approved_at)}</dd>
            </dl>
          </div>
        </>
      ) : null}

      {tab === 'commercial' ? (
        <div className="grid g2">
          <div className="card">
            <div className="spread" style={{ marginBottom: 10 }}>
              <h3 style={{ margin: 0 }}>Terms</h3>
              {editable ? <button className="btn sm" onClick={() => setModal('commercial')}>Edit</button> : null}
            </div>
            <dl className="kv">
              <dt>Pricing plan</dt><dd>{data.current_plan?.name ?? <span style={{ color: 'var(--rust)' }}>none</span>}</dd>
              <dt>COD mode</dt><dd>{data.cod_mode === 'COD_INCLUSIVE' ? 'Customer pays goods + delivery in cash' : 'Seller pays delivery separately'}</dd>
              <dt>Settlement cycle</dt><dd>{human(data.settlement_cycle)}</dd>
              <dt>Hold period</dt><dd>{data.settlement_hold_days} day{data.settlement_hold_days === 1 ? '' : 's'} after remittance</dd>
              <dt>Risk limit</dt>
              <dd>{data.risk_limit_minor === '0' ? 'No limit set' : money(data.risk_limit_minor)}</dd>
              <dt>Credit limit</dt>
              <dd>{data.credit_limit_minor === '0' ? 'No limit — bookings are never blocked' : money(data.credit_limit_minor)}</dd>
              <dt>Carrier selection</dt><dd>{human(data.selection_strategy)}</dd>
            </dl>
            <p className="hint" style={{ marginTop: 10 }}>
              The hold period is deliberate: money is released only after the carrier has remitted
              and the amount reconciled, which is what stops a late-paying carrier becoming this
              seller's cash-flow problem.
            </p>
          </div>
          <div className="card">
            <h3>Plan history</h3>
            {data.plan_history.length === 0 ? <p className="hint">No plan has ever been assigned.</p> : (
              <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {data.plan_history.map((h, i) => (
                  <li key={i} style={{ fontSize: 13 }}>
                    <strong>{h.plan}</strong>
                    <span className="hint" style={{ marginLeft: 8 }}>from {day(h.from)}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="hint" style={{ marginTop: 10 }}>
              A plan change is recorded as a new assignment with an effective date rather than
              overwriting the old one, so which plan applied to a historic shipment stays answerable.
            </p>
          </div>
        </div>
      ) : null}

      {tab === 'branches' ? (
        <>
          {can('branch.manage') ? (
            <div style={{ marginBottom: 12 }}>
              <button className="btn primary" onClick={() => setModal('branch')}>Add branch</button>
            </div>
          ) : null}
          <div className="tablewrap">
            <table>
              <thead><tr><th>Branch</th><th>Address</th><th>Phone</th><th>Orders</th><th>Staff</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {data.branches.length === 0 ? (
                  <tr><td colSpan={7} className="empty">No branches. This seller cannot dispatch anything.</td></tr>
                ) : data.branches.map((b) => (
                  <tr key={b.id}>
                    <td><strong>{b.name}</strong>{b.code ? <div className="hint mono">{b.code}</div> : null}</td>
                    <td className="hint">{b.address ?? '—'}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{b.phone ?? '—'}</td>
                    <td className="num">{b.orders}</td>
                    <td className="num">{b.staff}</td>
                    <td><Badge tone={b.is_active ? 'go' : ''}>{b.is_active ? 'active' : 'inactive'}</Badge></td>
                    <td>{can('branch.manage') ? (
                      <div className="row-actions">
                        <button className="btn sm" onClick={() => setEditingBranch(b)}>Edit</button>
                        <button className={`btn sm ${b.is_active ? 'danger' : ''}`} onClick={async () => {
                          setActionError(null);
                          try { await api(`/v1/admin/branches/${b.id}`, { method: 'PATCH', body: { isActive: !b.is_active } }); reload(); } catch (e) { setActionError(e); }
                        }}>{b.is_active ? 'Disable' : 'Enable'}</button>
                      </div>
                    ) : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {tab === 'bank' ? (
        <div className="grid g2">
          <div className="card">
            <h3>Bank accounts</h3>
            {data.bank_accounts.length === 0 ? (
              <div className="note warn">
                <strong>No bank account on file.</strong>
                <div className="hint" style={{ marginTop: 3 }}>Settlements cannot be paid out until one is added and verified.</div>
              </div>
            ) : (
              <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 10 }}>
                {data.bank_accounts.map((b, i) => (
                  <li key={i}>
                    <div className="row" style={{ gap: 8 }}>
                      <strong>{b.bank}</strong>
                      {b.is_primary ? <Badge tone="go">primary</Badge> : null}
                      {b.verified ? <Badge tone="go">verified</Badge> : <Badge tone="warn">unverified</Badge>}
                      {!b.verified && can('seller.approve') ? <button className="btn sm primary" onClick={() => setVerifying(b)}>Verify</button> : null}
                    </div>
                    <div className="hint mono">••••{b.last4} · {b.holder}</div>
                  </li>
                ))}
              </ul>
            )}
            <p className="hint" style={{ marginTop: 12 }}>
              Full account numbers are never shown here or returned by any endpoint — only the last
              four, which is enough to confirm an account without exposing it.
            </p>
          </div>
          <div className="card">
            <h3>Documents</h3>
            {data.documents.length === 0 ? <p className="hint">No documents uploaded.</p> : (
              <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {data.documents.map((d, i) => (
                  <li key={i} className="row" style={{ gap: 8 }}>
                    <span>{human(d.type)}</span>
                    <Badge tone={d.status === 'APPROVED' ? 'go' : d.status === 'REJECTED' ? 'bad' : 'warn'}>{human(d.status)}</Badge>
                    {d.reject_reason ? <span className="hint">{d.reject_reason}</span> : null}
                    <button className="btn sm" onClick={async () => {
                      setActionError(null);
                      try {
                        const blob = await api<Blob>(`/v1/admin/sellers/${data.id}/documents/${d.id}/file`, { blob: true });
                        window.open(URL.createObjectURL(blob), '_blank', 'noopener');
                      } catch (e) { setActionError(e); }
                    }}>View</button>
                    {d.status !== 'APPROVED' && can('seller.approve') ? (
                      <span className="row-actions" style={{ marginLeft: 'auto' }}>
                        <button className="btn sm primary" onClick={async () => {
                          setActionError(null);
                          try { await api(`/v1/admin/sellers/${data.id}/documents/${d.id}`, { method: 'PATCH', body: { status: 'APPROVED' } }); reload(); } catch (e) { setActionError(e); }
                        }}>Approve</button>
                        {d.status !== 'REJECTED' ? <button className="btn sm danger" onClick={() => setRejecting(d)}>Reject</button> : null}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      {tab === 'logins' ? (
        <div className="grid g2">
          <div className="card">
            <h3>Logins</h3>
            <p className="hint" style={{ marginBottom: 10 }}>Everyone who can sign in to this shop — owner, managers and counter staff.</p>
            {!logins.data ? <Spinner /> : logins.data.length === 0 ? <p className="hint">No logins.</p> : (
              <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {logins.data.map((u) => (
                  <li key={u.id} className="row" style={{ gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: 13.5 }}>{u.name}</strong> <Badge plain>{u.role.replace(/_/g, ' ')}</Badge>
                      <div className="hint mono" style={{ fontSize: 12 }}>{u.email ?? u.phone ?? '—'}{u.branch ? ` · ${u.branch}` : ''} · last login {when(u.last_login_at)}</div>
                    </div>
                    {can('seller.impersonate') ? <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => setResetting(u)}>Reset password</button> : null}
                  </li>
                ))}
              </ul>
            )}
            <p className="hint" style={{ marginTop: 10 }}>A reset signs that person out everywhere. Tell them the new password by phone, never by email.</p>
          </div>
        </div>
      ) : null}

      <Confirm
        open={testing}
        title={data.is_test ? `Make ${data.business_name} a real account?` : `Mark ${data.business_name} as a test account?`}
        body={data.is_test
          ? 'Its parcels and money will be counted in every company total again — dashboard, finance, payout runs and carrier bills.'
          : 'Its parcels and money will be left out of every company total — dashboard, finance, merchant money, payout runs, analytics and carrier bills. It is never paid out. Nothing is deleted, and you can undo this any time.'}
        confirmLabel={data.is_test ? 'Make real' : 'Mark as test'}
        onCancel={() => setTesting(false)}
        onConfirm={async () => {
          setTesting(false); setActionError(null);
          try {
            await api(`/v1/admin/sellers/${data.id}`, { method: 'PATCH', body: { isTest: !data.is_test } });
            reload();
          } catch (e) { setActionError(e); }
        }}
      />

      <FormModal
        open={Boolean(resetting)} danger
        title={`Reset password for ${resetting?.name ?? ''}`}
        description={`${resetting?.email ?? resetting?.phone ?? ''} — they are signed out of every phone and computer straight away.`}
        fields={[{ name: 'password', label: 'New password', type: 'password', required: true, hint: 'At least 10 characters and not a commonly used password' }]}
        endpoint={`/v1/admin/sellers/${data.id}/users/${resetting?.id}/reset-password`}
        submitLabel="Reset password"
        onClose={() => setResetting(null)} onSaved={() => { setResetting(null); logins.reload(); }}
      />

      <FormModal
        open={approving}
        title={`Approve ${data.business_name}`}
        description={data.status === 'PENDING'
          ? 'They can book deliveries the moment you save. Pick the pricing plan they signed up for — it decides every rate they see.'
          : 'Lifts the suspension. Bookings resume immediately.'}
        fields={[{ name: 'planId', label: 'Pricing plan', type: 'select', required: true, options: plans }]}
        initial={{ planId: data.current_plan ? String(data.current_plan.id) : plans[0]?.value ?? '' }}
        endpoint={`/v1/admin/sellers/${data.id}/status`}
        submitLabel="Approve seller"
        transform={(v) => ({ status: 'APPROVED', planId: Number(v.planId) })}
        onClose={() => setApproving(false)} onSaved={() => { setApproving(false); reload(); }}
      />

      <FormModal
        open={modal === 'edit'}
        title="Edit seller details"
        fields={[
          { name: 'businessName', label: 'Business name', required: true },
          { name: 'ownerName', label: 'Owner name', required: true, half: true },
          { name: 'phone', label: 'Phone', required: true, half: true },
          { name: 'email', label: 'Email', half: true },
        ]}
        initial={{ businessName: data.business_name, ownerName: data.owner_name, phone: data.phone, email: data.email }}
        endpoint={`/v1/admin/sellers/${data.id}`} method="PATCH"
        onClose={() => setModal(null)} onSaved={reload}
      />

      <FormModal
        open={modal === 'commercial'}
        title="Commercial terms"
        description="Changing the plan creates a new assignment with today's date. Existing shipments keep the price they were quoted."
        fields={[
          { name: 'planId', label: 'Pricing plan', type: 'select', options: plans },
          { name: 'settlementCycle', label: 'Settlement cycle', type: 'select', half: true, options: CYCLES },
          { name: 'settlementHoldDays', label: 'Hold days after remittance', type: 'number', half: true, min: 0 },
          { name: 'codMode', label: 'COD mode', type: 'select', options: [
            { value: 'COD_INCLUSIVE', label: 'Customer pays goods + delivery in cash' },
            { value: 'SELLER_PAID', label: 'Seller pays delivery separately' },
          ] },
          { name: 'riskLimitMinor', label: 'Unsettled COD limit (Rs.)', type: 'money', half: true,
            hint: 'Empty or zero means no limit' },
          { name: 'creditLimitMinor', label: 'Credit limit (Rs.)', type: 'money', half: true,
            hint: 'How much this seller may owe us before new bookings are held for review. Empty or zero means no limit.' },
          { name: 'selectionStrategy', label: 'Carrier selection', type: 'select', half: true, options: [
            { value: 'MANUAL', label: 'Seller chooses each time' },
            { value: 'CHEAPEST', label: 'Cheapest' },
            { value: 'FASTEST', label: 'Fastest' },
            { value: 'RECOMMENDED', label: 'Recommended score' },
            { value: 'PRIORITY', label: 'Platform priority order' },
          ] },
        ]}
        initial={{
          planId: data.current_plan?.id, settlementCycle: data.settlement_cycle,
          settlementHoldDays: data.settlement_hold_days, codMode: data.cod_mode,
          riskLimitMinor: data.risk_limit_minor, creditLimitMinor: data.credit_limit_minor,
          selectionStrategy: data.selection_strategy,
        }}
        endpoint={`/v1/admin/sellers/${data.id}`} method="PATCH"
        transform={(v) => ({
          planId: v.planId ? Number(v.planId) : undefined,
          settlementCycle: v.settlementCycle || undefined,
          settlementHoldDays: v.settlementHoldDays ? Number(v.settlementHoldDays) : undefined,
          codMode: v.codMode || undefined,
          // toMinor strips thousands separators; empty means "no limit" (zero).
          riskLimitMinor: toMinor(v.riskLimitMinor ?? ''),
          creditLimitMinor: toMinor(v.creditLimitMinor ?? ''),
          selectionStrategy: v.selectionStrategy || undefined,
        })}
        onClose={() => setModal(null)} onSaved={reload}
      />

      <FormModal
        open={modal === 'branch'}
        title="Add branch"
        description="A pickup location is created automatically — a branch without one cannot be dispatched from."
        fields={[
          { name: 'name', label: 'Branch name', required: true, half: true, placeholder: 'Kandy Branch' },
          { name: 'code', label: 'Code', half: true, placeholder: 'KDY' },
          { name: 'line1', label: 'Pickup address', required: true },
          { name: 'cityId', label: 'City', type: 'select', required: true, options: cities },
          { name: 'postalCode', label: 'Postal code', half: true },
          { name: 'phone', label: 'Phone', half: true },
        ]}
        endpoint="/v1/admin/branches"
        transform={(v) => ({
          sellerId: data.id, name: v.name, code: v.code || undefined,
          line1: v.line1, cityId: Number(v.cityId),
          postalCode: v.postalCode || undefined, phone: v.phone || undefined,
        })}
        onClose={() => setModal(null)} onSaved={reload}
      />

      <FormModal
        open={Boolean(editingBranch)}
        title={`Edit ${editingBranch?.name ?? 'branch'}`}
        fields={[
          { name: 'name', label: 'Branch name', required: true, half: true },
          { name: 'code', label: 'Code', half: true },
          { name: 'line1', label: 'Pickup address', required: true, hint: 'Also the pickup point couriers collect from.' },
          { name: 'cityId', label: 'City', type: 'select', required: true, options: cities },
          { name: 'postalCode', label: 'Postal code', half: true },
          { name: 'phone', label: 'Phone', half: true },
        ]}
        initial={editingBranch ? { name: editingBranch.name, code: editingBranch.code, phone: editingBranch.phone, line1: editingBranch.line1, cityId: editingBranch.city_id != null ? String(editingBranch.city_id) : '', postalCode: editingBranch.postal_code } : undefined}
        endpoint={`/v1/admin/branches/${editingBranch?.id}`} method="PATCH"
        transform={(v) => ({
          name: v.name, code: v.code || undefined, phone: v.phone || undefined,
          line1: v.line1, cityId: Number(v.cityId), postalCode: v.postalCode ?? '',
        })}
        onClose={() => setEditingBranch(null)} onSaved={reload}
      />

      <Confirm
        open={Boolean(rejecting)} danger requireReason
        title={`Reject ${rejecting?.type.replace(/_/g, ' ').toLowerCase() ?? 'document'}?`}
        body="The seller sees the reason and can upload a replacement. Be specific — 'blurry' beats 'invalid'."
        onCancel={() => setRejecting(null)}
        onConfirm={async (reason) => {
          const d = rejecting!; setRejecting(null); setActionError(null);
          try { await api(`/v1/admin/sellers/${data.id}/documents/${d.id}`, { method: 'PATCH', body: { status: 'REJECTED', rejectReason: reason } }); reload(); } catch (e) { setActionError(e); }
        }}
      />

      <Confirm
        open={Boolean(verifying)} confirmWord="VERIFY"
        title={`Verify ${verifying?.bank ?? ''} ••••${verifying?.last4 ?? ''}?`}
        body={`Confirms that ${verifying?.holder ?? 'the holder'} owns this account — typically by a penny test or a bank letter. Settlements can be paid to it from now on.`}
        onCancel={() => setVerifying(null)}
        onConfirm={async () => {
          const b = verifying!; setVerifying(null); setActionError(null);
          try { await api(`/v1/admin/sellers/${data.id}/bank-accounts/${b.id}/verify`, { method: 'POST' }); reload(); } catch (e) { setActionError(e); }
        }}
      />

      <Confirm
        open={Boolean(statusChange)}
        danger={statusChange !== 'APPROVED'}
        title={`${statusChange === 'APPROVED' ? 'Approve' : 'Suspend'} ${data.business_name}?`}
        body={statusChange === 'APPROVED'
          ? 'They will be able to book deliveries immediately. If no pricing plan is assigned, the default plan is applied automatically.'
          : 'They will not be able to create new shipments. Parcels already in flight continue. The reason is recorded and is what you will be asked about later.'}
        requireReason={statusChange !== 'APPROVED'}
        onCancel={() => setStatusChange(null)}
        onConfirm={async (reason) => {
          const status = statusChange;
          setStatusChange(null); setActionError(null);
          try {
            await api(`/v1/admin/sellers/${data.id}/status`, {
              method: 'POST', body: { status, reason: reason || undefined },
            });
            reload();
          } catch (e) { setActionError(e); }
        }}
      />
    </Page>
  );
}

interface StatementView {
  currency: string; from: string | null; to: string;
  opening_minor: string; closing_minor: string; in_flight_minor: string; in_flight_parcels: number;
  balance_minor: string; drift_minor: string; ties: boolean; current?: boolean; seller_name: string;
  totals: { credits_minor: string; debits_minor: string };
  lines: { at: string; kind: string; label: string; ref: string | null; amount_minor: string; running_minor: string; source: 'LEDGER' | 'ADJUSTMENT' }[];
}

/**
 * The seller's account, in date order with a running balance — the document a
 * shop reconciles against its till book, and the one both ends of a support
 * call should be looking at. The closing figure is tied to the balance the
 * seller's app shows; a mismatch is displayed, never hidden.
 */
function SellerStatement({ sellerId }: { sellerId: number }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const toast = useToast();
  const qs = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const st = useResource<StatementView>(`/v1/admin/sellers/${sellerId}/statement${qs}`, [sellerId, from, to]);
  const print = async () => {
    const tab = window.open('', '_blank');
    try {
      const html = await api<string>(`/v1/admin/sellers/${sellerId}/statement/print${qs}`, { raw: true });
      if (!openPrintable(tab, html)) toast.err('Allow pop-ups', 'The browser blocked the statement tab.');
    } catch (e) { tab?.close(); toast.err('Could not print', (e as Error).message); }
  };
  const d = st.data;
  const neg = (v: string) => v.startsWith('-');
  return (
    <div className="stack">
      <div className="card">
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'end' }}>
          <label className="field" style={{ margin: 0 }}><span>From</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field" style={{ margin: 0 }}><span>To</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          {(from || to) ? <button className="btn sm" onClick={() => { setFrom(''); setTo(''); }}>All time</button> : null}
          <button className="btn sm primary" style={{ marginLeft: 'auto' }} onClick={print} disabled={!d}>Print / PDF</button>
        </div>
        <p className="hint" style={{ marginTop: 10 }}>
          Positive means LEOEX owes the seller; negative means the seller owes LEOEX. Charges on parcels still moving are
          not lines yet — they are shown once, as "in flight", so the closing balance ties to the seller's app.
        </p>
      </div>
      {st.error ? <ErrorNote error={st.error} /> : !d ? <Spinner /> : (
        <>
          <div className="grid g4">
            <Stat label="Opening balance" value={money(d.opening_minor)} />
            <Stat label="Closing (realised)" value={money(d.closing_minor)} tone={neg(d.closing_minor) ? 'warn' : 'good'} />
            <Stat label={`In flight · ${d.in_flight_parcels} parcels`} value={money(d.in_flight_minor)} />
            <Stat label="Account balance" value={money(d.balance_minor)} tone={d.ties ? (neg(d.balance_minor) ? 'warn' : 'good') : 'alert'} sub={d.current === false ? 'as of today — the statement closes earlier' : d.ties ? 'ties to the seller app ✓' : `does not tie by ${money(d.drift_minor)}`} />
          </div>
          <div className="card tablewrap keep-table">
            <table>
              <thead><tr><th>Date</th><th>Item</th><th>Reference</th><th className="num">Credit</th><th className="num">Debit</th><th className="num">Balance</th></tr></thead>
              <tbody>
                {d.lines.length === 0 ? <tr><td colSpan={6} className="hint">No movements in this period.</td></tr> : d.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="mono">{day(l.at)}</td>
                    <td>{l.label}{l.source === 'ADJUSTMENT' ? <Badge plain>adjustment</Badge> : null}</td>
                    <td className="mono">{l.ref ?? '—'}</td>
                    <td className="num" style={{ color: 'var(--good, #047857)' }}>{neg(l.amount_minor) ? '' : money(l.amount_minor)}</td>
                    <td className="num" style={{ color: 'var(--bad, #b91c1c)' }}>{neg(l.amount_minor) ? money(l.amount_minor.slice(1)) : ''}</td>
                    <td className="num" style={{ fontWeight: 600, color: neg(l.running_minor) ? 'var(--bad, #b91c1c)' : undefined }}>{money(l.running_minor)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><th colSpan={3}>Totals</th><th className="num">{money(d.totals.credits_minor)}</th><th className="num">{money(d.totals.debits_minor)}</th><th className="num">{money(d.closing_minor)}</th></tr></tfoot>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
