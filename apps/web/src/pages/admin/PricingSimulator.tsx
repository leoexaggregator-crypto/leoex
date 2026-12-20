import { useState, type FormEvent } from 'react';
import { api, money } from '../../api';
import { useResource } from '../../components/DataPage';
import { toMinor, useOptions } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

interface Result {
  weight_slab: string | null; service: string; considered: number; matched: number;
  trace: { rule_id: string; specificity: number; base_minor: string; matched: boolean; winner: boolean; dimensions: { seller: string | null; plan: string | null; service: string | null; zone: string | null; weight_slab: string | null } }[];
  winner: { rule_id: string; base_minor: string; per_unit_minor: string; unit_grams: number; specificity: number } | null;
}

/** "Why that price?" — every candidate rule and why it won or lost. */
export function PricingSimulator() {
  const services = useOptions<{ id: number; courier: string; name: string }>('/v1/admin/carrier-services?per_page=200', (s) => ({ value: String(s.id), label: `${s.courier} · ${s.name}` }));
  const zones = useResource<{ platform_zones: { id: number; code: string; name: string }[] }>('/v1/admin/geo/zones');
  const sellers = useOptions<{ id: number; business_name: string }>('/v1/admin/sellers?per_page=200', (s) => ({ value: String(s.id), label: s.business_name }));
  const plans = useOptions<{ id: number; name: string }>('/v1/admin/pricing/plans', (p) => ({ value: String(p.id), label: p.name }));
  const [form, setForm] = useState({ courierServiceId: '', zoneId: '', weightKg: '1', sellerId: '', planId: '', cod: '' });
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const run = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const grams = Math.round(Number(form.weightKg || '0') * 1000);
      setResult(await api<Result>('/v1/admin/pricing/simulate', {
        method: 'POST',
        body: {
          courierServiceId: Number(form.courierServiceId),
          zoneId: form.zoneId ? Number(form.zoneId) : undefined,
          weightGrams: grams > 0 ? grams : 1,
          sellerId: form.sellerId ? Number(form.sellerId) : undefined,
          planId: form.planId ? Number(form.planId) : undefined,
          codAmountMinor: form.cod ? toMinor(form.cod) : undefined,
        },
      }));
    } catch (err) { setError(err); setResult(null); } finally { setBusy(false); }
  };

  return (
    <Page title="Pricing simulator" description="Ask the rate engine what it would pick for a route, before a seller does. Every candidate rule is listed with why it won or lost, so a wrong price is traceable to the rule that produced it.">
      <form className="card" onSubmit={run} style={{ marginBottom: 14 }}>
        <div className="grid g3">
          <label>Service<select required value={form.courierServiceId} onChange={set('courierServiceId')}><option value="">Choose…</option>{services.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label>Destination zone<select value={form.zoneId} onChange={set('zoneId')}><option value="">Any / unmapped</option>{(zones.data?.platform_zones ?? []).map((z) => <option key={z.id} value={z.id}>{z.code} · {z.name}</option>)}</select></label>
          <label>Weight (kg)<input inputMode="decimal" value={form.weightKg} onChange={set('weightKg')} /></label>
          <label>Seller<select value={form.sellerId} onChange={set('sellerId')}><option value="">Any seller</option>{sellers.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label>Plan<select value={form.planId} onChange={set('planId')}><option value="">Any plan</option>{plans.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
          <label>COD amount (Rs.)<input inputMode="decimal" value={form.cod} onChange={set('cod')} placeholder="0" /></label>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn primary" disabled={busy || !form.courierServiceId}>{busy ? 'Simulating…' : 'Simulate'}</button>
          {busy ? <Spinner /> : null}
        </div>
      </form>

      {error ? <ErrorNote error={error} /> : null}
      {result ? (
        <>
          <div className="grid g3" style={{ marginBottom: 14 }}>
            <div className="card"><h3>Winner</h3>
              {result.winner ? (
                <dl className="kv">
                  <dt>Rule</dt><dd className="mono">#{result.winner.rule_id}</dd>
                  <dt>Base</dt><dd><strong>{money(result.winner.base_minor)}</strong></dd>
                  <dt>Extra</dt><dd>{money(result.winner.per_unit_minor)} per {result.winner.unit_grams / 1000} kg</dd>
                  <dt>Specificity</dt><dd><Badge tone="info">{result.winner.specificity}</Badge></dd>
                </dl>
              ) : <div className="note bad"><strong>No rate.</strong>No published rule matches — this route is unquotable for the service.</div>}
            </div>
            <div className="card"><h3>Context</h3>
              <dl className="kv">
                <dt>Service</dt><dd>{result.service}</dd>
                <dt>Weight slab</dt><dd>{result.weight_slab ?? <span className="hint">none covers this weight</span>}</dd>
                <dt>Considered</dt><dd>{result.considered} rules, {result.matched} matched</dd>
              </dl>
            </div>
          </div>
          <div className="tablewrap">
            <table>
              <thead><tr><th>Rule</th><th>Seller</th><th>Plan</th><th>Service</th><th>Zone</th><th>Weight</th><th style={{ textAlign: 'right' }}>Base</th><th style={{ textAlign: 'right' }}>Specificity</th><th>Outcome</th></tr></thead>
              <tbody>
                {result.trace.map((r) => (
                  <tr key={r.rule_id} style={{ opacity: r.matched ? 1 : 0.55 }}>
                    <td className="mono">#{r.rule_id}</td>
                    <td>{r.dimensions.seller ?? <span className="hint">any</span>}</td>
                    <td>{r.dimensions.plan ?? <span className="hint">any</span>}</td>
                    <td>{r.dimensions.service ?? <span className="hint">any</span>}</td>
                    <td>{r.dimensions.zone ?? <span className="hint">any</span>}</td>
                    <td>{r.dimensions.weight_slab ?? <span className="hint">any</span>}</td>
                    <td className="num">{money(r.base_minor)}</td>
                    <td className="num">{r.specificity}</td>
                    <td>{r.winner ? <Badge tone="go">winner</Badge> : r.matched ? <Badge tone="info">matched, outranked</Badge> : <Badge>did not match</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </Page>
  );
}
