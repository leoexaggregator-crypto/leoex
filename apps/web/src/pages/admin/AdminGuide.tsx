import { Link } from 'react-router-dom';
import { Page } from '../../components/Shell';

/**
 * Where a new admin starts: what LEOEX is, what to check every day, and how
 * to do the common jobs — each step a link to the page that does it.
 */

type Step = [string, string, string];

const DAILY: Step[] = [
  ['Dashboard', '/admin', 'Look at today\'s numbers and anything flagged in red.'],
  ['Needs a price', '/admin/pending-orders', 'Price every parcel waiting here, so the sender gets a tracking number.'],
  ['Book by hand', '/admin/manual', 'Book waiting parcels with couriers that have no automatic connection, and enter their waybill numbers.'],
  ['Cancellation requests', '/admin/cancellations', 'Approve or reject what merchants asked to cancel.'],
  ['Failed deliveries', '/admin/failed', 'Call recipients of attempted deliveries before they turn into returns.'],
  ['Top-ups (slips)', '/admin/seller-payments', 'Check each uploaded bank slip against the bank account, then approve it.'],
  ['Support tickets', '/admin/tickets', 'Answer urgent tickets first.'],
];

const WEEKLY: Step[] = [
  ['COD', '/admin/cod', 'Chase couriers for COD they have held too long, and enter the remittances they send.'],
  ['Pay merchants', '/admin/payout-run', 'On payout day: prepare the payouts, have a second person approve them, then mark them paid with the bank reference.'],
  ['Courier payable', '/admin/carrier-settlements', 'See what we owe each courier and record the payments we make.'],
  ['Reconciliation', '/admin/balance', 'Check that everything is green. Anything red says what is wrong.'],
];

const HOWTO: [string, Step[]][] = [
  ['Approve a new merchant', [
    ['New merchant applications', '/admin/seller-applications', 'Open the application and check the NIC or BR document and the bank account.'],
    ['Approve', '/admin/seller-applications', 'Approve and choose their pricing plan in the same step.'],
    ['Merchant agreement', '/admin/seller-agreement', 'Print the agreement for them to sign.'],
  ]],
  ['Find a parcel', [
    ['Parcels', '/admin/shipments', 'Search by LEOEX tracking number, the courier\'s waybill number, or the recipient\'s name or phone. Or press Ctrl+K anywhere and type it.'],
  ]],
  ['Give a merchant their statement', [
    ['Merchant statements', '/admin/seller-statements', 'Choose the merchant and the dates, then Print / PDF or Export CSV.'],
  ]],
  ['Change delivery prices', [
    ['Rate matrix', '/admin/rate-matrix', 'Change what the courier charges and what LEOEX charges, per zone and weight.'],
    ['How a price is built', '/admin/pricing/explain', 'For a real parcel: what each delivery company charges us, what the merchant pays, who keeps what, and what a return costs.'],
  ]],
  ['A town cannot be priced', [
    ['Cities & towns', '/admin/cities', 'Find the town and put it in the right delivery zone. Future parcels to it are priced automatically.'],
    ['Needs a price', '/admin/pending-orders', 'Price the parcels that were already waiting.'],
  ]],
  ['Correct a merchant\'s money', [
    ['Credit / debit notes', '/admin/adjustments', 'Add a credit note (give money) or a debit note (take money) with the reason. A second person approves it.'],
  ]],
  ['Add a staff member', [
    ['Admin users', '/admin/users', 'Add the person and give them the role that matches their job.'],
    ['Roles & permissions', '/admin/roles', 'See or change what each role can do.'],
  ]],
];

const Steps = ({ steps }: { steps: Step[] }) => (
  <ol className="ag-steps">
    {steps.map(([name, to, what]) => (
      <li key={name + what}><Link to={to}>{name}</Link><span>{what}</span></li>
    ))}
  </ol>
);

export function AdminGuide() {
  return (
    <Page title="Admin guide" description="Start here. What LEOEX does, what to check every day, and how to do the common jobs.">
      <div className="card">
        <h3 style={{ marginTop: 0 }}>What LEOEX does</h3>
        <p style={{ margin: 0, lineHeight: 1.6, color: 'var(--ink-2)' }}>
          <b>Merchants</b> (shops and online sellers) book parcels with LEOEX. LEOEX hands each parcel to a <b>courier</b> — a
          delivery company such as Daraz Express — which delivers it to the <b>recipient</b> and collects the <b>COD</b> cash.
          The courier sends the COD to LEOEX, LEOEX pays the courier its cost, and pays the merchant what is left minus the delivery
          charge. The difference is LEOEX's profit. The <Link to="/admin/finance-guide">Finance guide</Link> walks through one parcel's money.
        </p>
      </div>

      <div className="grid g2" style={{ marginTop: 14, gap: 14 }}>
        <div className="card"><h3 style={{ marginTop: 0 }}>Every day</h3><Steps steps={DAILY} /></div>
        <div className="card"><h3 style={{ marginTop: 0 }}>Every week (or on payout day)</h3><Steps steps={WEEKLY} /></div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>How do I…</h3>
        <div className="ag-howto">
          {HOWTO.map(([task, steps]) => (
            <details key={task}>
              <summary>{task}</summary>
              <Steps steps={steps} />
            </details>
          ))}
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>Tips</h3>
        <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7, color: 'var(--ink-2)' }}>
          <li>Many pages have a <b>How to use this page</b> box at the top. Click <b>Hide</b> once you know the page.</li>
          <li>Press <b>Ctrl+K</b> (⌘K on a Mac) anywhere to jump to a page or find a parcel or merchant.</li>
          <li>The menu only shows the pages your role allows. If you need something that is missing, ask a Super Admin.</li>
          <li>Merchant payouts and credit / debit notes need a second person to approve them. You cannot approve your own.</li>
        </ul>
      </div>
    </Page>
  );
}
