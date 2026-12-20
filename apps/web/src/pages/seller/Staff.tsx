import { useState } from 'react';
import { api, when } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../components/DataPage';
import { FormModal, RowActions, useOptions } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Avatar, Badge, ErrorNote, Spinner } from '../../components/ui';

interface Staff { id: string; name: string; email: string; phone: string | null; branch: string; role: string; is_active: boolean; last_login_at: string | null; is_me: boolean }

export default function SellerStaff() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Staff[]>('/v1/seller/staff');
  const [inviting, setInviting] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const branches = useOptions<{ id: number; name: string }>('/v1/seller/branches', (b) => ({ value: String(b.id), label: b.name }));

  if (error) return <Page title="Staff"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Staff"><Spinner /></Page>;

  return (
    <Page title="Staff" description="People who can sign in to your account. Each person belongs to one branch and sees only that branch's parcels."
      actions={can('staff.manage') ? <button className="btn primary" onClick={() => setInviting(true)}>Add staff</button> : null}>
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Person</th><th>Branch</th><th>Role</th><th>Phone</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {data.length === 0 ? <tr><td colSpan={7} className="empty">Only you so far. Add staff so they can book under their own login.</td></tr>
              : data.map((s) => (
                <tr key={s.id}>
                  <td><span className="who"><Avatar name={s.name} /><span><strong>{s.name}</strong>{s.is_me ? <Badge tone="info" plain>you</Badge> : null}<div className="hint">{s.email}</div></span></span></td>
                  <td>{s.branch}</td>
                  <td><Badge>{s.role}</Badge></td>
                  <td className="mono" style={{ fontSize: 12 }}>{s.phone ?? '—'}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{when(s.last_login_at)}</td>
                  <td><Badge tone={s.is_active ? 'go' : 'bad'}>{s.is_active ? 'active' : 'disabled'}</Badge></td>
                  <td>{can('staff.manage') && !s.is_me ? (
                    <RowActions>
                      <button className={`btn sm ${s.is_active ? 'danger' : ''}`} onClick={async () => {
                        setActionError(null);
                        try { await api(`/v1/seller/staff/${s.id}`, { method: 'PATCH', body: { isActive: !s.is_active } }); reload(); } catch (e) { setActionError(e); }
                      }}>{s.is_active ? 'Disable' : 'Enable'}</button>
                    </RowActions>
                  ) : null}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      <FormModal
        open={inviting}
        title="Add a staff member"
        description="A branch manager sees everything at that branch. Staff can create orders and print labels only — no money screens."
        fields={[
          { name: 'branchId', label: 'Branch', type: 'select', required: true, options: branches, half: true },
          { name: 'roleSlug', label: 'Role', type: 'select', required: true, half: true, options: [
            { value: 'seller_staff', label: 'Staff — book and print' },
            { value: 'branch_manager', label: 'Branch manager — full branch access' },
          ] },
          { name: 'name', label: 'Full name', required: true, half: true },
          { name: 'phone', label: 'Phone', half: true },
          { name: 'email', label: 'Email — their login', required: true },
          { name: 'password', label: 'Temporary password', type: 'password', required: true, hint: 'At least 10 characters. Ask them to change it after the first sign-in.' },
        ]}
        initial={{ roleSlug: 'seller_staff' }}
        endpoint="/v1/seller/staff"
        transform={(v) => ({ branchId: Number(v.branchId), roleSlug: v.roleSlug, name: v.name, phone: v.phone || undefined, email: v.email, password: v.password })}
        onClose={() => setInviting(false)} onSaved={reload}
      />
    </Page>
  );
}
