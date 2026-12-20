import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money } from '../../api';
import { Page } from '../../components/Shell';
import { ErrorNote, Spinner, Stat } from '../../components/ui';
import { Icon } from '../../components/icons';

interface Dash {
  today: { created: number };
  pipeline: Record<string, number>;
  money: {
    cod_pending_minor: string; cod_pending_count: number;
    cod_settled_minor: string; margin_this_month_minor: string;
    earned_this_month_minor: string; delivered_this_month: number; on_the_way_minor: string; on_the_way_parcels: number;
  };
  action_required: { open_returns: number };
  by_status: { status: string; label: string; count: number }[];
}

interface Account {
  balance_minor: string; outstanding_minor: string;
  /** Posted (delivered/finished parcels) — the statement's closing and the Pay LEOEX figure. */
  payable_now_minor?: string; due_now_minor?: string;
  /** Net on parcels still on the road; negative. Not due yet. */
  on_the_way_minor?: string;
  credit_limit_minor: string; available_minor: string | null;
  has_limit: boolean; blocked: boolean;
  counter_cash: { collected_minor: string; yours_minor: string; owed_minor: string; paid_in_minor?: string; still_held_minor?: string };
}

export default function SellerDashboard() {
  const [data, setData] = useState<Dash | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api<Dash>('/v1/seller/dashboard').then(setData).catch(setError);
    // The account is a side note on this page, not the page — a failure to
    // load it must not blank the dashboard.
    api<Account>('/v1/seller/account').then(setAccount).catch(() => setAccount(null));
  }, []);

  if (error) return <Page title="Dashboard"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Dashboard"><Spinner /></Page>;

  const needsAttention = data.pipeline.failed + data.action_required.open_returns;

  return (
    <Page
      title="Dashboard"
      actions={<Link className="btn primary" to="/seller/new">New delivery</Link>}
    >
      {account?.blocked ? (
        <div className="note warn" style={{ marginBottom: 16, borderColor: 'var(--rust)' }}>
          <strong>New bookings are on hold — the account is at its credit limit.</strong>
          <div className="hint" style={{ marginTop: 3 }}>
            {money(account.outstanding_minor)} outstanding against a {money(account.credit_limit_minor)} limit.
            Parcels you book now are saved and released as soon as the account is settled, so nothing is lost —
            but they will not move until then.
          </div>
        </div>
      ) : null}

      {needsAttention > 0 ? (
        <div className="note warn" style={{ marginBottom: 16 }}>
          <strong>{needsAttention} shipment{needsAttention === 1 ? '' : 's'} need your decision.</strong>
          <div className="hint" style={{ marginTop: 3 }}>
            Failed deliveries and open returns are waiting on you — each one has a cost attached.
          </div>
        </div>
      ) : null}

      <div className="grid g4x">
        <Stat icon={<Icon.package />} hue="blue" label="Created today" value={data.today.created} />
        <Stat icon={<Icon.clock />} hue="amber" label="Awaiting pickup" value={data.pipeline.awaiting_pickup} />
        <Stat icon={<Icon.truck />} hue="violet" label="In transit" value={data.pipeline.in_transit} />
        <Stat icon={<Icon.send />} hue="teal" label="Out for delivery" value={data.pipeline.out_for_delivery} />
        <Stat icon={<Icon.checkCircle />} hue="pine" label="Delivered" value={data.pipeline.delivered} tone="good" />
        <Stat
          icon={<Icon.alert />} hue="rust"
          label="Failed / attempted"
          value={data.pipeline.failed}
          tone={data.pipeline.failed > 0 ? 'alert' : undefined}
        />
      </div>

      <h3 className="sec-h" style={{ margin: 0, marginTop: 22, marginBottom: 10 }}>Money</h3>
      <div className="grid g3">
        <Stat
          icon={<Icon.coins />} hue="amber"
          label="COD not yet settled"
          value={money(data.money.cod_pending_minor)}
          sub={`${data.money.cod_pending_count} parcel${data.money.cod_pending_count === 1 ? '' : 's'} · not payable until the carrier remits`}
        />
        <Stat icon={<Icon.wallet />} hue="pine" label="COD settled" value={money(data.money.cod_settled_minor)} tone="good" />
        <Stat icon={<Icon.trend />} hue="violet" label="Earned this month" value={money(data.money.earned_this_month_minor)}
          sub={`${data.money.delivered_this_month} delivered · ${data.money.on_the_way_parcels ? `${money(data.money.on_the_way_minor)} still on the way` : 'same figure as your Earnings report'}`} />
      </div>

      {account ? (
        <div className="grid g3" style={{ marginTop: 12 }}>
          {(() => {
            // Delivered and finished parcels only: a COD parcel still on the
            // road is paid at the door, so it is never part of what is due.
            const posted = BigInt(account.payable_now_minor ?? account.balance_minor);
            const road = BigInt(account.on_the_way_minor ?? '0');
            return (
              <Stat
                icon={<Icon.wallet />} hue={posted >= 0n ? 'pine' : 'rust'}
                label={posted >= 0n ? 'We owe you' : 'You owe us'}
                value={money((posted < 0n ? -posted : posted).toString())}
                sub={road < 0n ? `${money((-road).toString())} more on parcels still on the road — not due yet` : 'Delivered and returned parcels — settled ones drop out'}
              />
            );
          })()}
          {BigInt(account.counter_cash.collected_minor) > 0n ? (
            <Stat
              icon={<Icon.coins />} hue="amber"
              label="Cash you are holding for us"
              value={money(account.counter_cash.still_held_minor ?? account.counter_cash.owed_minor)}
              sub={`${money(account.counter_cash.owed_minor)} ours of ${money(account.counter_cash.collected_minor)} taken at the counter${BigInt(account.counter_cash.paid_in_minor ?? '0') > 0n ? ` · ${money(account.counter_cash.paid_in_minor!)} already paid in` : ''}`}
            />
          ) : null}
          {account.has_limit ? (
            <Stat
              icon={<Icon.coins />} hue={account.blocked ? 'rust' : 'blue'}
              label="Credit left"
              value={money(account.available_minor ?? '0')}
              tone={account.blocked ? 'alert' : undefined}
              sub={`of a ${money(account.credit_limit_minor)} limit`}
            />
          ) : null}
        </div>
      ) : null}
      {account && BigInt(account.counter_cash.collected_minor) > 0n ? (
        <p className="hint" style={{ marginTop: 8 }}>
          When a sender pays the delivery charge at your counter, that money sits in your till until the next
          settlement nets it off. Your own margin inside it is yours — the rest is ours.{' '}
          <Link to="/seller/cod#counter-cash">See the parcels</Link>.
        </p>
      ) : null}

      <h3 className="sec-h" style={{ margin: 0, marginTop: 22, marginBottom: 10 }}>All shipments by status</h3>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Status</th><th style={{ textAlign: 'right' }}>Count</th><th></th></tr></thead>
          <tbody>
            {data.by_status.length === 0 ? (
              <tr><td colSpan={3} className="empty">No shipments yet. Create your first delivery.</td></tr>
            ) : data.by_status.map((s) => (
              <tr key={s.status}>
                <td>{s.label}</td>
                <td className="num">{s.count}</td>
                <td style={{ width: 90 }}>
                  <Link className="btn sm" to={`/seller/shipments?status=${s.status}`}>View</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Page>
  );
}
