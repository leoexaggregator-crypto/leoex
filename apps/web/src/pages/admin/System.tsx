import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, money, when } from '../../api';
import { useAuth } from '../../auth';
import { Column, DataPage, Tabs, useResource } from '../../components/DataPage';
import { FormModal, RowActions, useOptions } from '../../components/Form';
import { Page } from '../../components/Shell';
import { Avatar, Badge, Confirm, ErrorNote, Spinner, Stat } from '../../components/ui';
import { human } from '../../components/human';

// ═══ Recipients and tickets ═════════════════════════════════════════════
//
// Recipients are the people parcels are delivered TO. The people who hand
// parcels over are Customers, on their own page.

export function Recipients() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [blocking, setBlocking] = useState<Record<string, string | boolean> | null>(null);
  const [editing, setEditing] = useState<Record<string, string | number | boolean> | null>(null);
  const columns: Column<Record<string, string | number | boolean>>[] = [
    { key: 'name', header: 'Recipient', render: (r) => (
      <span className="who"><Avatar name={String(r.name || r.phone)} />
        <span><strong><Link to={`/admin/recipients/${r.id}`}>{r.name || 'Unnamed'}</Link></strong>
          <div className="hint mono">{String(r.phone)}</div></span></span>
    ) },
    { key: 'email', header: 'Email', render: (r) => <span className="hint">{r.email || '—'}</span> },
    { key: 'orders', header: 'Orders', numeric: true, render: (r) => r.orders },
    { key: 'active', header: 'Active', numeric: true, render: (r) => r.active },
    { key: 'delivered', header: 'Delivered', numeric: true, render: (r) => r.delivered },
    { key: 'returned', header: 'Returned', numeric: true, render: (r) => (Number(r.returned) > 0 ? <span style={{ color: 'var(--rust)' }}>{r.returned}</span> : 0) },
    { key: 'reg', header: 'Account', render: (r) => (r.blocked ? <Badge tone="bad">blocked</Badge> : r.is_registered ? <Badge tone="go">registered</Badge> : <Badge>guest</Badge>) },
    ...(can('order.update') || can('recipient.block') ? [{
      key: 'actions', header: '', width: 150,
      render: (r: Record<string, string | number | boolean>) => (
        <RowActions>
          <button className="btn sm" onClick={() => setEditing(r)}>Edit</button>
          {can('recipient.block') ? <button className="btn sm" onClick={() => setBlocking(r as Record<string, string | boolean>)}>
            {r.blocked ? 'Unblock' : 'Block'}
          </button> : null}
        </RowActions>
      ),
    }] : []),
  ];
  return (
    <>
    <FormModal
      open={Boolean(editing)}
      title="Edit recipient"
      description="The phone number is the recipient's identity across every seller and cannot be edited — a new number is a new recipient."
      fields={[{ name: 'name', label: 'Name', required: true }, { name: 'email', label: 'Email' }]}
      initial={editing ? { name: editing.name, email: editing.email } : undefined}
      endpoint={`/v1/admin/recipients/${editing?.id}/details`} method="PATCH"
      onClose={() => setEditing(null)} onSaved={() => setRefresh((n) => n + 1)}
    />
    <DataPage
      title="Recipients"
      description="People who receive parcels. Most are created implicitly when a seller ships to them and become registered only if they sign into the tracking app."
      endpoint="/v1/admin/recipients"
      columns={columns}
      rowKey={(r) => String(r.id)}
      searchPlaceholder="Phone, name or email"
      refreshKey={refresh} exportName="recipients" exportDateLabel="date added"
      emptyTitle="No recipients" emptyHint="Recipients appear as sellers ship to them."
    />
    <Confirm
      open={Boolean(blocking)}
      danger={!blocking?.blocked}
      title={blocking?.blocked ? 'Unblock this recipient?' : 'Block this recipient?'}
      body={blocking?.blocked
        ? 'They will be able to track parcels and use the tracking app again.'
        : 'They will not be able to sign in or raise issues. Parcels already addressed to them still deliver — blocking is about account access, not the shipment.'}
      requireReason={!blocking?.blocked}
      onCancel={() => setBlocking(null)}
      onConfirm={async (reason) => {
        const row = blocking!;
        setBlocking(null);
        try {
          await api(`/v1/admin/recipients/${row.id}`, {
            method: 'PATCH', body: { blocked: !row.blocked, reason: reason || undefined },
          });
          setRefresh((n) => n + 1);
        } catch { /* surfaced on reload */ }
      }}
    />
    </>
  );
}

export function RecipientDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const [editing, setEditing] = useState(false);
  const { data, error, reload } = useResource<{
    id: string; name: string | null; phone: string; email: string | null;
    is_registered: boolean; blocked: boolean; created_at: string;
    addresses: { id: string; line: string; city: string; is_default: boolean }[];
    shipments: { tracking_number: string; seller: string; courier: string | null; status: string; status_label: string; cod_minor: string; created_at: string }[];
  }>(`/v1/admin/recipients/${id}`);

  if (error) return <Page title="Recipient"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Recipient"><Spinner /></Page>;

  return (
    <Page title={data.name || data.phone} crumb={[{ label: 'Recipients', to: '/admin/recipients' }, { label: data.name || data.phone }]}
      actions={can('order.update') ? <button className="btn" onClick={() => setEditing(true)}>Edit</button> : null}>
      <FormModal
        open={editing} title="Edit recipient"
        fields={[{ name: 'name', label: 'Name', required: true }, { name: 'email', label: 'Email' }]}
        initial={{ name: data.name, email: data.email }}
        endpoint={`/v1/admin/recipients/${data.id}/details`} method="PATCH"
        onClose={() => setEditing(false)} onSaved={reload}
      />
      <div className="grid g2">
        <div className="card">
          <h3>Profile</h3>
          <dl className="kv">
            <dt>Name</dt><dd>{data.name ?? '—'}</dd>
            <dt>Phone</dt><dd className="mono">{data.phone}</dd>
            <dt>Email</dt><dd>{data.email ?? '—'}</dd>
            <dt>Account</dt><dd>{data.blocked ? 'Blocked' : data.is_registered ? 'Registered' : 'Guest — created by a seller'}</dd>
            <dt>First seen</dt><dd>{when(data.created_at)}</dd>
          </dl>
        </div>
        <div className="card">
          <h3>Addresses</h3>
          {data.addresses.length === 0 ? <p className="hint">No saved addresses.</p> : (
            <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {data.addresses.map((a) => (
                <li key={a.id} style={{ fontSize: 13 }}>
                  {a.line} {a.is_default ? <Badge tone="go">default</Badge> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <h3 style={{ margin: '20px 0 10px', fontSize: 13 }}>Shipments</h3>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Tracking number</th><th>Seller</th><th>Carrier</th><th>Status</th><th>COD</th><th>Created</th></tr></thead>
          <tbody>
            {data.shipments.length === 0 ? <tr><td colSpan={6} className="empty">No shipments.</td></tr>
              : data.shipments.map((s) => (
                <tr key={s.tracking_number}>
                  <td><Link className="mono" to={`/admin/shipments/${s.tracking_number}`}>{s.tracking_number}</Link></td>
                  <td>{s.seller}</td><td className="hint">{s.courier ?? '—'}</td>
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

// ═══ Admin users, roles, notifications, security ════════════════════════

/**
 * What each seeded desk is for, in one line.
 *
 * A role list is only useful if the person handing out a login can tell which
 * one is right without reading a permission matrix. Custom roles fall through
 * to a generic count.
 */
const ROLE_HINT: Record<string, string> = {
  super_admin: 'Everything, including carrier credentials, pricing plans and other admins. Only a Super Admin can create another.',
  limited_admin: 'Runs the platform day to day — sellers, parcels and the whole finance desk: collections, slips, credit and debit notes, payouts. Cannot release a merchant payout, or reach carrier credentials, pricing plans or other admins.',
  leoex_staff: 'The operations desk. Waybills, statuses, cancellations, tickets. Sees no money at all.',
  finance_officer: 'The books. Every money screen, seller payouts and paying the delivery companies. Cannot approve its own settlements — that stays with a Super Admin.',
  finance_manager: 'Runs finance. Every money screen and report, collecting from merchants (slips, cash, reminders), credit and debit notes, both payout runs, and suspending or reopening a merchant over payment. Releasing a merchant payout stays with a Super Admin.',
  cash_officer: 'The cash desk. Reconciles what the delivery companies remit and decides disputed COD. Cannot pay anyone.',
  network_manager: 'The delivery-company desk. Carriers, their rates, their health and their profit. Not the platform-wide books.',
  support_agent: 'Answers sellers and recipients. Sees parcels, never money.',
};

export function AdminUsers() {
  const { can, me } = useAuth();
  const { data: roles } = useResource<RolesData>('/v1/admin/roles');
  const [refresh, setRefresh] = useState(0);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '', roleSlug: 'limited_admin' });
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<unknown>(null);
  const [resetting, setResetting] = useState<Record<string, string> | null>(null);
  const [suspending, setSuspending] = useState<Record<string, string> | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setFormError(null);
    try {
      await api('/v1/admin/users', { method: 'POST', body: form });
      setAdding(false); setForm({ name: '', email: '', password: '', roleSlug: 'limited_admin' });
      setRefresh((n) => n + 1);
    } catch (err) { setFormError(err); } finally { setBusy(false); }
  };

  const columns: Column<Record<string, string | number | boolean | string[]>>[] = [
    { key: 'name', header: 'Name', render: (r) => <span className="who"><Avatar name={String(r.name)} /><span><strong>{String(r.name)}</strong><div className="hint">{String(r.email)}</div></span></span> },
    { key: 'roles', header: 'Roles', render: (r) => (r.roles as string[]).map((x) => <Badge key={x} tone={x.includes('Super') ? 'go' : ''}>{x}</Badge>) },
    { key: 'mfa', header: '2-step', render: (r) => (!r.mfa_required ? <Badge>off</Badge> : r.mfa_enabled ? <Badge tone="go">on</Badge> : <Badge tone="warn">on · not set up yet</Badge>) },
    { key: 'last', header: 'Last login', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(String(r.last_login_at))}</span> },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'ACTIVE' ? 'go' : 'bad'}>{human(String(r.status))}</Badge> },
    ...(can('admin.manage') ? [{
      key: 'actions', header: '', width: 370,
      render: (r: Record<string, string | number | boolean | string[]>) => (
        <RowActions>
          <Link className="btn sm" to={`/admin/users/${r.id}/access`}>Access</Link>
          {can('permission.grant') && String(r.id) !== String(me?.user_id ?? '') ? (
            <button className="btn sm" onClick={async () => {
              const on = !r.mfa_required;
              const msg = on
                ? `Turn 2-step ON for ${r.name}? They will set up an authenticator app at their next click.`
                : `Turn 2-step OFF for ${r.name}? Their authenticator is removed and they sign in with the password only. Only do this if you trust the password alone for this account.`;
              if (!window.confirm(msg)) return;
              setActionError(null);
              try { await api(`/v1/admin/users/${r.id}/mfa`, { method: 'PATCH', body: { required: on } }); setRefresh((n) => n + 1); } catch (e) { setActionError(e); }
            }}>{r.mfa_required ? '2-step off' : '2-step on'}</button>
          ) : null}
          {r.mfa_enabled && can('permission.grant') ? (
            <button className="btn sm" onClick={async () => {
              if (!window.confirm(`Reset ${r.name}'s authenticator? They are signed out and set it up again at their next login. Use this when they changed or lost their phone.`)) return;
              setActionError(null);
              try { await api(`/v1/admin/users/${r.id}/mfa-reset`, { method: 'POST' }); setRefresh((n) => n + 1); } catch (e) { setActionError(e); }
            }}>Reset 2FA</button>
          ) : null}
          <button className="btn sm" onClick={() => setResetting(r as Record<string, string>)}>Reset password</button>
          <button className="btn sm danger" onClick={() => setSuspending(r as Record<string, string>)}>
            {r.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
          </button>
        </RowActions>
      ),
    }] : []),
  ];

  return (
    <>
      {adding ? (
        <div style={{ padding: '22px 24px 0' }}>
          <form className="card" onSubmit={create} style={{ maxWidth: 520 }}>
            <h3>New admin user</h3>
            <label className="f"><span>Name</span>
              <input value={form.name} required autoFocus onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="f"><span>Email</span>
              <input type="email" value={form.email} required onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </label>
            <label className="f"><span>Password</span>
              <input type="password" value={form.password} required onChange={(e) => setForm({ ...form, password: e.target.value })} />
              <div className="hint">At least 10 characters and not on the breach list.</div>
            </label>
            <label className="f"><span>Role</span>
              {/* Driven by the roles table, not a hard-coded list — a desk you
                  create in Roles & permissions has to be assignable, or it is
                  a role nobody can be put in. */}
              <select value={form.roleSlug} onChange={(e) => setForm({ ...form, roleSlug: e.target.value })}>
                {(roles?.roles ?? []).map((r) => (
                  <option key={r.slug} value={r.slug}>{r.name}</option>
                ))}
              </select>
              <div className="hint">{ROLE_HINT[form.roleSlug] ?? `${roles?.roles.find((r) => r.slug === form.roleSlug)?.permissions.length ?? 0} permission(s). Review them in Roles & permissions before handing out the login.`}</div>
            </label>
            {formError ? <ErrorNote error={formError} /> : null}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn primary" disabled={busy}>{busy ? <Spinner /> : 'Create'}</button>
              <button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button>
            </div>
          </form>
        </div>
      ) : null}
      <DataPage
        title="Admin users"
        description="Platform staff. Suspending an account also revokes its live sessions — without that it keeps working until the access token expires."
        endpoint="/v1/admin/users"
        columns={columns}
        rowKey={(r) => String(r.id)}
        searchPlaceholder="Name or email"
        refreshKey={refresh}
        actions={can('admin.manage') ? <button className="btn primary" onClick={() => setAdding(true)}>Add admin</button> : null}
        emptyTitle="No admin users" emptyHint="Create one to give a colleague access."
      />

      {actionError ? <div style={{ padding: '0 24px' }}><ErrorNote error={actionError} /></div> : null}

      <FormModal
        open={Boolean(resetting)}
        title={`Reset password for ${resetting?.name ?? ''}`}
        description="Every live session for this account ends immediately. A reset that leaves old sessions working protects nobody."
        fields={[{ name: 'password', label: 'New password', type: 'password', required: true,
          hint: 'At least 10 characters and not on the breach list' }]}
        endpoint={`/v1/admin/users/${resetting?.id}/reset-password`}
        submitLabel="Reset and sign them out"
        onClose={() => setResetting(null)}
        onSaved={() => setRefresh((n) => n + 1)}
      />

      <Confirm
        open={Boolean(suspending)}
        danger={suspending?.status === 'ACTIVE'}
        title={suspending?.status === 'ACTIVE' ? `Suspend ${suspending?.name}?` : `Reactivate ${suspending?.name}?`}
        body={suspending?.status === 'ACTIVE'
          ? 'They are signed out of every device immediately and cannot sign in again until reactivated.'
          : 'They will be able to sign in again with their existing password.'}
        requireReason={suspending?.status === 'ACTIVE'}
        onCancel={() => setSuspending(null)}
        onConfirm={async () => {
          const row = suspending!;
          setSuspending(null); setActionError(null);
          try {
            await api(`/v1/admin/users/${row.id}`, {
              method: 'PATCH',
              body: { status: row.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' },
            });
            setRefresh((n) => n + 1);
          } catch (e) { setActionError(e); }
        }}
      />
    </>
  );
}

interface RolesData {
  roles: { id: number; slug: string; name: string; scope_type: string; is_system: boolean; users: number; permissions: string[] }[];
  permission_groups: { resource: string; permissions: { slug: string; action: string; restricted: boolean }[] }[];
  restricted: string[];
}

export function RolesPermissions() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<RolesData>('/v1/admin/roles');
  const [selected, setSelected] = useState<number | null>(null);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ refused?: { permissions: string[]; reason: string } | null } | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const [newRole, setNewRole] = useState({ name: '', basedOn: 'leoex_staff' });
  const [createError, setCreateError] = useState<unknown>(null);

  if (error) return <Page title="Roles and permissions"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Roles and permissions"><Spinner /></Page>;

  const role = data.roles.find((r) => r.id === selected);

  const pick = (id: number) => {
    const r = data.roles.find((x) => x.id === id)!;
    setSelected(id); setDraft(new Set(r.permissions)); setResult(null); setActionError(null);
  };

  const save = async () => {
    if (!role) return;
    setBusy(true); setActionError(null);
    try {
      setResult(await api(`/v1/admin/roles/${role.id}/permissions`, {
        method: 'PATCH', body: { permissions: [...draft] },
      }));
      reload();
    } catch (e) { setActionError(e); } finally { setBusy(false); }
  };

  const createRole = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setCreateError(null);
    try {
      const created = await api<{ id: number }>('/v1/admin/roles', { method: 'POST', body: newRole });
      setAdding(false); setNewRole({ name: '', basedOn: 'leoex_staff' });
      reload();
      setSelected(created.id);
    } catch (err) { setCreateError(err); } finally { setBusy(false); }
  };

  return (
    <Page title="Roles and permissions" description={<>Nine permissions are reserved for Super Admin and cannot be granted to any other role. That
        is enforced in code before the grant tables are read, so a bad edit here — or directly in
        the database — still cannot escalate anyone.</>}
      actions={can('permission.grant') ? <button className="btn primary" onClick={() => setAdding((v) => !v)}>{adding ? 'Cancel' : 'New role'}</button> : null}>

      {adding ? (
        <form className="card" onSubmit={createRole} style={{ maxWidth: 520, marginBottom: 16 }}>
          <h3>New role</h3>
          <p className="hint">For a desk the seeded roles do not cover. The alternative is handing that person a
            Limited Admin login "for now", which is how an office ends up with five people who can approve payouts.</p>
          <label className="f"><span>Name</span>
            <input value={newRole.name} required autoFocus maxLength={80}
              onChange={(e) => setNewRole({ ...newRole, name: e.target.value })} />
          </label>
          <label className="f"><span>Start from</span>
            <select value={newRole.basedOn} onChange={(e) => setNewRole({ ...newRole, basedOn: e.target.value })}>
              {data.roles.map((r) => <option key={r.slug} value={r.slug}>{r.name}</option>)}
            </select>
            <div className="hint">Copies that role's grants as a starting point, then trim them below. Reserved
              permissions are never copied, whichever role you start from.</div>
          </label>
          {createError ? <ErrorNote error={createError} /> : null}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn primary" disabled={busy}>{busy ? <Spinner /> : 'Create role'}</button>
          </div>
        </form>
      ) : null}

      <div className="grid g2" style={{ gridTemplateColumns: 'minmax(220px,320px) minmax(320px,1fr)' }}>
        <div className="card">
          <h3>Roles</h3>
          <div className="stack" style={{ gap: 6 }}>
            {data.roles.map((r) => (
              <button key={r.id} className="btn" onClick={() => pick(r.id)}
                style={{
                  justifyContent: 'space-between', width: '100%',
                  borderColor: selected === r.id ? 'var(--pine)' : undefined,
                  background: selected === r.id ? 'var(--pine-soft)' : undefined,
                }}>
                <span>{r.name}{r.is_system ? '' : ' ·'}{r.is_system ? '' : <span className="hint" style={{ fontWeight: 400 }}> custom</span>}</span>
                <span className="hint mono">{r.slug === 'super_admin' ? 'all' : r.permissions.length} · {r.users} user{r.users === 1 ? '' : 's'}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="card">
          {!role ? (
            <div className="empty">Choose a role to see and edit its permissions.</div>
          ) : role.slug === 'super_admin' ? (
            <div className="note">
              <strong>Super Admin holds every permission by definition.</strong>
              <div className="hint" style={{ marginTop: 3 }}>
                It cannot be edited — a Super Admin with permissions removed would be a role that
                looks powerful and silently is not.
              </div>
            </div>
          ) : (
            <>
              <div className="spread" style={{ marginBottom: 12 }}>
                <h3 style={{ margin: 0 }}>{role.name}</h3>
                <span className="hint mono">{draft.size} granted</span>
              </div>

              {result?.refused ? (
                <div className="note warn" style={{ marginBottom: 12 }}>
                  <strong>{result.refused.permissions.length} permission(s) were refused.</strong>
                  <div className="hint" style={{ marginTop: 3 }}>{result.refused.reason}</div>
                </div>
              ) : result ? (
                <div className="note" style={{ marginBottom: 12 }}><strong>Saved.</strong></div>
              ) : null}
              {actionError ? <div style={{ marginBottom: 12 }}><ErrorNote error={actionError} /></div> : null}

              <div style={{ maxHeight: 460, overflowY: 'auto' }}>
                {data.permission_groups.map((g) => (
                  <div key={g.resource} style={{ marginBottom: 14 }}>
                    <div className="k" style={{
                      fontFamily: 'var(--mono)', fontSize: 9.5, letterSpacing: '.11em',
                      textTransform: 'uppercase', color: 'var(--ink-3)', marginBottom: 6,
                    }}>{g.resource.replace(/_/g, ' ')}</div>
                    <div className="row" style={{ gap: 6 }}>
                      {g.permissions.map((p) => {
                        const on = draft.has(p.slug);
                        return (
                          <button key={p.slug} className="btn sm"
                            disabled={p.restricted || !can('permission.grant')}
                            title={p.restricted ? 'Reserved for Super Admin' : undefined}
                            onClick={() => {
                              const next = new Set(draft);
                              if (on) next.delete(p.slug); else next.add(p.slug);
                              setDraft(next);
                            }}
                            style={{
                              opacity: p.restricted ? 0.45 : 1,
                              background: on ? 'var(--pine-soft)' : undefined,
                              borderColor: on ? 'var(--pine)' : undefined,
                            }}>
                            {p.action}{p.restricted ? ' 🔒' : ''}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {can('permission.grant') ? (
                <button className="btn primary" onClick={save} disabled={busy} style={{ marginTop: 12 }}>
                  {busy ? <Spinner /> : 'Save permissions'}
                </button>
              ) : (
                <p className="hint" style={{ marginTop: 12 }}>Granting permissions is reserved for Super Admin.</p>
              )}
            </>
          )}
        </div>
      </div>
    </Page>
  );
}

export function NotificationCenter() {
  const columns: Column<Record<string, string>>[] = [
    { key: 'at', header: 'When', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{when(r.created_at)}</span> },
    { key: 'event', header: 'Event', render: (r) => <span className="mono" style={{ fontSize: 11 }}>{r.event}</span> },
    { key: 'channel', header: 'Channel', render: (r) => <Badge tone="info">{human(r.channel)}</Badge> },
    { key: 'target', header: 'To', render: (r) => <span className="mono" style={{ fontSize: 12 }}>{r.target || '—'}</span> },
    { key: 'body', header: 'Message', render: (r) => <span className="hint">{(r.body ?? '').slice(0, 70)}</span> },
    { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'SENT' || r.status === 'DELIVERED' ? 'go' : r.status === 'FAILED' ? 'bad' : ''}>{human(r.status)}</Badge> },
  ];
  return (
    <DataPage
      title="Notifications"
      description="Everything the platform has tried to send. Delivery is not yet wired to a provider — all three channels are set to noop, so nothing here has actually reached a phone."
      endpoint="/v1/admin/notifications"
      columns={columns}
      rowKey={(r) => r.id}
      filters={[
        { key: 'channel', label: 'All channels', options: ['SMS', 'EMAIL', 'PUSH', 'IN_APP'].map((v) => ({ value: v, label: human(v) })) },
        { key: 'status', label: 'All statuses', options: ['QUEUED', 'SENT', 'DELIVERED', 'FAILED'].map((v) => ({ value: v, label: human(v) })) },
      ]}
      emptyTitle="Nothing sent yet"
      emptyHint="Notifications appear once a provider is configured and events start firing."
    />
  );
}

interface Templates {
  templates: { id: string; event: string; channel: string; locale: string; subject: string | null; body: string; variables: string[] | null; is_active: boolean }[];
  rules: { id: string; event: string; audience: string; channel: string; is_enabled: boolean; throttle_seconds: number }[];
}

export function NotificationTemplates() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Templates>('/v1/admin/notifications/templates');
  const [tab, setTab] = useState('templates');
  const [editing, setEditing] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  if (error) return <Page title="Notification templates"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Notification templates"><Spinner /></Page>;

  const save = async (id: string) => {
    setBusy(true); setActionError(null);
    try {
      await api(`/v1/admin/notifications/templates/${id}`, { method: 'PATCH', body: { body } });
      setEditing(null); reload();
    } catch (e) { setActionError(e); } finally { setBusy(false); }
  };

  return (
    <Page title="Notification templates"
      actions={can('notification_template.manage') ? <button className="btn primary" onClick={() => setCreating(true)}>New template</button> : null}>
      <FormModal
        open={creating}
        title="New template"
        description="Declare the variables the event provides. A body that uses an undeclared variable is refused, so a customer never receives a message with an empty gap."
        fields={[
          { name: 'event', label: 'Event', required: true, half: true, placeholder: 'shipment.delivered' },
          { name: 'channel', label: 'Channel', type: 'select', required: true, half: true, options: ['SMS', 'PUSH', 'EMAIL', 'IN_APP', 'WHATSAPP'].map((v) => ({ value: v, label: human(v) })) },
          { name: 'locale', label: 'Language', type: 'select', half: true, options: [{ value: 'en', label: 'English' }, { value: 'si', label: 'Sinhala' }, { value: 'ta', label: 'Tamil' }] },
          { name: 'variables', label: 'Variables (comma-separated)', half: true, placeholder: 'tracking_number, recipient_name' },
          { name: 'subject', label: 'Subject (email only)' },
          { name: 'body', label: 'Body', type: 'textarea', required: true, placeholder: 'Your parcel {{tracking_number}} has been delivered.' },
        ]}
        initial={{ locale: 'en', channel: 'SMS' }}
        endpoint="/v1/admin/notifications/templates"
        transform={(v) => ({
          event: v.event, channel: v.channel, locale: v.locale || 'en', subject: v.subject || undefined, body: v.body,
          variables: (v.variables ?? '').split(',').map((x) => x.trim()).filter(Boolean),
        })}
        onClose={() => setCreating(false)} onSaved={reload}
      />
      <Tabs active={tab} onChange={setTab} tabs={[
        { key: 'templates', label: 'Templates', badge: data.templates.length },
        { key: 'rules', label: 'Event rules', badge: data.rules.length },
      ]} />

      {actionError ? <div style={{ marginBottom: 14 }}><ErrorNote error={actionError} /></div> : null}

      {tab === 'templates' ? (
        data.templates.length === 0 ? (
          <div className="empty">
            <strong style={{ display: 'block', color: 'var(--ink)' }}>No templates yet</strong>
            Templates are seeded per event and channel when notification providers are configured.
          </div>
        ) : (
          <div className="stack">
            {data.templates.map((t) => (
              <div className="card" key={t.id}>
                <div className="spread">
                  <div className="row" style={{ gap: 8 }}>
                    <span className="mono" style={{ fontWeight: 600 }}>{t.event}</span>
                    <Badge tone="info">{human(t.channel)}</Badge>
                    <Badge>{t.locale}</Badge>
                    {!t.is_active ? <Badge tone="bad">inactive</Badge> : null}
                  </div>
                  {can('notification_template.manage') ? (
                    <RowActions>
                      <button className="btn sm" onClick={() => { setEditing(t.id); setBody(t.body); }}>Edit</button>
                      {t.is_active ? <button className="btn sm danger" onClick={async () => {
                        setBusy(true);
                        try { await api(`/v1/admin/notifications/templates/${t.id}`, { method: 'DELETE' }); reload(); }
                        catch (e) { setActionError(e); } finally { setBusy(false); }
                      }}>Disable</button> : null}
                    </RowActions>
                  ) : null}
                </div>
                {editing === t.id ? (
                  <div style={{ marginTop: 12 }}>
                    <textarea rows={4} value={body} onChange={(e) => setBody(e.target.value)} className="mono" style={{ fontSize: 12.5 }} />
                    <p className="hint" style={{ marginTop: 6 }}>
                      Available: {(t.variables ?? []).map((v) => <code key={v} style={{ marginRight: 5 }}>{`{{${v}}}`}</code>)}
                      {(t.variables ?? []).length === 0 ? 'no variables for this event' : null}
                    </p>
                    <div className="row" style={{ marginTop: 8 }}>
                      <button className="btn primary" disabled={busy} onClick={() => save(t.id)}>Save</button>
                      <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <p style={{ marginTop: 10, fontSize: 13, fontFamily: 'var(--mono)', color: 'var(--ink-2)' }}>{t.body}</p>
                )}
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Event</th><th>Audience</th><th>Channel</th><th>Throttle</th><th>Enabled</th><th></th></tr></thead>
            <tbody>
              {data.rules.map((r) => (
                <tr key={r.id}>
                  <td className="mono" style={{ fontSize: 12 }}>{r.event}</td>
                  <td>{human(r.audience)}</td>
                  <td><Badge tone="info">{human(r.channel)}</Badge></td>
                  <td className="num">{r.throttle_seconds > 0 ? `${r.throttle_seconds}s` : '—'}</td>
                  <td><Badge tone={r.is_enabled ? 'go' : ''}>{r.is_enabled ? 'on' : 'off'}</Badge></td>
                  <td>
                    {can('notification_template.manage') ? (
                      <button className="btn sm" disabled={busy} onClick={async () => {
                        setBusy(true);
                        try {
                          await api(`/v1/admin/notifications/rules/${r.id}`, {
                            method: 'PATCH', body: { isEnabled: !r.is_enabled },
                          });
                          reload();
                        } catch (e) { setActionError(e); } finally { setBusy(false); }
                      }}>{r.is_enabled ? 'Turn off' : 'Turn on'}</button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

interface Security {
  summary: { active_sessions: number; failed_logins_7d: number; successful_logins_7d: number; admins_total: number; admins_with_mfa: number; mfa_gap: string | null };
  sessions: { id: string; user: string; email: string; type: string; ip: string | null; device: string | null; created_at: string; last_used_at: string }[];
  failed_logins: { identifier: string; result: string; reason: string | null; ip: string | null; at: string }[];
  credential_access: { actor: string; action: string; entity: string; ip: string | null; at: string }[];
}

export function SecurityCenter() {
  const { can } = useAuth();
  const { data, error, reload } = useResource<Security>('/v1/admin/security');
  const [tab, setTab] = useState('sessions');
  const [revoking, setRevoking] = useState<Security['sessions'][number] | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  if (error) return <Page title="Security"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Security"><Spinner /></Page>;
  const canRevoke = can('security_setting.manage');

  return (
    <Page title="Security">
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Active sessions" value={data.summary.active_sessions} />
        <Stat label="Failed logins · 7d" value={data.summary.failed_logins_7d}
          tone={data.summary.failed_logins_7d > 10 ? 'alert' : undefined} />
        <Stat label="Successful logins · 7d" value={data.summary.successful_logins_7d} />
        <Stat label="Admins with MFA" value={`${data.summary.admins_with_mfa} / ${data.summary.admins_total}`}
          tone={data.summary.mfa_gap ? 'alert' : 'good'} />
      </div>

      {data.summary.mfa_gap ? (
        <div className="note bad" style={{ marginBottom: 16 }}>
          <strong>{data.summary.mfa_gap}</strong>
          <div className="hint" style={{ marginTop: 3 }}>
            The schema supports TOTP and the flow exists, but the login guard does not yet require
            it. Until it does, an admin password is the only thing between an attacker and full
            platform control.
          </div>
        </div>
      ) : null}

      <Tabs active={tab} onChange={setTab} tabs={[
        { key: 'sessions', label: 'Active sessions', badge: data.sessions.length },
        { key: 'failed', label: 'Failed logins', badge: data.failed_logins.length },
        { key: 'credentials', label: 'Credential access', badge: data.credential_access.length },
      ]} />

      {tab === 'sessions' ? (
        <div className="tablewrap">
          <table>
            <thead><tr><th>User</th><th>Type</th><th>IP</th><th>Device</th><th>Started</th><th>Last used</th><th></th></tr></thead>
            <tbody>
              {data.sessions.length === 0 ? <tr><td colSpan={7} className="empty">No active sessions.</td></tr>
                : data.sessions.map((s) => (
                  <tr key={s.id}>
                    <td><strong>{s.user}</strong><div className="hint">{s.email}</div></td>
                    <td><Badge tone={s.type === 'ADMIN' ? 'go' : ''}>{human(s.type)}</Badge></td>
                    <td className="mono" style={{ fontSize: 12 }}>{s.ip ?? '—'}</td>
                    <td className="hint" style={{ fontSize: 11 }}>{s.device ?? '—'}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{when(s.created_at)}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{when(s.last_used_at)}</td>
                    <td>{canRevoke ? <button className="btn sm danger" onClick={() => setRevoking(s)}>Sign out</button> : null}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {actionError ? <div style={{ marginTop: 12 }}><ErrorNote error={actionError} /></div> : null}
      <Confirm
        open={Boolean(revoking)} danger
        title={`Sign ${revoking?.user ?? ''} out of this device?`}
        body="The refresh token is revoked now. The access token keeps working for up to fifteen minutes, then the next request fails and they are sent to the login page."
        onCancel={() => setRevoking(null)}
        onConfirm={async () => {
          const id = revoking?.id; setRevoking(null); setActionError(null);
          try { await api(`/v1/admin/sessions/${id}`, { method: 'DELETE' }); reload(); } catch (e) { setActionError(e); }
        }}
      />

      {tab === 'failed' ? (
        <div className="tablewrap">
          <table>
            <thead><tr><th>When</th><th>Identifier</th><th>Result</th><th>Reason</th><th>IP</th></tr></thead>
            <tbody>
              {data.failed_logins.length === 0 ? <tr><td colSpan={5} className="empty">No failed logins in the last 7 days.</td></tr>
                : data.failed_logins.map((f, i) => (
                  <tr key={i}>
                    <td className="mono" style={{ fontSize: 12 }}>{when(f.at)}</td>
                    <td className="mono">{f.identifier}</td>
                    <td><Badge tone="bad">{human(f.result)}</Badge></td>
                    <td className="hint">{f.reason ?? '—'}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{f.ip ?? '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === 'credentials' ? (
        <div className="tablewrap">
          <table>
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Entity</th><th>IP</th></tr></thead>
            <tbody>
              {data.credential_access.length === 0 ? <tr><td colSpan={5} className="empty">No credential activity in the last 7 days.</td></tr>
                : data.credential_access.map((c, i) => (
                  <tr key={i}>
                    <td className="mono" style={{ fontSize: 12 }}>{when(c.at)}</td>
                    <td>{c.actor}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{c.action}</td>
                    <td className="hint">{c.entity}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{c.ip ?? '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Page>
  );
}

// ═══ One staff member's access ══════════════════════════════════════════
//
// The role is the starting point; this page adds or takes away single
// permissions for one person without inventing a role for them.

interface AccessPerm { slug: string; action: string; restricted: boolean; from_role: boolean; override: 'ALLOW' | 'DENY' | null; effective: boolean }
interface AccessData {
  user: { id: string; name: string; email: string | null; status: string };
  roles: { slug: string; name: string }[];
  super_admin: boolean;
  permission_groups: { resource: string; permissions: AccessPerm[] }[];
}

export function UserAccess() {
  const { id } = useParams();
  const { can, me } = useAuth();
  const { data, error, reload } = useResource<AccessData>(`/v1/admin/users/${id}/access`);
  const { data: roles } = useResource<RolesData>('/v1/admin/roles');
  // Personal exceptions being edited, and the role picked (null = unchanged).
  const [draft, setDraft] = useState<Map<string, 'ALLOW' | 'DENY'> | null>(null);
  const [roleSlug, setRoleSlug] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<{ refused?: { permissions: string[]; reason: string } | null } | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);

  if (error) return <Page title="Staff access"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Staff access"><Spinner /></Page>;

  const overrides = draft ?? new Map(data.permission_groups.flatMap((g) => g.permissions)
    .filter((p) => p.override).map((p) => [p.slug, p.override!] as const));
  const currentRole = data.roles[0]?.slug ?? '';
  const pickedRole = roleSlug ?? currentRole;
  // With a different role picked, "from role" comes from that role's grants.
  const pickedGrants = roleSlug && roleSlug !== currentRole
    ? new Set(roles?.roles.find((r) => r.slug === roleSlug)?.permissions ?? [])
    : null;
  const pickedSuper = pickedRole === 'super_admin';
  const self = String(me?.user_id ?? '') === data.user.id;
  const editable = can('permission.grant') && !self && !pickedSuper;
  const fromRole = (p: AccessPerm) => (pickedGrants ? pickedGrants.has(p.slug) : p.from_role);

  const toggle = (p: AccessPerm) => {
    const next = new Map(overrides);
    if (fromRole(p)) {
      if (next.get(p.slug) === 'DENY') next.delete(p.slug); else next.set(p.slug, 'DENY');
    } else if (!p.restricted) {
      if (next.get(p.slug) === 'ALLOW') next.delete(p.slug); else next.set(p.slug, 'ALLOW');
    }
    setDraft(next); setSaved(null);
  };

  const save = async () => {
    setBusy(true); setSaveError(null);
    try {
      const allow = [...overrides].filter(([, e]) => e === 'ALLOW').map(([s]) => s);
      const deny = [...overrides].filter(([, e]) => e === 'DENY').map(([s]) => s);
      const res = await api<{ refused: { permissions: string[]; reason: string } | null }>(`/v1/admin/users/${data.user.id}/access`, {
        method: 'PUT', body: { ...(roleSlug && roleSlug !== currentRole ? { roleSlug } : {}), allow, deny },
      });
      setSaved(res); setDraft(null); setRoleSlug(null); reload();
    } catch (e) { setSaveError(e); } finally { setBusy(false); }
  };

  const all = data.permission_groups.flatMap((g) => g.permissions);
  const added = all.filter((p) => overrides.get(p.slug) === 'ALLOW' && !fromRole(p)).length;
  const removed = all.filter((p) => overrides.get(p.slug) === 'DENY' && fromRole(p)).length;
  const staffRoles = (roles?.roles ?? []).filter((r) => !['seller_owner', 'branch_manager', 'seller_staff', 'customer'].includes(r.slug));

  return (
    <Page title={`Access — ${data.user.name}`}
      crumb={[{ label: 'Admin users', to: '/admin/users' }, { label: data.user.email ?? data.user.name }]}>
      <div className="grid g2" style={{ gridTemplateColumns: 'minmax(240px,340px) minmax(320px,1fr)' }}>
        <div className="card">
          <h3>Role</h3>
          <select value={pickedRole} disabled={!can('permission.grant') || self}
            onChange={(e) => { setRoleSlug(e.target.value); setDraft(new Map()); setSaved(null); }}>
            {staffRoles.map((r) => <option key={r.slug} value={r.slug}>{r.name}</option>)}
          </select>
          <div className="hint" style={{ marginTop: 6 }}>{ROLE_HINT[pickedRole] ?? 'A custom role — see Roles & permissions for what it holds.'}</div>
          {roleSlug && roleSlug !== currentRole ? (
            <div className="note warn" style={{ marginTop: 10 }}>Changing the role clears this person's own additions and removals.</div>
          ) : null}
          <div className="stack" style={{ gap: 6, marginTop: 14 }}>
            <div className="spread"><span>Added for this person</span><Badge tone={added ? 'go' : ''}>{added}</Badge></div>
            <div className="spread"><span>Taken away from this person</span><Badge tone={removed ? 'bad' : ''}>{removed}</Badge></div>
          </div>
          <div className="hint" style={{ marginTop: 14 }}>
            <strong>How to use:</strong> green = the role gives it. Tap a green one to take it away from this person only
            (red, crossed out). Tap a grey one to give it to this person only (blue, +). Tap again to undo.
            🔒 permissions stay with Super Admin.
          </div>
          {editable ? (
            <div className="row" style={{ marginTop: 14 }}>
              <button className="btn primary" onClick={save} disabled={busy}>{busy ? <Spinner /> : 'Save access'}</button>
              {draft || roleSlug ? <button className="btn" onClick={() => { setDraft(null); setRoleSlug(null); }}>Undo changes</button> : null}
            </div>
          ) : null}
          {self ? <p className="hint" style={{ marginTop: 12 }}>You cannot change your own access. Ask another Super Admin.</p> : null}
          {!can('permission.grant') ? <p className="hint" style={{ marginTop: 12 }}>Only a Super Admin can change access.</p> : null}
          {saved?.refused ? (
            <div className="note warn" style={{ marginTop: 12 }}><strong>{saved.refused.permissions.length} refused.</strong>
              <div className="hint">{saved.refused.reason}</div></div>
          ) : saved ? <div className="note" style={{ marginTop: 12 }}><strong>Saved.</strong> It applies from their next click — no need to sign them out.</div> : null}
          {saveError ? <div style={{ marginTop: 12 }}><ErrorNote error={saveError} /></div> : null}
        </div>

        <div className="card">
          {pickedSuper ? (
            <div className="note"><strong>Super Admin holds every permission.</strong>
              <div className="hint" style={{ marginTop: 3 }}>Nothing can be added or taken away for a Super Admin.</div></div>
          ) : (
            <div style={{ maxHeight: 560, overflowY: 'auto' }}>
              {data.permission_groups.map((g) => (
                <div key={g.resource} style={{ marginBottom: 14 }}>
                  <div className="k" style={{
                    fontFamily: 'var(--mono)', fontSize: 9.5, letterSpacing: '.11em',
                    textTransform: 'uppercase', color: 'var(--ink-3)', marginBottom: 6,
                  }}>{g.resource.replace(/_/g, ' ')}</div>
                  <div className="row" style={{ gap: 6 }}>
                    {g.permissions.map((p) => {
                      const role = fromRole(p);
                      const o = overrides.get(p.slug);
                      const state = role ? (o === 'DENY' ? 'removed' : 'role') : (o === 'ALLOW' ? 'added' : 'off');
                      const style = {
                        role: { background: 'var(--pine-soft)', borderColor: 'var(--pine)' },
                        added: { background: 'var(--blue-soft)', borderColor: 'var(--blue)', color: 'var(--blue)' },
                        removed: { background: 'var(--rust-soft)', borderColor: 'var(--rust)', color: 'var(--rust)', textDecoration: 'line-through' },
                        off: {},
                      }[state];
                      return (
                        <button key={p.slug} className="btn sm" disabled={!editable || (p.restricted && !role)}
                          title={p.restricted ? 'Reserved for Super Admin' : { role: 'From the role — tap to take away', added: 'Added for this person — tap to undo', removed: 'Taken away — tap to give back', off: 'Tap to give to this person' }[state]}
                          onClick={() => toggle(p)}
                          style={{ opacity: p.restricted ? 0.45 : 1, ...style }}>
                          {state === 'added' ? '+ ' : ''}{p.action}{p.restricted ? ' 🔒' : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}
