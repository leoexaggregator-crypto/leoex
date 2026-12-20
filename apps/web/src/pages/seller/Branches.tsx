import { useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../components/DataPage';
import { FormModal, RowActions, useOptions } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

interface Branch {
  id: number; name: string; code: string | null; phone: string | null;
  is_active: boolean; address: string | null; orders: number; staff: number;
}

export default function SellerBranches() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Branch[]>('/v1/seller/branches');
  const [modal, setModal] = useState<{ kind: 'create' | 'edit'; row?: Branch } | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const cities = useOptions<{ id: number; name: string; district: string | null }>('/v1/public/cities',
    (c) => ({ value: String(c.id), label: c.district && c.district !== c.name ? `${c.name} — ${c.district}` : c.name }));
  const editable = can('branch.manage');

  if (error) return <Page title="Branches"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Branches"><Spinner /></Page>;

  return (
    <Page title="Branches" description="Where your parcels are collected from. Each branch has its own pickup address, phone and staff."
      actions={editable ? <button className="btn primary" onClick={() => setModal({ kind: 'create' })}>Add branch</button> : null}>
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Branch</th><th>Pickup address</th><th>Phone</th>
              <th style={{ textAlign: 'right' }}>Orders</th>
              <th style={{ textAlign: 'right' }}>Staff</th><th>Status</th><th></th></tr>
          </thead>
          <tbody>
            {data.length === 0 ? (
              <tr><td colSpan={7} className="empty">No branches yet. Add one to start booking.</td></tr>
            ) : data.map((b) => (
              <tr key={b.id}>
                <td><strong>{b.name}</strong>{b.code ? <div className="hint mono">{b.code}</div> : null}</td>
                <td>{b.address ?? '—'}</td>
                <td className="mono">{b.phone ?? '—'}</td>
                <td className="num">{b.orders}</td>
                <td className="num">{b.staff}</td>
                <td><Badge tone={b.is_active ? 'go' : ''}>{b.is_active ? 'Active' : 'Inactive'}</Badge></td>
                <td>{editable ? (
                  <RowActions>
                    <button className="btn sm" onClick={() => setModal({ kind: 'edit', row: b })}>Edit</button>
                    <button className={`btn sm ${b.is_active ? 'danger' : ''}`} onClick={async () => {
                      setActionError(null);
                      try { await api(`/v1/seller/branches/${b.id}`, { method: 'PATCH', body: { isActive: !b.is_active } }); reload(); } catch (e) { setActionError(e); }
                    }}>{b.is_active ? 'Disable' : 'Enable'}</button>
                  </RowActions>
                ) : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <FormModal
        open={modal?.kind === 'create'}
        title="Add branch"
        description="The pickup address is what the rider is sent to. A wrong one costs you a failed pickup."
        fields={[
          { name: 'name', label: 'Branch name', required: true, half: true, placeholder: 'Kandy shop' },
          { name: 'code', label: 'Short code', half: true, placeholder: 'KDY' },
          { name: 'line1', label: 'Pickup address', required: true, placeholder: 'No. 12, Peradeniya Road' },
          { name: 'cityId', label: 'City', type: 'select', required: true, options: cities },
          { name: 'postalCode', label: 'Postal code', half: true },
          { name: 'phone', label: 'Branch phone', half: true, hint: 'The rider calls this number' },
        ]}
        endpoint="/v1/seller/branches"
        transform={(v) => ({ name: v.name, code: v.code || undefined, line1: v.line1, cityId: Number(v.cityId), postalCode: v.postalCode || undefined, phone: v.phone || undefined })}
        onClose={() => setModal(null)} onSaved={reload}
      />
      <FormModal
        open={modal?.kind === 'edit'}
        title={`Edit ${modal?.row?.name ?? 'branch'}`}
        fields={[
          { name: 'name', label: 'Branch name', required: true, half: true },
          { name: 'code', label: 'Short code', half: true },
          { name: 'line1', label: 'Pickup address', placeholder: 'Leave blank to keep the current address' },
          { name: 'cityId', label: 'City', type: 'select', options: cities, placeholder: 'Keep current city' },
          { name: 'postalCode', label: 'Postal code', half: true },
          { name: 'phone', label: 'Branch phone', half: true },
        ]}
        initial={modal?.row ? { name: modal.row.name, code: modal.row.code, phone: modal.row.phone } : undefined}
        endpoint={`/v1/seller/branches/${modal?.row?.id}`} method="PATCH"
        transform={(v) => ({ name: v.name, code: v.code || undefined, line1: v.line1 || undefined, cityId: v.cityId ? Number(v.cityId) : undefined, postalCode: v.postalCode || undefined, phone: v.phone || undefined })}
        onClose={() => setModal(null)} onSaved={reload}
      />
    </Page>
  );
}
