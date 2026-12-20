import { useState } from 'react';
import { useAuth } from '../../auth';
import { useResource } from '../../components/DataPage';
import { FormModal } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

interface Profile {
  business: { name: string; owner: string; phone: string; email: string | null; status: string; registration_no: string | null; selection_strategy: string; settlement_cycle: string; cod_mode: string; plan: string | null };
  me: { name: string; email: string; phone: string | null; roles: string[] };
  bank_accounts: { id: string; bank: string; branch: string | null; last4: string; holder: string; is_primary: boolean; verified: boolean }[];
}

const STRATEGIES = [
  { value: 'MANUAL', label: 'I choose the carrier each time' },
  { value: 'CHEAPEST', label: 'Always the cheapest' },
  { value: 'FASTEST', label: 'Always the fastest' },
  { value: 'RECOMMENDED', label: 'Best balance of price and reliability' },
];

export default function SellerProfile() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Profile>('/v1/seller/profile');
  const [modal, setModal] = useState<'me' | 'password' | 'bank' | 'prefs' | null>(null);

  if (error) return <Page title="Account"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Account"><Spinner /></Page>;
  const owner = data.me.roles.includes('seller_owner');

  return (
    <Page title="Account" description="Your business, your login and where we pay you.">
      <div className="grid g2">
        <div className="card">
          <div className="spread" style={{ marginBottom: 10 }}><h3 style={{ margin: 0 }}>Business</h3>
            <Badge tone={data.business.status === 'APPROVED' ? 'go' : 'warn'}>{data.business.status.toLowerCase()}</Badge></div>
          <dl className="kv">
            <dt>Name</dt><dd>{data.business.name}</dd>
            <dt>Owner</dt><dd>{data.business.owner}</dd>
            <dt>Phone</dt><dd className="mono">{data.business.phone}</dd>
            <dt>Email</dt><dd>{data.business.email ?? '—'}</dd>
            <dt>Registration</dt><dd className="mono">{data.business.registration_no ?? '—'}</dd>
            <dt>Pricing plan</dt><dd>{data.business.plan ?? '—'}</dd>
            <dt>Paid</dt><dd>{data.business.settlement_cycle.toLowerCase()} · {data.business.cod_mode === 'COD_INCLUSIVE' ? 'customer pays delivery in cash' : 'you pay delivery'}</dd>
          </dl>
          <p className="hint" style={{ marginTop: 10 }}>Business details and plan are changed by platform support — raise a ticket.</p>
        </div>

        <div className="card">
          <div className="spread" style={{ marginBottom: 10 }}><h3 style={{ margin: 0 }}>Your login</h3>
            <div className="row-actions"><button className="btn sm" onClick={() => setModal('me')}>Edit</button><button className="btn sm" onClick={() => setModal('password')}>Change password</button></div></div>
          <dl className="kv">
            <dt>Name</dt><dd>{data.me.name}</dd>
            <dt>Email</dt><dd>{data.me.email}</dd>
            <dt>Phone</dt><dd className="mono">{data.me.phone ?? '—'}</dd>
            <dt>Role</dt><dd>{data.me.roles.map((r) => <Badge key={r}>{r.replace(/_/g, ' ')}</Badge>)}</dd>
          </dl>
        </div>

        <div className="card">
          <div className="spread" style={{ marginBottom: 10 }}><h3 style={{ margin: 0 }}>Carrier preference</h3>
            {owner ? <button className="btn sm" onClick={() => setModal('prefs')}>Change</button> : null}</div>
          <p style={{ fontSize: 13.5 }}>{STRATEGIES.find((s) => s.value === data.business.selection_strategy)?.label ?? data.business.selection_strategy}</p>
          <p className="hint" style={{ marginTop: 8 }}>Applies when more than one carrier can take a parcel. You can still override it on each booking.</p>
        </div>

        <div className="card">
          <div className="spread" style={{ marginBottom: 10 }}><h3 style={{ margin: 0 }}>Bank accounts</h3>
            {can('wallet.manage') ? <button className="btn sm primary" onClick={() => setModal('bank')}>Add account</button> : null}</div>
          {data.bank_accounts.length === 0 ? (
            <div className="note warn"><strong>No bank account on file.</strong><div className="hint" style={{ marginTop: 3 }}>We cannot pay a settlement until one is added and verified.</div></div>
          ) : (
            <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 10 }}>
              {data.bank_accounts.map((b) => (
                <li key={b.id}>
                  <div className="row" style={{ gap: 8 }}>
                    <strong>{b.bank}</strong>
                    {b.is_primary ? <Badge tone="go">payouts go here</Badge> : null}
                    {b.verified ? <Badge tone="go">verified</Badge> : <Badge tone="warn">being verified</Badge>}
                  </div>
                  <div className="hint mono">••••{b.last4} · {b.holder}{b.branch ? ` · ${b.branch}` : ''}</div>
                </li>
              ))}
            </ul>
          )}
          <p className="hint" style={{ marginTop: 12 }}>We verify every new account before the first payout. Full account numbers are never shown again after entry.</p>
        </div>
      </div>

      <FormModal open={modal === 'me'} title="Edit your details"
        fields={[{ name: 'name', label: 'Name', required: true }, { name: 'email', label: 'Email — your login', required: true }, { name: 'phone', label: 'Phone' }]}
        initial={{ name: data.me.name, email: data.me.email, phone: data.me.phone }}
        endpoint="/v1/seller/profile" method="PATCH" onClose={() => setModal(null)} onSaved={reload} />

      <FormModal open={modal === 'password'} title="Change password"
        description="Every other device is signed out. This one stays signed in."
        fields={[
          { name: 'current', label: 'Current password', type: 'password', required: true },
          { name: 'next', label: 'New password', type: 'password', required: true, hint: 'At least 10 characters and not a commonly used password' },
        ]}
        endpoint="/v1/seller/password" submitLabel="Change password" onClose={() => setModal(null)} onSaved={() => undefined} />

      <FormModal open={modal === 'prefs'} title="Carrier preference"
        fields={[{ name: 'selectionStrategy', label: 'When more than one carrier is available', type: 'select', required: true, options: STRATEGIES }]}
        initial={{ selectionStrategy: data.business.selection_strategy }}
        endpoint="/v1/seller/profile" method="PATCH" onClose={() => setModal(null)} onSaved={reload} />

      <FormModal open={modal === 'bank'} title="Add a bank account"
        description="The holder name must match your business or owner name exactly as the bank has it, or the transfer bounces."
        fields={[
          { name: 'bankName', label: 'Bank', required: true, half: true, placeholder: 'Commercial Bank' },
          { name: 'branchName', label: 'Branch', half: true, placeholder: 'Kandy' },
          { name: 'accountNumber', label: 'Account number', required: true },
          { name: 'holderName', label: 'Account holder name', required: true },
        ]}
        endpoint="/v1/seller/bank-accounts" submitLabel="Add account" onClose={() => setModal(null)} onSaved={reload} />
    </Page>
  );
}
