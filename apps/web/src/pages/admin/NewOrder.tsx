import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { Page } from '../../components/Shell';
import { ErrorNote, Spinner } from '../../components/ui';
import { OrderForm, type Branch } from '../../components/OrderForm';

interface SellerRow { id: number; business_name: string; status: string }

/** Book on behalf of a seller — phone orders, support corrections, onboarding demos. */
export default function AdminNewOrder() {
  const navigate = useNavigate();
  const [sellers, setSellers] = useState<SellerRow[]>([]);
  const [sellerId, setSellerId] = useState<number | ''>('');
  const [branches, setBranches] = useState<Branch[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api<{ data: SellerRow[] }>('/v1/admin/sellers?per_page=200&status=APPROVED')
      .then((r) => setSellers(r.data)).catch(setError);
  }, []);
  useEffect(() => {
    if (sellerId === '') { setBranches(null); return; }
    setBranches(null);
    api<{ branches: { id: number; name: string; is_active: boolean }[] }>(`/v1/admin/sellers/${sellerId}`)
      .then((s) => setBranches(s.branches.filter((b) => b.is_active).map((b) => ({ id: b.id, name: b.name }))))
      .catch(setError);
  }, [sellerId]);

  const picker = (
    <div className="card" style={{ borderColor: 'var(--amber)' }}>
      <h3>Booking on behalf of</h3>
      <label className="f" style={{ marginBottom: 0 }}><span>Seller</span>
        <select value={sellerId} onChange={(e) => setSellerId(e.target.value ? Number(e.target.value) : '')} autoFocus>
          <option value="">Choose a seller…</option>
          {sellers.map((s) => <option key={s.id} value={s.id}>{s.business_name}</option>)}
        </select>
      </label>
      <p className="hint" style={{ marginTop: 8 }}>
        Priced on their plan, charged to their account and shown in their portal exactly as if they had booked it. The order is marked as booked by platform staff.
      </p>
    </div>
  );

  return (
    <Page title="New shipment" crumb={[{ label: 'Shipments', to: '/admin/shipments' }, { label: 'New' }]}
      description="Book a delivery for a seller who phoned it in or cannot reach their portal.">
      {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}
      {sellerId === '' ? (
        <div className="order-layout"><div className="stack">{picker}</div></div>
      ) : branches === null ? <Spinner /> : branches.length === 0 ? (
        <div className="order-layout"><div className="stack">{picker}
          <div className="note warn"><strong>This seller has no active branch.</strong> Add one on their detail page before booking.</div>
        </div></div>
      ) : (
        <OrderForm key={sellerId}
          quoteEndpoint="/v1/admin/quotes" orderEndpoint="/v1/admin/orders"
          customersEndpoint={`/v1/admin/customers?sellerId=${sellerId}`} receiptBase="/v1/admin/shipments"
          accountEndpoint={`/v1/admin/sellers/${sellerId}/account`} branches={branches}
          extraBody={{ sellerId }} before={picker}
          onCreated={(tn) => navigate(`/admin/shipments/${tn}`)}
        />
      )}
    </Page>
  );
}
