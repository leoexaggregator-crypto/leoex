import { Link } from 'react-router-dom';
import { money, grams, statusTone, when } from '../../api';
import { Column, DataPage, useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';
import { FormModal, RowActions, useOptions } from '../../components/Form';
import { useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { human } from '../../components/human';
import { BranchMap } from '../../components/BranchMap';

// ═══ Live operations ════════════════════════════════════════════════════

interface LiveRow {
  tracking_number: string; status: string; status_label: string;
  seller: string; courier: string | null; destination: string;
  dest_lat: number | null; dest_lng: number | null;
  current_lat: number | null; current_lng: number | null;
  current_location: string | null; last_event_at: string | null;
}
interface Live {
  shipments: LiveRow[];
  branches: { id: number; name: string; seller: string; city: string | null; lat: number | null; lng: number | null }[];
  coverage: { total: number; with_live_position: number; note: string | null };
}

/**
 * The live desk: where parcels are waiting to be collected, and what is on
 * the road.
 *
 * The map is the shared branch map — every branch pinned at its address or,
 * failing that, its city centre — with the number of parcels waiting for
 * pickup inside each pin. Carrier GPS positions are rare (most carriers never
 * send coordinates), so a map that plotted only those stayed empty and told
 * the desk nothing; branch counts are what a pickup run is actually planned by.
 */
export function LiveOperations() {
  const { data, error, loading, reload } = useResource<Live>('/v1/admin/live');

  if (error) return <Page title="Live operations"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Live operations"><Spinner /></Page>;

  return (
    <Page title="Live operations" actions={
      <button className="btn" onClick={reload} disabled={loading}>{loading ? <Spinner /> : 'Refresh'}</button>
    }>
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <div className="stat"><div className="k">In motion</div><div className="v">{data.coverage.total}</div></div>
        <div className="stat"><div className="k">With GPS position</div><div className="v">{data.coverage.with_live_position}</div></div>
        <div className="stat"><div className="k">Pickup points</div><div className="v">{data.branches.length}</div></div>
        <div className="stat"><div className="k">Carriers active</div>
          <div className="v">{new Set(data.shipments.map((s) => s.courier).filter(Boolean)).size}</div></div>
      </div>

      <BranchMap
        title="Parcels waiting for pickup"
        description="Every branch is pinned at its pickup address; the number inside a pin is how many parcels are booked there and not yet collected. Untick the filter to see every branch."
        initialWaitingOnly
      />

      <div className="card">
        <h3>In motion now</h3>
        {data.coverage.note ? (
          <p className="hint" style={{ marginTop: 0 }}>{data.coverage.note} Parcels are listed here with their last known location where the carrier reported one.</p>
        ) : null}
        <div className="tablewrap" style={{ border: 0, maxHeight: 520, overflowY: 'auto' }}>
          <table style={{ minWidth: 0 }}>
            <thead><tr><th>Tracking</th><th>Status</th><th>Seller</th><th>To</th><th>Carrier</th></tr></thead>
            <tbody>
              {data.shipments.length === 0 ? (
                <tr><td colSpan={5} className="empty">Nothing in motion right now.</td></tr>
              ) : data.shipments.slice(0, 60).map((s) => (
                <tr key={s.tracking_number}>
                  <td><Link className="mono" to={`/admin/shipments/${s.tracking_number}`}>{s.tracking_number}</Link></td>
                  <td><Badge tone={statusTone(s.status)}>{s.status_label}</Badge></td>
                  <td className="hint">{s.seller}</td>
                  <td>{s.destination}{s.current_location ? <div className="hint">at {s.current_location}</div> : null}</td>
                  <td className="hint">{s.courier ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Page>
  );
}

// ═══ Pickups ════════════════════════════════════════════════════════════

export function Pickups() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [completing, setCompleting] = useState<Record<string, string | number> | null>(null);
  const [acting, setActing] = useState<{ row: Record<string, string | number>; status: string } | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const editable = can('pickup.manage');
  const columns: Column<Record<string, string | number>>[] = [
    { key: 'seller', header: 'Seller', render: (r) => <><strong>{r.seller}</strong><div className="hint">{r.branch}</div></> },
    { key: 'courier', header: 'Carrier', render: (r) => String(r.courier) },
    { key: 'parcels', header: 'Parcels', numeric: true, render: (r) => r.parcels },
    { key: 'window', header: 'Window', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(String(r.window_from))}<div className="hint">to {when(String(r.window_to))}</div></span> },
    { key: 'ref', header: 'Carrier ref', render: (r) => <><span className="mono">{r.courier_ref || '—'}</span>{r.rider ? <div className="hint">{r.rider}</div> : null}</> },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'COMPLETED' ? 'go' : r.status === 'CANCELLED' || r.status === 'FAILED' ? 'bad' : r.status === 'SCHEDULED' ? 'info' : 'warn'}>{human(String(r.status))}</Badge> },
    ...(editable ? [{
      key: 'actions', header: '', width: 230,
      render: (r: Record<string, string | number>) => (
        <RowActions>
          {r.status === 'REQUESTED' ? <button className="btn sm" onClick={() => setActing({ row: r, status: 'SCHEDULED' })}>Schedule</button> : null}
          {['REQUESTED', 'SCHEDULED'].includes(String(r.status)) ? <>
            <button className="btn sm primary" onClick={() => setCompleting(r)}>Collected</button>
            <button className="btn sm" onClick={() => setActing({ row: r, status: 'FAILED' })}>Failed</button>
            <button className="btn sm danger" onClick={() => setActing({ row: r, status: 'CANCELLED' })}>Cancel</button>
          </> : null}
        </RowActions>
      ),
    }] : []),
  ];
  return (
    <>
    {actionError ? <div style={{ padding: '0 28px 12px' }}><ErrorNote error={actionError} /></div> : null}
    <DataPage
      title="Pickup requests"
      description="Collections booked with carriers, grouped by branch. A pickup covers many parcels and is signed for as one manifest — marking it collected moves every parcel on it to picked up."
      endpoint="/v1/admin/pickups" columns={columns} rowKey={(r) => String(r.id)} refreshKey={refresh} exportName="pickups" exportDateLabel="pickup date"
      filters={[{ key: 'status', label: 'All statuses', options: ['REQUESTED', 'SCHEDULED', 'COMPLETED', 'CANCELLED', 'FAILED'].map((v) => ({ value: v, label: human(v) })) }]}
      emptyTitle="No pickups booked" emptyHint="Pickups appear here once a seller requests a collection."
    />
    <FormModal
      open={Boolean(completing)}
      title="Mark pickup as collected"
      description={`${completing?.parcels ?? 0} parcel(s) move to picked up and the carrier's clock starts. Record who collected so a missing parcel can be traced to a manifest.`}
      fields={[
        { name: 'riderName', label: 'Rider name', half: true },
        { name: 'riderPhone', label: 'Rider phone', half: true },
        { name: 'courierRef', label: 'Carrier manifest reference', placeholder: 'As printed on the pickup sheet' },
      ]}
      endpoint={`/v1/admin/pickups/${completing?.id}/status`}
      transform={(v) => ({ status: 'COMPLETED', riderName: v.riderName || undefined, riderPhone: v.riderPhone || undefined, courierRef: v.courierRef || undefined })}
      submitLabel="Collected"
      onClose={() => setCompleting(null)} onSaved={() => setRefresh((n) => n + 1)}
    />
    <Confirm
      open={Boolean(acting)} danger={acting?.status === 'CANCELLED'}
      title={acting?.status === 'SCHEDULED' ? 'Confirm the carrier has scheduled this?' : acting?.status === 'FAILED' ? 'Mark the pickup as failed?' : 'Cancel this pickup?'}
      body={acting?.status === 'SCHEDULED' ? 'The seller sees the pickup as confirmed with the carrier.' : acting?.status === 'FAILED' ? 'The rider did not collect. Parcels stay with the seller and can be added to a new pickup.' : 'Parcels stay ready for collection and can be added to a new pickup request.'}
      onCancel={() => setActing(null)}
      onConfirm={async () => {
        const { row, status } = acting!; setActing(null); setActionError(null);
        try { await api(`/v1/admin/pickups/${row.id}/status`, { method: 'POST', body: { status } }); setRefresh((n) => n + 1); }
        catch (e) { setActionError(e); }
      }}
    />
    </>
  );
}

// ═══ Tracking events ════════════════════════════════════════════════════

export function TrackingEvents() {
  const columns: Column<Record<string, string>>[] = [
    { key: 'at', header: 'Occurred', width: 150, render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(r.occurred_at)}</span> },
    { key: 'tn', header: 'Tracking number', render: (r) => <Link className="mono" to={`/admin/shipments/${r.tracking_number}`}>{r.tracking_number}</Link> },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={statusTone(r.status)}>{r.status_label}</Badge> },
    { key: 'desc', header: 'Description', render: (r) => <>{r.description}<div className="hint">{r.location ?? ''}</div></> },
    { key: 'courier', header: 'Carrier', render: (r) => <span className="hint">{r.courier ?? '—'}</span> },
    { key: 'source', header: 'Source', render: (r) => <Badge tone={r.source === 'WEBHOOK' ? 'info' : r.source === 'MANUAL' ? 'warn' : ''}>{human(r.source)}</Badge> },
  ];
  return (
    <DataPage
      title="Tracking events"
      description="Every scan and status change across the platform, in the order it happened. Source shows whether it arrived from a carrier webhook, a poll, or an operator."
      endpoint="/v1/admin/tracking-events"
      columns={columns}
      rowKey={(r) => r.id}
      searchPlaceholder="Tracking number"
      filters={[
        { key: 'source', label: 'Any source', options: [{ value: 'WEBHOOK', label: 'Webhook' }, { value: 'POLL', label: 'Poll' }, { value: 'MANUAL', label: 'Operator' }, { value: 'SYSTEM', label: 'System' }] },
      ]}
      emptyTitle="No events recorded"
      emptyHint="Events appear as carriers report movement."
    />
  );
}

// ═══ Failed deliveries ══════════════════════════════════════════════════

export function FailedDeliveries() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [acting, setActing] = useState<{ row: Record<string, string | number>; action: string } | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const editable = can('return.manage');
  const columns: Column<Record<string, string | number>>[] = [
    { key: 'tn', header: 'Tracking number', render: (r) => <Link className="mono" to={`/admin/shipments/${r.tracking_number}`}>{String(r.tracking_number)}</Link> },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={statusTone(String(r.status))}>{String(r.status_label)}</Badge> },
    { key: 'seller', header: 'Seller', render: (r) => String(r.seller) },
    { key: 'recipient', header: 'Recipient', render: (r) => <>{r.recipient}<div className="hint mono">{r.recipient_phone}</div></> },
    { key: 'customer', header: 'Customer', render: (r) => (r.customer ? <>{r.customer}<div className="hint mono">{r.customer_phone}</div></> : <span className="hint">—</span>) },
    { key: 'dest', header: 'Destination', render: (r) => String(r.destination) },
    { key: 'attempts', header: 'Attempts', numeric: true, render: (r) => <Badge tone={Number(r.attempts) > 1 ? 'bad' : 'warn'}>{r.attempts}</Badge> },
    { key: 'reason', header: 'Carrier reason', render: (r) => <span className="hint">{r.reason || 'Not stated'}</span> },
    { key: 'cod', header: 'COD', numeric: true, render: (r) => (r.cod_minor === '0' ? '—' : money(String(r.cod_minor))) },
    ...(editable ? [{
      key: 'actions', header: '', width: 230,
      render: (r: Record<string, string | number>) => (
        <RowActions>
          <button className="btn sm primary" onClick={() => setActing({ row: r, action: 'REATTEMPT' })}>Redeliver</button>
          <button className="btn sm" onClick={() => setActing({ row: r, action: 'RETURN' })}>Return</button>
          <button className="btn sm danger" onClick={() => setActing({ row: r, action: 'CANCEL' })}>Cancel</button>
        </RowActions>
      ),
    }] : []),
  ];
  const copy: Record<string, { title: string; body: string }> = {
    REATTEMPT: { title: 'Arrange another delivery attempt?', body: 'The parcel goes back out for delivery. Say what changed — a corrected phone number, a new time window — so the rider does not fail the same way.' },
    RETURN: { title: 'Send it back to the seller?', body: 'A return is opened and the return fee applies unless the carrier is at fault. The seller sees this immediately.' },
    CANCEL: { title: 'Cancel the shipment?', body: 'The parcel is written off in transit. Use only when it is lost or destroyed — otherwise return it.' },
  };
  return (
    <>
    {actionError ? <div style={{ padding: '0 28px 12px' }}><ErrorNote error={actionError} /></div> : null}
    <DataPage
      title="Failed deliveries"
      description="Attempted and failed parcels. An attempted delivery is still recoverable and is where intervention costs least — once it is failed, the return leg is already committed."
      endpoint="/v1/admin/failed-deliveries" columns={columns} rowKey={(r) => String(r.tracking_number)} refreshKey={refresh} exportName="failed-deliveries" exportDateLabel="date of the last update"
      filters={[{ key: 'status', label: 'Attempted and failed', options: [{ value: 'DELIVERY_ATTEMPTED', label: 'Attempted only' }, { value: 'FAILED', label: 'Failed only' }] }]}
      emptyTitle="Nothing failing" emptyHint="Every parcel is either moving or delivered."
    />
    <Confirm
      open={Boolean(acting)} danger={acting?.action === 'CANCEL'} requireReason
      confirmWord={acting?.action === 'CANCEL' ? 'CANCEL' : undefined}
      title={copy[acting?.action ?? 'REATTEMPT']!.title}
      body={<>{acting?.row.tracking_number} · {acting?.row.recipient}. {copy[acting?.action ?? 'REATTEMPT']!.body}</>}
      onCancel={() => setActing(null)}
      onConfirm={async (reason) => {
        const { row, action } = acting!; setActing(null); setActionError(null);
        try { await api(`/v1/admin/failed-deliveries/${row.tracking_number}/resolve`, { method: 'POST', body: { action, note: reason } }); setRefresh((n) => n + 1); }
        catch (e) { setActionError(e); }
      }}
    />
    </>
  );
}

// ═══ Returns ════════════════════════════════════════════════════════════

export function Returns() {
  const columns: Column<Record<string, string | boolean>>[] = [
    { key: 'tn', header: 'Tracking number', render: (r) => <Link className="mono" to={`/admin/shipments/${r.tracking_number}`}>{String(r.tracking_number)}</Link> },
    { key: 'seller', header: 'Seller', render: (r) => String(r.seller) },
    { key: 'recipient', header: 'Recipient', render: (r) => String(r.recipient) },
    { key: 'origin', header: 'Origin', render: (r) => <span className="hint">{human(String(r.origin))}</span> },
    { key: 'reason', header: 'Reason', render: (r) => String(r.reason || '—') },
    { key: 'fee', header: 'Return fee', numeric: true, render: (r) => (r.fee_waived ? <Badge tone="go">waived</Badge> : money(String(r.fee_minor))) },
    { key: 'fault', header: 'Fault', render: (r) => (r.carrier_at_fault ? <Badge tone="info">carrier</Badge> : <Badge>seller</Badge>) },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'RECEIVED' ? 'go' : r.status === 'REJECTED' ? 'bad' : 'warn'}>{human(String(r.status))}</Badge> },
  ];
  return (
    <DataPage
      title="Returns"
      description="Parcels coming back. Where the carrier is at fault the return fee is waived and a claim is raised against them instead of charging the seller."
      endpoint="/v1/admin/returns"
      columns={columns}
      rowKey={(r) => String(r.id)}
      filters={[{ key: 'status', label: 'All statuses', options: ['REQUESTED', 'ACCEPTED', 'RETURNING', 'RECEIVED', 'REJECTED', 'CANCELLED'].map((v) => ({ value: v, label: human(v) })) }]}
      banner={(raw) => {
        const summary = (raw.summary as { status: string; count: number }[]) ?? [];
        if (!summary.length) return null;
        return (
          <div className="grid g4" style={{ marginBottom: 14 }}>
            {summary.map((s) => (
              <div className="stat" key={s.status}>
                <div className="k">{human(s.status)}</div>
                <div className="v">{s.count}</div>
              </div>
            ))}
          </div>
        );
      }}
      emptyTitle="No returns"
      emptyHint="Nothing has come back."
    />
  );
}

// ═══ Seller applications ════════════════════════════════════════════════

export function SellerApplications() {
  const columns: Column<Record<string, string | number>>[] = [
    { key: 'biz', header: 'Business', render: (r) => <><strong>{r.business_name}</strong><div className="hint">{r.owner_name}</div></> },
    { key: 'contact', header: 'Contact', render: (r) => <><span className="mono" style={{ fontSize: 12 }}>{r.phone}</span><div className="hint">{r.email}</div></> },
    { key: 'address', header: 'Pickup address', render: (r) => <span className="hint">{r.address ?? 'Not provided'}</span> },
    { key: 'reg', header: 'Registration', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{r.registration_no || r.nic || '—'}</span> },
    { key: 'bank', header: 'Bank', render: (r) => <span className="hint">{r.bank ?? 'Not provided'}</span> },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'PENDING' ? 'warn' : 'bad'}>{human(String(r.status))}</Badge> },
    { key: 'action', header: '', render: (r) => <Link className="btn sm primary" to={`/admin/sellers/${r.id}`}>Review</Link> },
  ];
  return (
    <DataPage
      title="Seller applications"
      description="Businesses waiting on a decision. Review opens the seller with their documents and bank details; approve there and pick the pricing plan at the same time."
      endpoint="/v1/admin/seller-applications"
      columns={columns}
      rowKey={(r) => String(r.id)}
      filters={[{ key: 'status', label: 'Pending and rejected', options: [{ value: 'PENDING', label: 'Pending only' }, { value: 'REJECTED', label: 'Rejected' }] }]}
      emptyTitle="No applications waiting"
      emptyHint="New registrations from the public site land here."
    />
  );
}

// ═══ Branches and staff ═════════════════════════════════════════════════

export function Branches() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState<Record<string, string | number | boolean> | null>(null);
  const cities = useOptions<{ id: number; name: string; district: string | null }>('/v1/public/cities',
    (c) => ({ value: String(c.id), label: c.district && c.district !== c.name ? `${c.name} — ${c.district}` : c.name }));
  const columns: Column<Record<string, string | number | boolean>>[] = [
    { key: 'name', header: 'Branch', render: (r) => <><strong>{r.name}</strong>{r.code ? <div className="hint mono">{r.code}</div> : null}</> },
    { key: 'seller', header: 'Seller', render: (r) => String(r.seller) },
    { key: 'loc', header: 'Location', render: (r) => <span className="hint">{r.location ?? '—'}</span> },
    { key: 'phone', header: 'Phone', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{r.phone || '—'}</span> },
    { key: 'orders', header: 'Orders', numeric: true, render: (r) => r.orders },
    { key: 'staff', header: 'Staff', numeric: true, render: (r) => r.staff },
    { key: 'pickups', header: 'Pickups', numeric: true, render: (r) => r.pickups },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.is_active ? 'go' : ''}>{r.is_active ? 'active' : 'inactive'}</Badge> },
    ...(can('branch.manage') ? [{
      key: 'a', header: '', width: 150,
      render: (r: Record<string, string | number | boolean>) => (
        <RowActions>
          <button className="btn sm" onClick={() => setEditing(r)}>Edit</button>
          <button className={`btn sm ${r.is_active ? 'danger' : ''}`} onClick={async () => {
            await api(`/v1/admin/branches/${r.id}`, { method: 'PATCH', body: { isActive: !r.is_active } });
            setRefresh((n) => n + 1);
          }}>{r.is_active ? 'Disable' : 'Enable'}</button>
        </RowActions>
      ),
    }] : []),
  ];
  return (
    <>
    <DataPage
      title="Seller branches"
      description="Every dispatch point across all sellers. A branch owns its own pickup address, contact and staff."
      endpoint="/v1/admin/branches"
      columns={columns}
      rowKey={(r) => String(r.id)}
      searchPlaceholder="Branch name" refreshKey={refresh}
      emptyTitle="No branches"
      emptyHint="Branches are created when a seller registers, or from a seller's detail page."
    />
    <FormModal
      open={Boolean(editing)}
      title={`Edit ${editing?.name ?? 'branch'}`}
      fields={[
        { name: 'name', label: 'Branch name', required: true, half: true },
        { name: 'code', label: 'Code', half: true },
        { name: 'line1', label: 'Pickup address', required: true, hint: 'Also the pickup point couriers collect from.' },
        { name: 'cityId', label: 'City', type: 'select', required: true, options: cities },
        { name: 'postalCode', label: 'Postal code', half: true },
        { name: 'phone', label: 'Phone', half: true },
      ]}
      initial={editing ? { name: editing.name, code: editing.code, phone: editing.phone, line1: editing.line1, cityId: editing.city_id != null ? String(editing.city_id) : '', postalCode: editing.postal_code } : undefined}
      endpoint={`/v1/admin/branches/${editing?.id}`} method="PATCH"
      transform={(v) => ({
        name: v.name, code: v.code || undefined, phone: v.phone || undefined,
        line1: v.line1, cityId: Number(v.cityId), postalCode: v.postalCode ?? '',
      })}
      onClose={() => setEditing(null)} onSaved={() => setRefresh((n) => n + 1)}
    />
    </>
  );
}

export function SellerStaff() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [inviting, setInviting] = useState(false);
  const branches = useOptions<{ id: number; name: string; seller: string }>('/v1/admin/branches?per_page=200',
    (b) => ({ value: String(b.id), label: `${b.seller} · ${b.name}` }));
  const columns: Column<Record<string, string | boolean>>[] = [
    { key: 'name', header: 'Name', render: (r) => <><strong>{r.name}</strong><div className="hint">{r.email}</div></> },
    { key: 'seller', header: 'Seller', render: (r) => String(r.seller) },
    { key: 'branch', header: 'Branch', render: (r) => String(r.branch) },
    { key: 'phone', header: 'Phone', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{r.phone || '—'}</span> },
    { key: 'last', header: 'Last login', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(String(r.last_login_at))}</span> },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.is_active && r.status === 'ACTIVE' ? 'go' : 'bad'}>{r.is_active ? String(r.status).toLowerCase() : 'disabled'}</Badge> },
    ...(can('staff.manage') ? [{
      key: 'a', header: '', width: 100,
      render: (r: Record<string, string | boolean>) => (
        <RowActions>
          <button className={`btn sm ${r.is_active ? 'danger' : ''}`} onClick={async () => {
            await api(`/v1/admin/seller-staff/${r.id}`, { method: 'PATCH', body: { isActive: !r.is_active } });
            setRefresh((n) => n + 1);
          }}>{r.is_active ? 'Disable' : 'Enable'}</button>
        </RowActions>
      ),
    }] : []),
  ];
  return (
    <>
    <DataPage
      title="Seller staff"
      description="People with access to a seller account. Each is bound to one branch and sees only that branch's parcels."
      endpoint="/v1/admin/seller-staff"
      columns={columns}
      rowKey={(r) => String(r.id)}
      searchPlaceholder="Staff name" refreshKey={refresh}
      actions={can('seller.impersonate') ? <button className="btn primary" onClick={() => setInviting(true)}>Invite staff</button> : null}
      emptyTitle="No staff accounts"
      emptyHint="Invite a person to a seller's branch."
    />
    <FormModal
      open={inviting}
      title="Invite staff member"
      description="Bound to one branch. A branch manager sees everything at that branch; staff can create orders and print labels only."
      fields={[
        { name: 'branchId', label: 'Branch', type: 'select', required: true, options: branches },
        { name: 'roleSlug', label: 'Role', type: 'select', required: true, options: [
          { value: 'seller_staff', label: 'Staff — create orders, print labels' },
          { value: 'branch_manager', label: 'Branch manager — full branch access' },
        ] },
        { name: 'name', label: 'Full name', required: true, half: true },
        { name: 'phone', label: 'Phone', half: true },
        { name: 'email', label: 'Email', required: true },
        { name: 'password', label: 'Temporary password', type: 'password', required: true, hint: 'At least 10 characters. Tell them to change it.' },
      ]}
      initial={{ roleSlug: 'seller_staff' }}
      endpoint="/v1/admin/seller-staff"
      transform={(v) => ({ branchId: Number(v.branchId), roleSlug: v.roleSlug, name: v.name, phone: v.phone || undefined, email: v.email, password: v.password })}
      onClose={() => setInviting(false)} onSaved={() => setRefresh((n) => n + 1)}
    />
    </>
  );
}
