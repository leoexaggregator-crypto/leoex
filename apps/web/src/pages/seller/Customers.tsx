import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { money, when } from '../../api';
import { useAuth } from '../../auth';
import { Column, DataPage, useResource } from '../../components/DataPage';
import { FormModal } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Avatar, Badge, ErrorNote, Spinner } from '../../components/ui';

// ═══ Customers — the people who hand parcels over ═══════════════════════
//
// Their counterpart is the Recipient, who receives the parcel. A seller only
// ever sees their own customers.

const FIELDS = [
  { name: 'name', label: 'Name', required: true, half: true },
  { name: 'phone', label: 'Phone', required: true, half: true },
  { name: 'altPhone', label: 'Other phone', half: true },
  { name: 'nic', label: 'NIC', half: true },
  { name: 'email', label: 'Email', half: true },
  { name: 'code', label: 'Your reference', half: true },
  { name: 'addressLine1', label: 'Address' },
  { name: 'notes', label: 'Notes', type: 'textarea' as const },
];

export function Customers() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Record<string, string | number | boolean> | null>(null);
  const editable = can('customer.write');

  const columns: Column<Record<string, string | number | boolean>>[] = [
    { key: 'name', header: 'Customer', render: (r) => (
      <span className="who"><Avatar name={String(r.name)} />
        <span><strong><Link to={`/seller/customers/${r.id}`}>{String(r.name)}</Link></strong>
          <div className="hint mono">{String(r.phone)}</div></span></span>
    ) },
    { key: 'address', header: 'Address', render: (r) => <span className="hint">{r.address || '—'}</span> },
    { key: 'nic', header: 'NIC', render: (r) => <span className="hint mono">{r.nic || '—'}</span> },
    { key: 'orders', header: 'Parcels', numeric: true, render: (r) => r.orders },
    { key: 'state', header: '', render: (r) => (r.blocked ? <Badge tone="bad">blocked</Badge> : null) },
    ...(editable ? [{
      key: 'actions', header: '', width: 90,
      render: (r: Record<string, string | number | boolean>) => (
        <button className="btn sm" onClick={() => setEditing(r)}>Edit</button>
      ),
    }] : []),
  ];

  return (
    <>
      <FormModal
        open={adding} title="Add a customer"
        description="Someone who hands parcels to you. Adding them here means their details are already filled in the next time you book."
        fields={FIELDS}
        endpoint="/v1/seller/customers" method="POST"
        onClose={() => setAdding(false)} onSaved={() => setRefresh((n) => n + 1)}
      />
      <FormModal
        open={Boolean(editing)} title="Edit customer"
        fields={[...FIELDS, { name: 'blocked', label: 'Blocked — cannot be booked against', type: 'checkbox' as const }]}
        initial={editing ? {
          name: editing.name, phone: editing.phone, altPhone: editing.alt_phone, nic: editing.nic,
          email: editing.email, code: editing.code, addressLine1: editing.address,
          notes: editing.notes, blocked: editing.blocked,
        } : undefined}
        endpoint={`/v1/seller/customers/${editing?.id}`} method="PATCH"
        transform={(v) => ({ ...v, blocked: v.blocked === 'true' })}
        onClose={() => setEditing(null)} onSaved={() => setRefresh((n) => n + 1)}
      />
      <DataPage
        title="Customers"
        description="The people and shops that hand parcels to you. Every booking records one, so a parcel can always be traced back to whoever gave it to you."
        endpoint="/v1/seller/customers"
        columns={columns}
        rowKey={(r) => String(r.id)}
        searchPlaceholder="Phone, name, NIC or reference"
        refreshKey={refresh} exportName="customers" exportDateLabel="date added"
        actions={editable ? <button className="btn primary" onClick={() => setAdding(true)}>Add customer</button> : null}
        emptyTitle="No customers yet"
        emptyHint="A customer is added the first time you book a parcel under their phone number, or here by hand."
      />
    </>
  );
}

export function CustomerDetail() {
  const { id } = useParams();
  const { data, error } = useResource<{
    id: string; name: string; phone: string; alt_phone: string | null; email: string | null;
    nic: string | null; code: string | null; address: string | null; city: string | null;
    notes: string | null; blocked: boolean; created_at: string;
    shipments: {
      tracking_number: string; recipient: string; recipient_phone: string; destination: string;
      courier: string | null; status: string; status_label: string; cod_minor: string; created_at: string;
    }[];
  }>(`/v1/seller/customers/${id}`);

  if (error) return <Page title="Customer"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Customer"><Spinner /></Page>;

  return (
    <Page title={data.name} crumb={[{ label: 'Customers', to: '/seller/customers' }, { label: data.name }]}>
      <div className="grid g2">
        <div className="card">
          <h3>Profile {data.blocked ? <Badge tone="bad">blocked</Badge> : null}</h3>
          <dl className="kv">
            <dt>Phone</dt><dd className="mono">{data.phone}</dd>
            <dt>Other phone</dt><dd className="mono">{data.alt_phone ?? '—'}</dd>
            <dt>NIC</dt><dd className="mono">{data.nic ?? '—'}</dd>
            <dt>Email</dt><dd>{data.email ?? '—'}</dd>
            <dt>Address</dt><dd>{[data.address, data.city].filter(Boolean).join(', ') || '—'}</dd>
            <dt>Your reference</dt><dd className="mono">{data.code ?? '—'}</dd>
            <dt>Added</dt><dd>{when(data.created_at)}</dd>
          </dl>
        </div>
        <div className="card">
          <h3>Notes</h3>
          <p className="hint">{data.notes || 'None.'}</p>
        </div>
      </div>

      <h3 style={{ margin: '20px 0 10px', fontSize: 13 }}>Parcels handed over</h3>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Tracking number</th><th>Recipient</th><th>To</th><th>Carrier</th><th>Status</th><th>COD</th><th>Booked</th></tr></thead>
          <tbody>
            {data.shipments.length === 0 ? <tr><td colSpan={7} className="empty">No parcels yet.</td></tr>
              : data.shipments.map((s) => (
                <tr key={s.tracking_number}>
                  <td><Link className="mono" to={`/seller/shipments/${s.tracking_number}`}>{s.tracking_number}</Link></td>
                  <td>{s.recipient}<div className="hint mono">{s.recipient_phone}</div></td>
                  <td className="hint">{s.destination}</td>
                  <td className="hint">{s.courier ?? '—'}</td>
                  <td><Badge>{s.status_label}</Badge></td>
                  <td className="num">{s.cod_minor === '0' ? '—' : money(s.cod_minor)}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{when(s.created_at)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </Page>
  );
}
