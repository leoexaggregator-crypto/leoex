import { Link } from 'react-router-dom';
import { money } from '../../api';
import { useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

interface Rates {
  plan: { name: string; description: string | null };
  currency: string;
  zones: { id: number; code: string; name: string; cities: number }[];
  slabs: { id: number; label: string; from_grams: number; to_grams: number }[];
  cards: { courier_id: number; courier: string; service: string; cells: { zone_id: number; weight_slab_id: number; customer_charge_minor: string | null; seller_profit_minor?: string | null; reason: string | null }[] }[];
  international: { courier_id: number; courier: string; service: string; countries: { id: number; iso2: string; name: string }[]; cells: { country_id: number; weight_slab_id: number; customer_charge_minor: string | null }[] }[];
  cod_fee: Fee | null;
  return_fee: Fee | null;
  note: string;
}
interface Fee { mode: string; flat_minor: string; percent_bp: number; min_minor: string | null; max_minor: string | null; example_on_minor: string; example_fee_minor: string }

function describe(f: Fee): string {
  const parts: string[] = [];
  if (f.mode === 'FLAT' || f.mode === 'HYBRID') parts.push(`${money(f.flat_minor)} flat`);
  if (f.mode === 'PERCENT' || f.mode === 'HYBRID') parts.push(`${(f.percent_bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`);
  if (f.mode === 'SLAB') parts.push('by amount slab');
  let text = parts.join(f.mode === 'HYBRID' ? ', whichever is higher ' : ' ');
  if (f.min_minor) text += ` · min ${money(f.min_minor)}`;
  if (f.max_minor) text += ` · max ${money(f.max_minor)}`;
  return text;
}

export default function SellerRates() {
  const { data, error } = useResource<Rates>('/v1/seller/rates');
  if (error) {
    return (
      <Page title="My rates">
        <ErrorNote error={error} />
        <p className="hint" style={{ marginTop: 10 }}>Rates appear once your account is approved and a pricing plan is assigned. <Link to="/seller/onboarding">Check your application status</Link>.</p>
      </Page>
    );
  }
  if (!data) return <Page title="My rates"><Spinner /></Page>;

  return (
    <Page title="My rates" description={<>Plan <strong>{data.plan.name}</strong>{data.plan.description ? ` — ${data.plan.description}` : ''}. {data.note}</>}>
      {data.cards.length === 0 ? (
        <div className="note warn"><strong>No carrier has a published rate card yet.</strong>Quotes will be available as soon as one is published.</div>
      ) : data.cards.map((card) => (
        <div className="card" key={card.courier_id} style={{ marginBottom: 14 }}>
          <h3>{card.courier} <span className="hint">{card.service}</span></h3>
          <p className="hint" style={{ marginTop: -6 }}>Top number: what your customer pays. <span style={{ color: 'var(--pine)', fontWeight: 600 }}>Green: your profit</span> on that parcel, paid to you when it is delivered.</p>
          <div className="tablewrap" style={{ border: 0 }}>
            <table>
              <thead>
                <tr>
                  <th>Zone</th>
                  {data.slabs.map((s) => <th key={s.id} style={{ textAlign: 'right' }}>{s.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {data.zones.map((z) => (
                  <tr key={z.id}>
                    <td><strong>{z.code}</strong><div className="hint">{z.name}{z.cities ? ` · ${z.cities} cities` : ''}</div></td>
                    {data.slabs.map((s) => {
                      const cell = card.cells.find((c) => c.zone_id === z.id && c.weight_slab_id === s.id);
                      return (
                        <td key={s.id} className="num">
                          {cell?.customer_charge_minor != null ? money(cell.customer_charge_minor) : <span className="hint" title={cell?.reason ?? ''}>—</span>}
                          {cell?.customer_charge_minor != null && cell.seller_profit_minor != null && cell.seller_profit_minor !== '0'
                            ? <div style={{ fontSize: 11.5, color: 'var(--pine)', fontWeight: 600 }}>+{money(cell.seller_profit_minor)} profit</div> : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      {data.international?.length ? (
        <>
          <h2 style={{ fontSize: 15, margin: '18px 0 10px' }}>International delivery <span className="hint">prepaid only · prices per destination country</span></h2>
          {data.international.map((card) => (
            <div className="card" key={`intl-${card.courier_id}`} style={{ marginBottom: 14 }}>
              <h3>{card.courier} <span className="hint">{card.service}</span></h3>
          <p className="hint" style={{ marginTop: -6 }}>Top number: what your customer pays. <span style={{ color: 'var(--pine)', fontWeight: 600 }}>Green: your profit</span> on that parcel, paid to you when it is delivered.</p>
              <div className="tablewrap" style={{ border: 0 }}>
                <table>
                  <thead><tr><th>Country</th>{data.slabs.map((s) => <th key={s.id} style={{ textAlign: 'right' }}>{s.label}</th>)}</tr></thead>
                  <tbody>
                    {card.countries.map((c) => (
                      <tr key={c.id}>
                        <td><strong>{c.name}</strong> <span className="mono hint">{c.iso2}</span></td>
                        {data.slabs.map((s) => {
                          const cell = card.cells.find((x) => x.country_id === c.id && x.weight_slab_id === s.id);
                          return <td key={s.id} className="num">{cell?.customer_charge_minor != null ? money(cell.customer_charge_minor) : <span className="hint">—</span>}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </>
      ) : null}

      <div className="grid g2">
        <div className="card">
          <h3>COD handling fee</h3>
          {data.cod_fee ? (
            <>
              <p style={{ fontSize: 13.5 }}>{describe(data.cod_fee)}</p>
              <p className="hint" style={{ marginTop: 6 }}>On a {money(data.cod_fee.example_on_minor)} cash-on-delivery order the fee is <strong>{money(data.cod_fee.example_fee_minor)}</strong>, deducted from your settlement.</p>
            </>
          ) : <p className="hint">No COD handling fee applies to your plan.</p>}
        </div>
        <div className="card">
          <h3>Return fee</h3>
          {data.return_fee ? (
            <>
              <p style={{ fontSize: 13.5 }}>{describe(data.return_fee)} <Badge plain>of the delivery cost</Badge></p>
              <p className="hint" style={{ marginTop: 6 }}>Charged when a parcel comes back to you after a failed delivery. Never charged when the carrier is at fault.</p>
            </>
          ) : <p className="hint">No return fee applies to your plan.</p>}
        </div>
      </div>
    </Page>
  );
}
