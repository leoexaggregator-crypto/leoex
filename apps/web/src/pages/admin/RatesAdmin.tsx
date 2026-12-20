import { useCallback, useState } from 'react';
import { api, money } from '../../api';
import { useAuth } from '../../auth';
import { Column, DataPage, useResource } from '../../components/DataPage';
import { FormModal, RowActions, useOptions, type FieldDef } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Badge, Confirm, ErrorNote, Spinner } from '../../components/ui';
import { human } from '../../components/human';

const toMinorSafe = (input: string): string => {
  const cleaned = (input ?? '').trim().replace(/[^\d.]/g, '');
  if (!cleaned) return '0';
  const [whole = '0', fraction = ''] = cleaned.split('.');
  return `${whole}${fraction.padEnd(2, '0').slice(0, 2)}`.replace(/^0+(?=\d)/, '') || '0';
};

// ═══ Rate cards ═════════════════════════════════════════════════════════

interface RateCard {
  id: string; name: string; courier: string; plan: string; version: number;
  status: string; currency: string; rules: number; published_at: string | null;
}

export function RateCards() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<RateCard[]>('/v1/admin/pricing/rate-cards');
  const [creating, setCreating] = useState(false);
  const [publishing, setPublishing] = useState<RateCard | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);

  const couriers = useOptions<{ id: number; name: string }>('/v1/admin/couriers', (c) => ({ value: String(c.id), label: c.name }));
  const plans = useOptions<{ id: number; name: string }>('/v1/admin/pricing/plans', (p) => ({ value: String(p.id), label: p.name }));

  if (error) return <Page title="Rate cards"><ErrorNote error={error} /></Page>;
  const editable = can('pricing_rule.write');

  return (
    <Page title="Rate cards" description={<>Rates live on versioned cards. A card is drafted, filled with rules, then published — and
        publishing archives the previous version, so only one card per carrier and plan is ever live.</>} actions={
      editable ? <button className="btn primary" onClick={() => setCreating(true)}>New rate card</button> : null
    }>
      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}

      {!data ? <Spinner /> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Card</th><th>Carrier</th><th>Plan</th><th>Version</th><th>Rules</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {data.length === 0 ? (
                <tr><td colSpan={7} className="empty">
                  <strong style={{ display: 'block', color: 'var(--ink)' }}>No rate cards</strong>
                  A carrier with no published card cannot be quoted at all.
                </td></tr>
              ) : data.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.name}</strong></td>
                  <td>{c.courier}</td>
                  <td className="hint">{c.plan}</td>
                  <td className="num">v{c.version}</td>
                  <td className="num">{c.rules === 0 ? <Badge tone="warn">empty</Badge> : c.rules}</td>
                  <td><Badge tone={c.status === 'PUBLISHED' ? 'go' : c.status === 'DRAFT' ? 'warn' : ''}>{human(c.status)}</Badge></td>
                  <td>
                    {editable && c.status === 'DRAFT' ? (
                      <button className="btn sm primary" onClick={() => setPublishing(c)}>Publish</button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <FormModal
        open={creating}
        title="New rate card"
        description="Created as a draft. Add rules, then publish — publishing archives whatever version is currently live for that carrier and plan."
        fields={[
          { name: 'courierId', label: 'Carrier', type: 'select', required: true, options: couriers },
          { name: 'planId', label: 'Plan', type: 'select', options: plans, placeholder: 'Any plan' },
          { name: 'name', label: 'Card name', required: true, placeholder: 'Standard 2026 Q3' },
        ]}
        endpoint="/v1/admin/pricing/rate-cards"
        transform={(v) => ({
          courierId: Number(v.courierId),
          planId: v.planId ? Number(v.planId) : undefined,
          name: v.name,
        })}
        onClose={() => setCreating(false)} onSaved={reload}
      />

      <Confirm
        open={Boolean(publishing)}
        title={`Publish ${publishing?.name ?? ''}?`}
        body={`This becomes the live rate card for ${publishing?.courier ?? ''} immediately, and the current published version is archived. Shipments already quoted keep their frozen prices.`}
        confirmWord="PUBLISH"
        onCancel={() => setPublishing(null)}
        onConfirm={async () => {
          const id = publishing?.id;
          setPublishing(null); setActionError(null);
          try { await api(`/v1/admin/pricing/rate-cards/${id}/publish`, { method: 'POST' }); reload(); }
          catch (e) { setActionError(e); }
        }}
      />
    </Page>
  );
}

// ═══ Courier rates ══════════════════════════════════════════════════════

export function CourierRates() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [modal, setModal] = useState<{ kind: 'create' | 'edit'; row?: Record<string, string> } | null>(null);
  const [removing, setRemoving] = useState<Record<string, string> | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const bump = useCallback(() => setRefresh((n) => n + 1), []);

  const cards = useOptions<RateCard>('/v1/admin/pricing/rate-cards',
    (c) => ({ value: c.id, label: `${c.courier} · ${c.name} (v${c.version}, ${c.status.toLowerCase()})` }));
  const zones = useOptions<{ platform_zones: { id: number; code: string; name: string }[] }>(
    '/v1/admin/geo/zones', () => ({ value: '', label: '' }));
  const zoneOptions = useResource<{ platform_zones: { id: number; code: string; name: string }[] }>('/v1/admin/geo/zones');
  const slabs = useOptions<{ id: number; label: string }>('/v1/admin/geo/weight-slabs', (s) => ({ value: String(s.id), label: s.label }));
  const services = useOptions<{ id: number; courier: string; name: string }>('/v1/admin/carrier-services?per_page=200',
    (s) => ({ value: String(s.id), label: `${s.courier} · ${s.name}` }));
  const sellers = useOptions<{ id: number; business_name: string }>('/v1/admin/sellers?per_page=200',
    (s) => ({ value: String(s.id), label: s.business_name }));

  const editable = can('pricing_rule.write');

  const fields: FieldDef[] = [
    { name: 'rateCardId', label: 'Rate card', type: 'select', required: true, options: cards },
    { name: 'courierServiceId', label: 'Service', type: 'select', half: true, options: services, placeholder: 'Any service' },
    { name: 'zoneId', label: 'Zone', type: 'select', half: true, placeholder: 'Any zone',
      options: (zoneOptions.data?.platform_zones ?? []).map((z) => ({ value: String(z.id), label: `${z.code} · ${z.name}` })) },
    { name: 'weightSlabId', label: 'Weight slab', type: 'select', half: true, options: slabs, placeholder: 'Any weight' },
    { name: 'sellerId', label: 'Seller override', type: 'select', half: true, options: sellers, placeholder: 'All sellers',
      hint: 'Only for a negotiated rate' },
    { name: 'baseMinor', label: 'Base rate (Rs.)', type: 'money', required: true, half: true,
      hint: 'Charged for this slab' },
    { name: 'perUnitMinor', label: 'Per extra unit (Rs.)', type: 'money', half: true,
      hint: 'Charged for each unit above the slab' },
    { name: 'unitGrams', label: 'Unit size (grams)', type: 'number', half: true, placeholder: '1000' },
    { name: 'fuelSurchargeBp', label: 'Fuel surcharge', type: 'number', half: true,
      hint: 'Basis points: 500 = 5%' },
  ];

  const columns: Column<Record<string, string | number>>[] = [
    { key: 'courier', header: 'Carrier', render: (r) => <><strong>{String(r.courier)}</strong><div className="hint">{String(r.rate_card)}</div></> },
    { key: 'scope', header: 'Applies to', render: (r) => (
      <span className="hint">
        {[r.seller !== 'Any' ? `seller ${r.seller}` : null, r.plan !== 'Any' ? String(r.plan) : null,
          r.service !== 'Any' ? String(r.service) : null].filter(Boolean).join(' · ') || 'any seller and plan'}
      </span>
    ) },
    { key: 'zone', header: 'Zone', render: (r) => String(r.zone) },
    { key: 'slab', header: 'Weight', render: (r) => String(r.weight_slab) },
    { key: 'base', header: 'Base', numeric: true, render: (r) => money(String(r.base_minor)) },
    { key: 'unit', header: 'Per extra', numeric: true, render: (r) => `${money(String(r.per_unit_minor))}/${Number(r.unit_grams) / 1000}kg` },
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
        title="Courier rates"
        description="What each carrier charges us, by zone and weight. Specificity decides which rule wins — it is computed from the dimensions you pin down, never supplied by the form, so a mistake cannot outrank a negotiated seller rate."
        endpoint="/v1/admin/pricing/rates"
        columns={columns} rowKey={(r) => String(r.id)} refreshKey={refresh}
        actions={editable ? <button className="btn primary" onClick={() => setModal({ kind: 'create' })}>New rate rule</button> : null}
        emptyTitle="No rate rules" emptyHint="Create a rate card first, then add rules to it."
      />

      <FormModal
        open={modal?.kind === 'create'}
        title="New rate rule"
        description="Leave a dimension empty to make it a wildcard. The more you pin down, the higher the specificity and the more decisively it wins."
        fields={fields}
        endpoint="/v1/admin/pricing/rates"
        transform={(v) => ({
          rateCardId: v.rateCardId,
          courierServiceId: v.courierServiceId ? Number(v.courierServiceId) : undefined,
          zoneId: v.zoneId ? Number(v.zoneId) : undefined,
          weightSlabId: v.weightSlabId ? Number(v.weightSlabId) : undefined,
          sellerId: v.sellerId ? Number(v.sellerId) : undefined,
          baseMinor: toMinorSafe(v.baseMinor),
          perUnitMinor: v.perUnitMinor ? toMinorSafe(v.perUnitMinor) : '0',
          unitGrams: v.unitGrams ? Number(v.unitGrams) : 1000,
          fuelSurchargeBp: v.fuelSurchargeBp ? Number(v.fuelSurchargeBp) : 0,
        })}
        onClose={() => setModal(null)} onSaved={bump}
      />

      <FormModal
        open={modal?.kind === 'edit'}
        title="Edit rate rule"
        description="Scope cannot be changed — that would silently move the rule to a different specificity. Disable this one and create a new rule instead."
        fields={[
          { name: 'baseMinor', label: 'Base rate (Rs.)', type: 'money', required: true, half: true },
          { name: 'perUnitMinor', label: 'Per extra unit (Rs.)', type: 'money', half: true },
          { name: 'unitGrams', label: 'Unit size (grams)', type: 'number', half: true },
          { name: 'fuelSurchargeBp', label: 'Fuel surcharge (bp)', type: 'number', half: true },
        ]}
        initial={modal?.row ? {
          baseMinor: modal.row.base_minor, perUnitMinor: modal.row.per_unit_minor,
          unitGrams: modal.row.unit_grams, fuelSurchargeBp: modal.row.fuel_bp,
        } : undefined}
        endpoint={`/v1/admin/pricing/rates/${modal?.row?.id}`}
        method="PATCH"
        transform={(v) => ({
          baseMinor: toMinorSafe(v.baseMinor),
          perUnitMinor: v.perUnitMinor ? toMinorSafe(v.perUnitMinor) : '0',
          unitGrams: v.unitGrams ? Number(v.unitGrams) : 1000,
          fuelSurchargeBp: v.fuelSurchargeBp ? Number(v.fuelSurchargeBp) : 0,
        })}
        onClose={() => setModal(null)} onSaved={bump}
      />

      <Confirm
        open={Boolean(removing)} danger
        title="Disable this rate rule?"
        body="It stops applying to new quotes. It is never deleted, because historic charge lines reference it and past prices must stay explainable."
        onCancel={() => setRemoving(null)}
        onConfirm={async () => {
          const id = removing?.id;
          setRemoving(null); setActionError(null);
          try { await api(`/v1/admin/pricing/rates/${id}`, { method: 'DELETE' }); bump(); }
          catch (e) { setActionError(e); }
        }}
      />
    </>
  );
}
