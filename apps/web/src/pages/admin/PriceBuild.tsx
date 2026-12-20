import { useState, type FormEvent } from 'react';
import { api, money } from '../../api';
import { toMinor, useOptions } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

interface Amount { label: string; amount_minor: string }
interface Option {
  courier_id: number; courier: string; service: string; transit_hours: [number, number];
  carrier: { lines: { type: string; description: string; amount_minor: string; rule_id: string | null }[]; total_minor: string };
  customer: { lines: Amount[]; delivery_charge_minor: string; payer: 'SENDER' | 'RECIPIENT'; rider_collects_minor: string; cod_fee_minor: string };
  split: { carrier_minor: string; leoex_minor: string; merchant_margin_minor: string; merchant_net_minor: string };
  if_returned: { billing: string; outbound_billed_to_merchant_minor: string; return_fee_minor: string; carrier_return_cost_minor: string; carrier_total_minor: string; leoex_result_minor: string; return_rule_id: string | null };
  steps: string[];
}
interface Result {
  parcel: { from_branch: string; from_city: string | null; to_city: string; to_district: string | null; platform_zone: string | null; weight_grams: number; goods_minor: string; plan: string | null };
  options: Option[];
  excluded: { courier: string; reason: string }[];
}

const BILLING: Record<string, string> = {
  FREIGHT_ONLY: 'the merchant pays the delivery company cost only',
  FULL: 'the merchant pays the whole delivery charge except their own margin',
  NONE: 'LEOEX absorbs it',
};

function Row({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: 'good' | 'bad' }) {
  return (
    <div className="spread" style={{ padding: '3px 0', fontWeight: strong ? 600 : 400 }}>
      <span>{label}</span>
      <span className="mono" style={{ color: tone === 'good' ? 'var(--pine)' : tone === 'bad' ? 'var(--rust)' : undefined }}>{value}</span>
    </div>
  );
}

/**
 * "How is this price built?" — one real parcel, every delivery company side
 * by side. Runs the same quote booking runs, so what it shows is exactly
 * what the merchant would be charged.
 */
export function PriceBuild() {
  const sellers = useOptions<{ id: number; business_name: string; status: string }>('/v1/admin/sellers?per_page=200&status=APPROVED', (s) => ({ value: String(s.id), label: s.business_name }));
  const cities = useOptions<{ id: number; name: string; district: string | null }>('/v1/public/cities',
    (c) => ({ value: String(c.id), label: c.district && c.district !== c.name ? `${c.name} — ${c.district}` : c.name }));
  const [form, setForm] = useState({ sellerId: '', destCityId: '', weightKg: '1', cod: '', payer: 'SENDER' });
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const run = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const grams = Math.round(Number(form.weightKg || '0') * 1000);
      setResult(await api<Result>('/v1/admin/pricing/explain', {
        method: 'POST',
        body: {
          sellerId: Number(form.sellerId), destCityId: Number(form.destCityId),
          weightGrams: grams > 0 ? grams : 1,
          codAmountMinor: form.cod ? Number(toMinor(form.cod)) : 0,
          deliveryPayer: form.payer,
        },
      }));
    } catch (err) { setError(err); setResult(null); } finally { setBusy(false); }
  };

  return (
    <Page title="How a price is built"
      description="Pick a shop, a destination and a weight. For every delivery company you see what they charge us, what the merchant or customer pays, who keeps what — and what happens if the parcel comes back. It uses the same calculation as a real booking.">
      <form className="card" onSubmit={run} style={{ marginBottom: 14 }}>
        <div className="grid g3">
          <label className="f"><span>Shop</span>
            <select required value={form.sellerId} onChange={set('sellerId')}><option value="">Choose…</option>{sellers.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label className="f"><span>Deliver to</span>
            <select required value={form.destCityId} onChange={set('destCityId')}><option value="">Choose a city…</option>{cities.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label className="f"><span>Weight (kg)</span><input inputMode="decimal" value={form.weightKg} onChange={set('weightKg')} /></label>
          <label className="f"><span>Goods / COD (Rs.)</span><input inputMode="decimal" value={form.cod} onChange={set('cod')} placeholder="0 for prepaid" /></label>
          <label className="f"><span>Who pays delivery</span>
            <select value={form.payer} onChange={set('payer')}>
              <option value="SENDER">Merchant pays at the counter</option>
              <option value="RECIPIENT">Customer pays the rider</option>
            </select></label>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn primary" disabled={busy || !form.sellerId || !form.destCityId}>{busy ? <Spinner /> : 'Show the price build-up'}</button>
        </div>
      </form>

      {error ? <ErrorNote error={error} /> : null}

      {result ? (
        <>
          <div className="note" style={{ marginBottom: 14 }}>
            <strong>{result.parcel.from_branch}{result.parcel.from_city ? ` (${result.parcel.from_city})` : ''} → {result.parcel.to_city}{result.parcel.to_district ? `, ${result.parcel.to_district}` : ''}</strong>
            <div className="hint" style={{ marginTop: 3 }}>
              {(result.parcel.weight_grams / 1000).toFixed(2)} kg · price zone {result.parcel.platform_zone ?? '—'} · plan {result.parcel.plan ?? '—'} · goods {money(result.parcel.goods_minor)}
            </div>
          </div>

          {result.options.length === 0 ? <div className="note warn">No delivery company can take this parcel.</div> : null}

          <div className="grid g2">
            {result.options.map((o) => (
              <div key={`${o.courier_id}-${o.service}`} className="card">
                <div className="spread" style={{ marginBottom: 10 }}>
                  <h3 style={{ margin: 0 }}>{o.courier}</h3>
                  <Badge>{o.service} · {o.transit_hours[0]}–{o.transit_hours[1]} h</Badge>
                </div>

                <div className="k hint" style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '.08em', marginTop: 4 }}>1 · What {o.courier} charges us</div>
                {o.carrier.lines.map((l, i) => <Row key={i} label={l.description || l.type} value={money(l.amount_minor)} />)}
                <Row label="Delivery company cost" value={money(o.carrier.total_minor)} strong />

                <div className="k hint" style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '.08em', marginTop: 12 }}>2 · What the {o.customer.payer === 'SENDER' ? 'merchant' : 'customer'} pays for delivery</div>
                {o.customer.lines.map((l, i) => <Row key={i} label={l.label} value={money(l.amount_minor)} />)}
                <Row label="Delivery charge" value={money(o.customer.delivery_charge_minor)} strong />
                <Row label="Rider collects from the customer" value={money(o.customer.rider_collects_minor)} />
                {o.customer.cod_fee_minor !== '0' ? <Row label="COD handling fee (from the merchant's payout)" value={money(o.customer.cod_fee_minor)} /> : null}

                <div className="k hint" style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '.08em', marginTop: 12 }}>3 · Who keeps what when it is delivered</div>
                <Row label={o.courier} value={money(o.split.carrier_minor)} />
                <Row label="LEOEX (margin + fees)" value={money(o.split.leoex_minor)} tone="good" strong />
                <Row label="Merchant margin" value={money(o.split.merchant_margin_minor)} />
                <Row label="Merchant receives in the end" value={money(o.split.merchant_net_minor)} strong />

                <div className="k hint" style={{ textTransform: 'uppercase', fontSize: 11, letterSpacing: '.08em', marginTop: 12 }}>4 · If it comes back</div>
                <Row label="Outbound billed to the merchant" value={money(o.if_returned.outbound_billed_to_merchant_minor)} />
                <Row label="Return fee" value={money(o.if_returned.return_fee_minor)} />
                <Row label={`${o.courier}: out + back`} value={money(o.if_returned.carrier_total_minor)} />
                <Row label="LEOEX result" value={money(o.if_returned.leoex_result_minor)} strong tone={o.if_returned.leoex_result_minor.startsWith('-') ? 'bad' : 'good'} />
                <div className="hint" style={{ marginTop: 4 }}>Return policy: {BILLING[o.if_returned.billing] ?? o.if_returned.billing}.</div>

                <details style={{ marginTop: 12 }}>
                  <summary className="hint">Every step the price engine took</summary>
                  <ol className="hint" style={{ margin: '6px 0 0 18px' }}>{o.steps.map((t, i) => <li key={i}>{t}</li>)}</ol>
                </details>
              </div>
            ))}
          </div>

          {result.excluded.length ? (
            <div className="card" style={{ marginTop: 14 }}>
              <h3>Delivery companies that cannot take this parcel</h3>
              {result.excluded.map((e, i) => <Row key={i} label={e.courier} value={e.reason} />)}
            </div>
          ) : null}
        </>
      ) : null}
    </Page>
  );
}
