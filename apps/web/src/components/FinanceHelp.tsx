import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

/**
 * Plain-language help for the finance screens.
 *
 * The owner's ask: "a person must be able to understand it — admin and
 * anyone". So every finance page opens with a short box saying what the page
 * is for and how to read it, in the words Sri Lankan courier companies use
 * (merchant, COD, delivery charge, remittance, net payable…) rather than
 * accounting words (ledger legs, payable, receivable). The words are defined
 * once, here, and the Finance guide page lists them all.
 *
 * "Merchant" in these screens is the same thing the rest of the panel calls
 * a seller — the shop that books parcels with LEOEX.
 */

export const TERMS: { term: string; aka?: string; means: ReactNode }[] = [
  { term: 'Merchant', aka: 'seller, shop, client', means: 'The business that books parcels with LEOEX. The merchant app and some older screens call it a seller.' },
  { term: 'Recipient', aka: 'receiver, consignee', means: 'The person the parcel is delivered to.' },
  { term: 'COD amount', aka: 'cash on delivery', means: 'The money the rider collects from the recipient at the door. It is the merchant\'s goods price, plus the delivery charge when the recipient pays for delivery.' },
  { term: 'Delivery charge', aka: 'delivery fee, freight', means: 'The price for delivering one parcel. It is split three ways: the courier cost, the LEOEX margin, and the merchant commission.' },
  { term: 'Courier cost', aka: 'carrier charge, freight cost', means: 'What the delivery company (for example Daraz Express) charges LEOEX for carrying the parcel. LEOEX pays this to the courier.' },
  { term: 'LEOEX margin', aka: 'profit, platform margin', means: 'What LEOEX keeps from a parcel after paying the courier and the merchant commission. COD handling fees and return charges are LEOEX income too.' },
  { term: 'Merchant commission', aka: 'seller margin, seller share', means: 'The part of the delivery charge that goes to the merchant for bringing the parcel. It is added to what we pay them.' },
  { term: 'COD handling fee', aka: 'COD fee, COD commission', means: 'A small fee for collecting cash at the door. It is taken from the merchant\'s payout.' },
  { term: 'Return charge', aka: 'return fee, RTS charge', means: 'Charged when a parcel comes back to the merchant (return to sender). The merchant also pays the outbound delivery that the return policy bills.' },
  { term: 'Counter paid', aka: 'sender paid, prepaid', means: 'The sender paid the delivery charge in cash at the merchant\'s counter. That cash belongs to LEOEX, so it is taken from the merchant\'s next payout, or the merchant pays it in.' },
  { term: 'COD remittance', aka: 'COD transfer, courier payment in', means: 'The courier sends the COD it collected to LEOEX. Until then the money is "COD with courier".' },
  { term: 'Net payable', aka: 'net to merchant, payout amount', means: 'What one parcel (or a whole statement) gives the merchant: COD collected − delivery charge − fees + commission. If it is negative, the merchant owes LEOEX.' },
  { term: 'Payout', aka: 'settlement, merchant payment', means: 'LEOEX paying a merchant what it owes them, usually by bank transfer on the merchant\'s payout day. A payout is prepared, approved by a second person, then marked paid with the bank reference.' },
  { term: 'Outstanding', aka: 'receivable, merchant owes us', means: 'Money a merchant owes LEOEX, usually counter-paid delivery charges still in their till.' },
  { term: 'Top-up', aka: 'payment in, deposit slip', means: 'A merchant paying LEOEX what they owe, by uploading a bank slip. When it is approved it is credited to their account.' },
  { term: 'Credit note / Debit note', aka: 'adjustment', means: 'A manual correction on a merchant account. A credit note gives them money; a debit note takes it. It needs a second person to approve it.' },
  { term: 'Courier payable', aka: 'what we owe couriers', means: 'Courier costs LEOEX has not yet paid to the delivery companies.' },
  { term: 'Ledger', aka: 'transactions, books', means: 'The permanent record of every money movement. Nothing in it is edited or deleted; a mistake is fixed by adding a reversing entry.' },
  { term: 'Reconciliation', aka: 'balance check', means: 'The system checking that parcels, payouts, COD and the ledger all agree. Green means every rupee is accounted for.' },
];

interface Guide { title: string; body: ReactNode }

const G: Record<string, Guide> = {
  overview: {
    title: 'How to read this page',
    body: <>
      <p>Every order booked in the dates you pick, and where its money went.</p>
      <ul>
        <li><b>Delivery charge</b> is what was billed for delivery. It is split into <b>courier cost</b> (paid to the delivery company), <b>merchant commission</b> (paid to the merchant) and the <b>LEOEX margin</b> (ours).</li>
        <li><b>LEOEX profit</b> = everything billed − courier cost − merchant commission.</li>
        <li><b>Net payable</b> is what the order adds to the merchant's account. If it is negative, the merchant owes us — usually a delivery charge the sender paid at their counter.</li>
        <li>Only <b>delivered</b> and <b>returned</b> parcels count in the totals. Parcels <b>on the way</b> are shown in grey, and in a separate box as what they will bring if delivered.</li>
        <li>The <b>Right now</b> boxes are today's balances, whatever dates you pick.</li>
      </ul>
    </>,
  },
  profit: {
    title: 'How to read this page',
    body: <>
      <p>LEOEX's margin day by day (or month by month), from the charges as they were booked.</p>
      <ul>
        <li>Each parcel counts on the day it was <b>booked</b>, even if it has not been delivered yet. So this page shows the trend. For exact per-order money, use <Link to="/admin/finance">Overview</Link>.</li>
        <li><b>Courier cost</b> is money we only pass on to the delivery company; it is not our income.</li>
      </ul>
    </>,
  },
  cod: {
    title: 'How to read this page',
    body: <>
      <p>Every cash-on-delivery parcel, and where its cash is now.</p>
      <ul>
        <li><b>Pending</b>: not delivered yet. <b>Collected</b>: the rider has the cash. <b>In remittance / Remitted</b>: the courier is sending it, or has sent it, to LEOEX. <b>Settled</b>: paid out to the merchant.</li>
        <li><b>Ageing</b> is how long the courier has held the cash. Old COD is the first thing to chase with the courier.</li>
      </ul>
    </>,
  },
  statements: {
    title: 'How to read this page',
    body: <>
      <p>One merchant's orders, one line each — the document you can print or send to the merchant.</p>
      <ul>
        <li><b>Net payable</b> = COD collected − delivery charge − fees + commission.</li>
        <li><b>Paid at counter</b>: the sender gave the delivery charge to the merchant in cash, so that line is negative (the merchant holds our money).</li>
        <li><b>Payout</b> shows whether the order has been paid to the merchant yet. <b>Not settled</b> = still waiting for the next payout.</li>
        <li>The print and CSV never show courier cost or LEOEX profit. Tick <b>Show LEOEX columns</b> to see them here.</li>
      </ul>
    </>,
  },
  balances: {
    title: 'How to read this page',
    body: <>
      <p>Each merchant's account right now, and which way the money runs.</p>
      <ul>
        <li><b>Positive balance</b>: LEOEX owes the merchant (usually COD waiting to be paid out).</li>
        <li><b>Negative balance</b>: the merchant owes LEOEX (usually counter-paid delivery charges in their till). This is collected, not paid.</li>
        <li><b>COD with courier</b> is COD not yet sent to us. It is the merchant's money, but we cannot pay it until the courier remits it.</li>
      </ul>
    </>,
  },
  desk: {
    title: 'How to use this page',
    body: <>
      <p>Start here each day. The boxes are in the order to work through them; a green "nothing waiting" means that job is done.</p>
      <ul>
        <li><b>Slips first.</b> A merchant who has paid must be credited before anyone is reminded or suspended.</li>
        <li><b>Monday bill.</b> What merchants owed at the start of Monday is due before 3:00 PM that day.</li>
        <li><b>Reports.</b> Pick the dates once, then download. "Excel (CSV)" opens in Excel; "Print / PDF" opens a page you can print or save as PDF.</li>
      </ul>
    </>,
  },
  receivables: {
    title: 'How to read this page',
    body: <>
      <p>Merchants who owe LEOEX money, with the oldest debt at the top.</p>
      <ul>
        <li><b>Due this Monday</b> is the weekly bill: everything the merchant owed at the start of Monday. It must be paid before <b>3:00 PM</b> that Monday.</li>
        <li>When <b>Auto-suspend</b> is on, a merchant who has not paid by 3:00 PM is suspended (no new bookings) and is reopened by itself as soon as the payment is booked. A merchant whose slip is waiting to be checked is not suspended.</li>
        <li><b>Total payable</b> is what the merchant owes on parcels already delivered or returned — this Monday's bill plus what is building up for next Monday.</li>
        <li><b>Overdue</b> is the part that is older than the payment term (7 days unless changed). Their payments and earnings are taken off the oldest charges first.</li>
        <li><b>On the way</b> is the delivery charge on parcels still moving. It is not payable until they are delivered, so nobody is chased for it.</li>
        <li><b>Notice</b> opens the page the merchant sees: the amount, the parcels it is made of, and how to pay. <b>Send SMS</b> texts them that amount with a link to the same page.</li>
        <li>A merchant with a <b>slip waiting</b> may already have paid. Check the slip before reminding them.</li>
      </ul>
    </>,
  },
  earnings: {
    title: 'How to read this page',
    body: <>
      <p>What each merchant earned with LEOEX in the period.</p>
      <ul>
        <li><b>Earnings</b> = merchant commission − COD handling fees − return charges. They count on the day a parcel is delivered.</li>
        <li><b>Sales delivered</b> is the merchant's own goods value. It is their sale, not LEOEX money.</li>
        <li>Payouts and cash handed in are money changing hands, not profit, so they are shown beside the total and not added into it.</li>
      </ul>
    </>,
  },
  topups: {
    title: 'How to read this page',
    body: <>
      <p>Bank slips merchants uploaded when paying what they owe LEOEX.</p>
      <ul>
        <li>Open the slip and check the money is really in the LEOEX bank account first.</li>
        <li><b>Approve</b> credits the amount to the merchant's account. It shows on their statement, and their outstanding goes down.</li>
        <li><b>Reject</b> with a reason if the money did not arrive or the slip is wrong. The merchant is told.</li>
      </ul>
    </>,
  },
  payoutRun: {
    title: 'How to read this page',
    body: <>
      <p>Paying merchants. Everyone whose payout day has come is listed with what they are owed.</p>
      <ul>
        <li>A parcel is only paid once the <b>courier has remitted its COD</b> to LEOEX. Parcels still waiting are shown as held.</li>
        <li><b>Draft</b> the payouts, a <b>second person approves</b> them, then after the bank transfer you <b>mark as paid</b> with the bank reference.</li>
        <li>A merchant with <b>no bank account</b> cannot be paid until one is added on their page.</li>
      </ul>
    </>,
  },
  settlements: {
    title: 'How to read this page',
    body: <>
      <p>Every payout statement ever made to a merchant.</p>
      <ul>
        <li><b>Draft → Approved → Paid</b>. An approved statement cannot be edited. A mistake is fixed with a credit or debit note on the next one.</li>
        <li><b>Void</b> cancels an unpaid statement. Its parcels go back into the next payout.</li>
      </ul>
    </>,
  },
  ledger: {
    title: 'How to read this page',
    body: <>
      <p>The permanent record of every money movement — deliveries, COD remittances, payouts, courier payments.</p>
      <ul>
        <li>Each line moves an amount from one account to another (<b>from → to</b>).</li>
        <li>Nothing here can be edited or deleted. A correction is a new, reversing line, so the history always stays.</li>
        <li>You normally do not need this page. It is for tracing one payment when someone asks "where did this money go?".</li>
      </ul>
    </>,
  },
  adjustments: {
    title: 'How to read this page',
    body: <>
      <p>Manual corrections on a merchant account.</p>
      <ul>
        <li>A <b>credit note</b> gives the merchant money (for example goodwill for a lost parcel). A <b>debit note</b> takes money (for example a penalty or a missed charge).</li>
        <li>It moves no money until a <b>different person approves</b> it. You cannot approve your own.</li>
        <li>"Record cash" (a merchant paying at the office) also appears here as a credit.</li>
      </ul>
    </>,
  },
  reversals: {
    title: 'How to read this page',
    body: <>
      <p>Money movements that were cancelled — for example the charges of a parcel cancelled before pickup.</p>
      <ul><li>A reversal is a new ledger line that cancels an old one. The old line stays, so you can always see what happened.</li></ul>
    </>,
  },
  reconciliation: {
    title: 'How to read this page',
    body: <>
      <p>The system checks that parcels, COD, payouts and the ledger all agree.</p>
      <ul>
        <li><b>Green</b>: every rupee is accounted for. <b>Red</b>: something is missing or does not match. The line says what, and which parcel.</li>
        <li><b>Repair</b> fixes the problems the system knows how to fix safely. Anything left needs a person to look at it.</li>
        <li>Run it after any money change and before a payout day.</li>
      </ul>
    </>,
  },
  courierProfit: {
    title: 'How to read this page',
    body: <>
      <p>How much LEOEX makes on each delivery company.</p>
      <ul>
        <li><b>Delivery charge</b> is what we billed; <b>courier cost</b> is what the company charges us; the difference, less the merchant commission, is our margin.</li>
        <li>A company with a high return rate or a low margin costs us money even when the volume looks good.</li>
      </ul>
    </>,
  },
  courierPayable: {
    title: 'How to read this page',
    body: <>
      <p>The two balances with each delivery company. They are shown side by side and are not added together.</p>
      <ul>
        <li><b>Courier payable</b>: courier costs we still owe them.</li>
        <li><b>COD with courier</b>: cash they collected for us and have not remitted yet.</li>
        <li>If a courier deducts its costs before remitting COD, both balances go down together when the remittance is imported.</li>
      </ul>
    </>,
  },
  courierPayments: {
    title: 'How to read this page',
    body: <><p>Every payment LEOEX has made to a delivery company for its courier costs, with how it was paid and the reference.</p></>,
  },
};

const KEY = 'leoex.fin-guide.closed';
const closedSet = (): Set<string> => {
  try { return new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]); } catch { return new Set(); }
};

/**
 * The box at the top of a finance page. Open until someone closes it, then
 * it stays closed for them on that page (remembered in this browser only).
 */
export function PageGuide({ id }: { id: keyof typeof G }) {
  const g = G[id];
  const [open, setOpen] = useState(() => !closedSet().has(id));
  if (!g) return null;
  const toggle = (next: boolean) => {
    setOpen(next);
    try {
      const s = closedSet(); if (next) s.delete(id); else s.add(id);
      localStorage.setItem(KEY, JSON.stringify([...s]));
    } catch { /* private mode — just don't remember */ }
  };
  return (
    <details className="pguide" open={open} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; if (o !== open) toggle(o); }}>
      <summary><span className="q">?</span>{g.title}<span className="chev" /></summary>
      <div className="pg-body">
        {g.body}
        <div className="pg-foot">New to these words? <Link to="/admin/finance-guide">Read the finance guide →</Link></div>
      </div>
    </details>
  );
}
