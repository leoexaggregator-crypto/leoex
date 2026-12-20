import { useCallback, useState } from 'react';
import { api, money } from '../../api';
import { useAuth } from '../../auth';
import { Column, DataPage, useResource } from '../../components/DataPage';
import { FormModal, RowActions, useOptions, type FieldDef } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';
import { human } from '../../components/human';

const MODES = [
  { value: 'FLAT', label: 'Flat amount' },
  { value: 'PERCENT', label: 'Percentage' },
  { value: 'HYBRID', label: 'Percentage, minimum flat' },
];

const CYCLES = ['DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'ON_DEMAND', 'THRESHOLD']
  .map((v) => ({ value: v, label: human(v) }));

const describe = (mode: string, flat: string, bp: number): string => {
  const pct = `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2)}%`;
  if (mode === 'FLAT') return money(flat);
  if (mode === 'PERCENT') return pct;
  if (mode === 'HYBRID') return `${pct}, min ${money(flat)}`;
  return 'banded';
};

/** Shared mode/value fields — the shape is identical for margins and fees. */
const modeFields = (): FieldDef[] => [
  { name: 'mode', label: 'How is it calculated?', type: 'select', required: true, options: MODES },
  {
    name: 'percentBp', label: 'Percentage', type: 'number', half: true,
    hint: 'In basis points: 2000 = 20%, 150 = 1.5%',
    showIf: (v) => v.mode === 'PERCENT' || v.mode === 'HYBRID',
  },
  {
    name: 'flatMinor', label: 'Flat amount (Rs.)', type: 'money', half: true,
    hint: 'The fixed part. For hybrid this is the minimum.',
    showIf: (v) => v.mode === 'FLAT' || v.mode === 'HYBRID',
  },
  { name: 'minMinor', label: 'Floor (Rs.)', type: 'money', half: true, hint: 'Optional — never charge less than this' },
  { name: 'maxMinor', label: 'Cap (Rs.)', type: 'money', half: true, hint: 'Optional — never charge more than this' },
];

// ═══ Pricing plans ══════════════════════════════════════════════════════

interface Plan {
  id: number; code: string; name: string; is_default: boolean; is_active: boolean;
  settlement_cycle: string; max_seller_margin_minor: string | null; spread_seller_share_bp: number; sellers: number;
  margins: { party: string; mode: string; flat_minor: string; percent_bp: number }[];
  fees: { fee_type: string; mode: string; flat_minor: string; percent_bp: number }[];
}

export function PricingPlans() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Plan[]>('/v1/admin/pricing/plans');
  const [modal, setModal] = useState<{ kind: 'create' | 'edit' | 'duplicate'; plan?: Plan } | null>(null);

  if (error) return <Page title="Pricing plans"><ErrorNote error={error} /></Page>;

  const editable = can('pricing_plan.manage');

  const planFields: FieldDef[] = [
    { name: 'code', label: 'Code', required: true, half: true, placeholder: 'PREMIUM', hint: 'Short, uppercase, permanent' },
    { name: 'name', label: 'Display name', required: true, half: true, placeholder: 'Premium' },
    { name: 'description', label: 'Description', type: 'textarea' },
    { name: 'maxSellerMarginMinor', label: 'Seller margin cap (Rs.)', type: 'money', half: true,
      hint: 'Caps the seller\'s own uplift only — leave empty for uncapped' },
    { name: 'spreadSellerSharePct', label: 'Seller share of margin (%)', type: 'number', half: true,
      hint: 'Of (sell price − carrier cost) on price-list rate cells: 50 = half to the seller, half to the platform' },
    { name: 'settlementCycle', label: 'Settlement cycle', type: 'select', half: true, options: CYCLES },
    { name: 'isActive', label: 'Active', type: 'checkbox' },
    { name: 'isDefault', label: 'Make this the default plan for new sellers', type: 'checkbox' },
  ];

  return (
    <Page title="Pricing plans" description={<>A plan bundles default margins, fees and a settlement cycle. Editing one affects future
        quotes only — a confirmed quote is frozen onto its shipment and can never change.</>} actions={
      editable ? <button className="btn primary" onClick={() => setModal({ kind: 'create' })}>New plan</button> : null
    }>

      {!data ? <Spinner /> : (
        <div className="grid g2">
          {data.map((p) => (
            <div className="card" key={p.id}>
              <div className="spread" style={{ marginBottom: 10 }}>
                <div className="row" style={{ gap: 8 }}>
                  <strong style={{ fontSize: 15 }}>{p.name}</strong>
                  {p.is_default ? <Badge tone="go">default</Badge> : null}
                  {!p.is_active ? <Badge tone="bad">inactive</Badge> : null}
                </div>
                <span className="hint mono">{p.sellers} seller{p.sellers === 1 ? '' : 's'}</span>
              </div>
              <dl className="kv">
                <dt>Code</dt><dd className="mono">{p.code}</dd>
                <dt>Settlement</dt><dd>{human(p.settlement_cycle)}</dd>
                <dt>Margin share</dt>
                <dd>{p.spread_seller_share_bp > 0 ? <>seller {p.spread_seller_share_bp / 100}% · platform {100 - p.spread_seller_share_bp / 100}%</> : 'platform keeps all'}</dd>
                <dt>Seller margin cap</dt>
                <dd>{p.max_seller_margin_minor ? money(p.max_seller_margin_minor) : 'uncapped'}</dd>
                {p.margins.map((m, i) => (
                  <div key={`m${i}`} style={{ display: 'contents' }}>
                    <dt>{human(m.party)} margin</dt>
                    <dd>{describe(m.mode, m.flat_minor, m.percent_bp)}</dd>
                  </div>
                ))}
                {p.fees.map((f, i) => (
                  <div key={`f${i}`} style={{ display: 'contents' }}>
                    <dt>{human(f.fee_type)} fee</dt>
                    <dd>{describe(f.mode, f.flat_minor, f.percent_bp)}</dd>
                  </div>
                ))}
              </dl>
              {editable ? (
                <div className="row" style={{ marginTop: 12 }}>
                  <button className="btn sm" onClick={() => setModal({ kind: 'edit', plan: p })}>Edit</button>
                  <button className="btn sm" onClick={() => setModal({ kind: 'duplicate', plan: p })}>Duplicate</button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}

      <FormModal
        open={modal?.kind === 'create'}
        title="New pricing plan"
        description="Created without margins or fees. Add those next, or duplicate an existing plan instead to carry its rules across."
        fields={planFields}
        endpoint="/v1/admin/pricing/plans"
        transform={planPayload}
        onClose={() => setModal(null)} onSaved={reload}
      />
      <FormModal
        open={modal?.kind === 'edit'}
        title={`Edit ${modal?.plan?.name ?? ''}`}
        fields={planFields.filter((f) => f.name !== 'code')}
        initial={modal?.plan ? {
          name: modal.plan.name,
          maxSellerMarginMinor: modal.plan.max_seller_margin_minor,
          spreadSellerSharePct: modal.plan.spread_seller_share_bp / 100,
          settlementCycle: modal.plan.settlement_cycle,
          isActive: modal.plan.is_active, isDefault: modal.plan.is_default,
        } : undefined}
        endpoint={`/v1/admin/pricing/plans/${modal?.plan?.id}`}
        method="PATCH"
        transform={planPayload}
        onClose={() => setModal(null)} onSaved={reload}
      />
      <FormModal
        open={modal?.kind === 'duplicate'}
        title={`Duplicate ${modal?.plan?.name ?? ''}`}
        description="Copies every margin and fee rule. The copy is created inactive so you can review the rates before anyone is put on it."
        fields={[
          { name: 'code', label: 'New code', required: true, half: true, placeholder: 'PREMIUM_V2' },
          { name: 'name', label: 'New name', required: true, half: true },
        ]}
        endpoint={`/v1/admin/pricing/plans/${modal?.plan?.id}/duplicate`}
        onClose={() => setModal(null)} onSaved={reload}
      />
    </Page>
  );
}

// ═══ Margins ════════════════════════════════════════════════════════════

function MarginPage({ party, title, description }: { party: 'PLATFORM' | 'SELLER'; title: string; description: string }) {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [modal, setModal] = useState<{ kind: 'create' | 'edit'; row?: Record<string, string> } | null>(null);
  const [removing, setRemoving] = useState<Record<string, string> | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);

  const plans = useOptions<{ id: number; name: string }>('/v1/admin/pricing/plans', (p) => ({ value: String(p.id), label: p.name }));
  const sellers = useOptions<{ id: number; business_name: string }>('/v1/admin/sellers?per_page=200', (s) => ({ value: String(s.id), label: s.business_name }));
  const couriers = useOptions<{ id: number; name: string }>('/v1/admin/couriers', (c) => ({ value: String(c.id), label: c.name }));
  const countries = useOptions<{ id: number; name: string; iso2: string }>('/v1/admin/geo/countries', (c) => ({ value: String(c.id), label: `${c.name} (${c.iso2})` }));
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const editable = can('pricing_rule.write');

  const fields: FieldDef[] = [
    { name: 'planId', label: 'Applies to plan', type: 'select', half: true, options: plans, placeholder: 'Any plan' },
    { name: 'sellerId', label: 'Or one seller', type: 'select', half: true, options: sellers, placeholder: 'Any seller',
      hint: 'A seller rule beats any plan rule' },
    ...(party === 'PLATFORM' ? [
      { name: 'courierId', label: 'Carrier', type: 'select', half: true, options: couriers, placeholder: 'Any carrier', hint: 'e.g. a higher markup on DHL' } as FieldDef,
      { name: 'countryId', label: 'Destination country', type: 'select', half: true, options: countries, placeholder: 'Any country', hint: 'For international lanes' } as FieldDef,
    ] : []),
    ...modeFields(),
    { name: 'isActive', label: 'Active', type: 'checkbox' },
  ];

  const columns: Column<Record<string, string | number>>[] = [
    { key: 'scope', header: 'Applies to', render: (r) => (
      <>{r.seller !== 'Any' ? <strong>{String(r.seller)}</strong> : <span className="hint">any seller</span>}
        <div className="hint">{[r.plan !== 'Any' ? String(r.plan) : 'any plan', r.courier && r.courier !== 'Any' ? String(r.courier) : null, r.country && r.country !== 'Any' ? `→ ${String(r.country)}` : null].filter(Boolean).join(' · ')}</div></>
    ) },
    { key: 'mode', header: 'Mode', render: (r) => <Badge>{human(String(r.mode))}</Badge> },
    { key: 'value', header: 'Value', render: (r) => describe(String(r.mode), String(r.flat_minor), Number(r.percent_bp)) },
    { key: 'min', header: 'Floor', numeric: true, render: (r) => (r.min_minor ? money(String(r.min_minor)) : '—') },
    { key: 'max', header: 'Cap', numeric: true, render: (r) => (r.max_minor ? money(String(r.max_minor)) : '—') },
    { key: 'spec', header: 'Specificity', numeric: true, render: (r) => <Badge tone="info">{r.specificity}</Badge> },
    ...(editable ? [{
      key: 'actions', header: '', width: 140,
      render: (r: Record<string, string | number>) => (
        <RowActions>
          <button className="btn sm" onClick={() => setModal({ kind: 'edit', row: r as Record<string, string> })}>Edit</button>
          <button className="btn sm danger" onClick={() => setRemoving(r as Record<string, string>)}>Disable</button>
        </RowActions>
      ),
    }] : []),
  ];

  return (
    <>
      {actionError ? <div style={{ padding: '0 28px 12px' }}><ErrorNote error={actionError} /></div> : null}
      <DataPage
        title={title} description={description}
        endpoint={`/v1/admin/pricing/margins?party=${party}`}
        columns={columns} rowKey={(r) => String(r.id)} unpaged refreshKey={refresh}
        actions={editable ? <button className="btn primary" onClick={() => setModal({ kind: 'create' })}>New rule</button> : null}
        emptyTitle="No margin rules"
        emptyHint="Without a rule the margin is zero — every delivery would be sold at cost."
      />

      <FormModal
        open={modal?.kind === 'create'}
        title={`New ${party.toLowerCase()} margin rule`}
        description="Leave both scope fields empty for a platform-wide default. A seller-specific rule always beats a plan rule."
        fields={fields}
        endpoint="/v1/admin/pricing/margins"
        transform={(v) => ({
          party,
          mode: v.mode,
          planId: v.planId ? Number(v.planId) : undefined,
          sellerId: v.sellerId ? Number(v.sellerId) : undefined,
          courierId: v.courierId ? Number(v.courierId) : undefined,
          countryId: v.countryId ? Number(v.countryId) : undefined,
          percentBp: v.percentBp ? Number(v.percentBp) : 0,
          flatMinor: v.flatMinor ? toMinorSafe(v.flatMinor) : '0',
          minMinor: v.minMinor ? toMinorSafe(v.minMinor) : undefined,
          maxMinor: v.maxMinor ? toMinorSafe(v.maxMinor) : undefined,
          isActive: v.isActive !== 'false',
        })}
        onClose={() => setModal(null)} onSaved={bump}
      />

      <FormModal
        open={modal?.kind === 'edit'}
        title="Edit margin rule"
        fields={modeFields().concat([{ name: 'isActive', label: 'Active', type: 'checkbox' }])}
        initial={modal?.row ? {
          mode: modal.row.mode, percentBp: modal.row.percent_bp,
          flatMinor: modal.row.flat_minor, minMinor: modal.row.min_minor,
          maxMinor: modal.row.max_minor, isActive: true,
        } : undefined}
        endpoint={`/v1/admin/pricing/margins/${modal?.row?.id}`}
        method="PATCH"
        transform={(v) => ({
          mode: v.mode,
          percentBp: v.percentBp ? Number(v.percentBp) : 0,
          flatMinor: v.flatMinor ? toMinorSafe(v.flatMinor) : '0',
          minMinor: v.minMinor ? toMinorSafe(v.minMinor) : undefined,
          maxMinor: v.maxMinor ? toMinorSafe(v.maxMinor) : undefined,
          isActive: v.isActive !== 'false',
        })}
        onClose={() => setModal(null)} onSaved={bump}
      />

      <Confirm
        open={Boolean(removing)} danger
        title="Disable this margin rule?"
        body="The rule stops applying to new quotes. It is never deleted — a rule referenced by a historic charge line must stay resolvable so past prices remain explainable."
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          const id = removing?.id;
          setRemoving(null); setActionError(null);
          try { await api(`/v1/admin/pricing/margins/${id}`, { method: 'DELETE' }); bump(); }
          catch (e) { setActionError(e); }
        }}
      />
    </>
  );
}

/** Plan form → API body: percent typed by a person becomes basis points, money becomes minor units. */
function planPayload(v: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (v.code !== undefined) out.code = v.code;
  if (v.name !== undefined) out.name = v.name;
  if (v.description !== undefined && v.description !== '') out.description = v.description;
  if (v.maxSellerMarginMinor !== undefined) out.maxSellerMarginMinor = v.maxSellerMarginMinor ? toMinorSafe(v.maxSellerMarginMinor) : undefined;
  if (v.spreadSellerSharePct !== undefined) out.spreadSellerShareBp = Math.max(0, Math.min(10000, Math.round(Number(v.spreadSellerSharePct || 0) * 100)));
  if (v.settlementCycle) out.settlementCycle = v.settlementCycle;
  if (v.isActive !== undefined) out.isActive = v.isActive !== 'false' && v.isActive !== '';
  if (v.isDefault !== undefined) out.isDefault = v.isDefault === 'true' || v.isDefault === 'on';
  return out;
}

/** Local copy so this module does not import the modal's internals. */
function toMinorSafe(input: string): string {
  const cleaned = (input ?? '').trim().replace(/[^\d.-]/g, '');
  if (!cleaned || cleaned === '-') return '0';
  const negative = cleaned.startsWith('-');
  const [whole = '0', fraction = ''] = cleaned.replace('-', '').split('.');
  const minor = `${whole}${fraction.padEnd(2, '0').slice(0, 2)}`.replace(/^0+(?=\d)/, '') || '0';
  return negative ? `-${minor}` : minor;
}

export const PlatformMargins = () => (
  <MarginPage party="PLATFORM" title="Platform margins"
    description="What we add on top of carrier cost. A quote whose platform margin falls below the configured floor is refused outright rather than sold at a loss." />
);
export const SellerMargins = () => (
  <MarginPage party="SELLER" title="Seller margins"
    description="What a seller adds for their own customer, capped by their plan." />
);

// ═══ Fees ═══════════════════════════════════════════════════════════════

function FeePage({ type, title, description }: { type: string; title: string; description: string }) {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [modal, setModal] = useState<{ kind: 'create' | 'edit'; row?: Record<string, string> } | null>(null);
  const [removing, setRemoving] = useState<Record<string, string> | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const plans = useOptions<{ id: number; name: string }>('/v1/admin/pricing/plans', (p) => ({ value: String(p.id), label: p.name }));
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const editable = can('pricing_rule.write');
  const carrierCost = type === 'RETURN' || type === 'REATTEMPT';

  const columns: Column<Record<string, string | number>>[] = [
    { key: 'plan', header: 'Plan', render: (r) => String(r.plan) },
    { key: 'mode', header: 'Mode', render: (r) => <Badge>{human(String(r.mode))}</Badge> },
    { key: 'value', header: 'Value', render: (r) => describe(String(r.mode), String(r.flat_minor), Number(r.percent_bp)) },
    { key: 'min', header: 'Floor', numeric: true, render: (r) => (r.min_minor ? money(String(r.min_minor)) : '—') },
    { key: 'max', header: 'Cap', numeric: true, render: (r) => (r.max_minor ? money(String(r.max_minor)) : '—') },
    ...(carrierCost ? [{ key: 'ccost', header: 'Carrier charges us', numeric: true, render: (r: Record<string, string | number>) => (r.courier_cost_minor && r.courier_cost_minor !== '0' ? money(String(r.courier_cost_minor)) : '—') }] : []),
    ...(editable ? [{
      key: 'actions', header: '', width: 140,
      render: (r: Record<string, string | number>) => (
        <RowActions>
          <button className="btn sm" onClick={() => setModal({ kind: 'edit', row: r as Record<string, string> })}>Edit</button>
          <button className="btn sm danger" onClick={() => setRemoving(r as Record<string, string>)}>Disable</button>
        </RowActions>
      ),
    }] : []),
  ];
  const carrierField: FieldDef[] = carrierCost ? [{ name: 'courierCostMinor', label: 'Carrier charges us (Rs.)', type: 'money', half: true, hint: 'The courier\'s own charge for this event — booked as a cost so the profit on it is fee minus this' }] : [];

  return (
    <>
      {actionError ? <div style={{ padding: '0 28px 12px' }}><ErrorNote error={actionError} /></div> : null}
      <DataPage
        title={title} description={description}
        endpoint={`/v1/admin/pricing/fees?type=${type}`}
        columns={columns} rowKey={(r) => String(r.id)} unpaged refreshKey={refresh}
        actions={editable ? <button className="btn primary" onClick={() => setModal({ kind: 'create' })}>New rule</button> : null}
        emptyTitle="No fee configured" emptyHint="Without a rule this fee is not charged at all."
      />

      <FormModal
        open={modal?.kind === 'create'}
        title={`New ${type.toLowerCase()} fee rule`}
        fields={[
          { name: 'planId', label: 'Applies to plan', type: 'select', options: plans, placeholder: 'Any plan' },
          ...modeFields(),
          ...carrierField,
        ]}
        endpoint="/v1/admin/pricing/fees"
        transform={(v) => ({
          feeType: type, mode: v.mode,
          planId: v.planId ? Number(v.planId) : undefined,
          percentBp: v.percentBp ? Number(v.percentBp) : 0,
          flatMinor: v.flatMinor ? toMinorSafe(v.flatMinor) : '0',
          minMinor: v.minMinor ? toMinorSafe(v.minMinor) : undefined,
          maxMinor: v.maxMinor ? toMinorSafe(v.maxMinor) : undefined,
          courierCostMinor: v.courierCostMinor ? toMinorSafe(v.courierCostMinor) : undefined,
        })}
        onClose={() => setModal(null)} onSaved={bump}
      />
      <FormModal
        open={modal?.kind === 'edit'}
        title={`Edit ${type.toLowerCase()} fee`}
        fields={modeFields().concat(carrierField)}
        initial={modal?.row ? {
          mode: modal.row.mode, percentBp: modal.row.percent_bp,
          flatMinor: modal.row.flat_minor, minMinor: modal.row.min_minor, maxMinor: modal.row.max_minor,
          courierCostMinor: modal.row.courier_cost_minor && modal.row.courier_cost_minor !== '0' ? modal.row.courier_cost_minor : '',
        } : undefined}
        endpoint={`/v1/admin/pricing/fees/${modal?.row?.id}`}
        method="PATCH"
        transform={(v) => ({
          mode: v.mode,
          percentBp: v.percentBp ? Number(v.percentBp) : 0,
          flatMinor: v.flatMinor ? toMinorSafe(v.flatMinor) : '0',
          minMinor: v.minMinor ? toMinorSafe(v.minMinor) : undefined,
          maxMinor: v.maxMinor ? toMinorSafe(v.maxMinor) : undefined,
          courierCostMinor: v.courierCostMinor ? toMinorSafe(v.courierCostMinor) : '0',
        })}
        onClose={() => setModal(null)} onSaved={bump}
      />
      <Confirm
        open={Boolean(removing)} danger
        title="Disable this fee rule?"
        body="It stops applying to new quotes. Historic charges keep the fee they were quoted."
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          const id = removing?.id;
          setRemoving(null); setActionError(null);
          try { await api(`/v1/admin/pricing/fees/${id}`, { method: 'DELETE' }); bump(); }
          catch (e) { setActionError(e); }
        }}
      />
    </>
  );
}

export const CodFees = () => (
  <FeePage type="COD" title="COD fees"
    description="Charged to the seller for handling cash, deducted at settlement. It never inflates the price quoted at the customer's door." />
);
export const ReturnFees = () => (
  <FeePage type="RETURN" title="Return fees"
    description="Charged when a parcel comes back. Waived automatically where the carrier is at fault." />
);
export const PickupFees = () => (
  <FeePage type="PICKUP" title="Pickup fees" description="Charged for collection from the seller's branch." />
);
export const InsuranceFees = () => (
  <FeePage type="INSURANCE" title="Insurance fees" description="Optional cover, priced on the declared value of the parcel." />
);
