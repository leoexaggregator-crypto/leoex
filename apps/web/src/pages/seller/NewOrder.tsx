import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { Page } from '../../components/Shell';
import { ErrorNote } from '../../components/ui';
import { OrderForm, type Branch } from '../../components/OrderForm';

export default function NewOrder() {
  const navigate = useNavigate();
  const [branches, setBranches] = useState<Branch[]>([]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api<Branch[]>('/v1/seller/branches').then(setBranches).catch(setError); }, []);

  return (
    <Page title="New delivery" description="Prices update the moment the parcel changes — confirm only when the summary on the right is what you want.">
      {error ? <ErrorNote error={error} /> : null}
      <OrderForm
        quoteEndpoint="/v1/seller/quotes" orderEndpoint="/v1/seller/orders"
        customersEndpoint="/v1/seller/customers" receiptBase="/v1/seller/shipments"
        accountEndpoint="/v1/seller/account" branches={branches}
        onCreated={(tn) => navigate(`/seller/shipments/${tn}?created=1`)}
      />
    </Page>
  );
}
