import { useState, type ReactNode } from 'react';
import { Link, matchPath } from 'react-router-dom';

/**
 * Plain-language titles, descriptions and "how to use this page" tips for
 * every admin screen, in one place.
 *
 * The owner's complaint was that admins could not understand the panel: page
 * descriptions were written for developers ("access token", "webhook/poll",
 * "specificity decides which rule wins", "rate engine"), a third of the
 * pages had none, and the same thing was called a seller in one menu and a
 * merchant in the next. `Page` looks the current address up here, so a
 * page's words can be fixed without touching the page, and every screen
 * speaks the same courier-office language as the finance guide
 * (merchant, parcel, courier, COD, waybill, payout).
 *
 * `title` replaces the page's own heading; `desc` replaces its description;
 * `tips` adds the collapsible box. A page that passes its own `guide` (the
 * finance pages) keeps it.
 */
export interface PageHelp { title?: string; desc?: ReactNode; tips?: ReactNode[] }

export const HELP: Record<string, PageHelp> = {
  '/admin': { desc: 'Today at a glance: parcels, money and anything waiting for someone to act.' },
  '/admin/guide': {},
  '/admin/live': {
    desc: 'A live map of branches and parcels on the move. Every branch is a pin at its pickup address; the number inside a pin is how many parcels are booked there and still waiting to be collected.',
    tips: [
      <>Tick <b>With parcels waiting only</b> to see just the branches that need a pickup run today.</>,
      <>Click a pin for the branch, its address and phone, and a link to the parcel list.</>,
      <>The <b>Waiting</b> column beside the map adds the counts up per district.</>,
    ],
  },

  // ── Parcels ─────────────────────────────────────────────────────────────
  '/admin/shipments': {
    title: 'Parcels',
    desc: 'Every parcel, newest first. Search by LEOEX tracking number, the courier\'s waybill (AWB) number, or the recipient\'s name or phone.',
    tips: [
      <>Click a <b>tracking number</b> to see the parcel's full history, charges and COD.</>,
      <>Use the <b>status</b> filter to find, for example, everything still <b>At hub</b>.</>,
      <>Tick several parcels to change their status together, for example when a courier sends a list of delivered parcels.</>,
    ],
  },
  '/admin/shipments/new': { title: 'New parcel', desc: 'Book a parcel for a merchant who phoned it in or cannot use their app.' },
  '/admin/alerts': {
    title: 'Order alerts',
    desc: 'Rings like a ride-hailing app the moment a merchant books a parcel or a counter booking is left without a price, and keeps ringing until someone presses Got it. Leave it open on a spare screen or phone.',
    tips: [
      <>Press <b>Alarm on</b> once on each computer that should ring — browsers do not play sound until you have clicked.</>,
      <>Allow <b>desktop notifications</b> so a pop-up appears even when this tab is hidden.</>,
      <>New parcels are marked <b>NEW</b> in the list. Click the tracking number to open the parcel.</>,
      <>Tick <b>Chime every 2 min</b> if parcels waiting for pickup should keep nagging until they are collected.</>,
    ],
  },
  '/admin/pending-orders': {
    title: 'Needs a price',
    desc: 'Parcels taken in at a counter that the system could not price — almost always because the delivery town is not in a delivery zone yet.',
    tips: [
      <>Open one, check the town, and choose the right town or set the price. It then becomes a normal parcel.</>,
      <>The sender gets the tracking number by SMS as soon as it is priced.</>,
      <>If the same town keeps appearing, add it to a zone under <Link to="/admin/cities">Cities</Link> so it is priced automatically next time.</>,
    ],
  },
  '/admin/manual': {
    title: 'Book by hand',
    desc: 'Parcels for couriers that have no automatic connection. A person books each one on the courier\'s own system.',
    tips: [
      <>Each parcel already has a LEOEX tracking number, a price and a label. Only the courier's own waybill number is missing.</>,
      <>Book it with the courier, then enter the courier's waybill number here to finish it.</>,
      <>Daraz Express: press <strong>Prepare Excel</strong> to get Daraz's bulk-import file filled with every waiting parcel. Upload it in the DEX OMS, then upload the waybill PDFs it gives you under <Link to="/admin/waybills">Courier waybills</Link> — the LEOEX tracking number is the order number, so each page finds its parcel.</>,
    ],
  },
  '/admin/waybills': {
    title: 'Courier waybills',
    desc: 'Upload the waybill PDFs Daraz gives you. Each page is matched to its parcel by the order number printed on it, and the waybill number is saved at the same time.',
  },
  '/admin/pickups': {
    title: 'Pickups',
    desc: 'Collections booked with couriers, one per branch. Marking a pickup as collected marks every parcel on it as picked up.',
  },
  '/admin/tracking-events': {
    title: 'Tracking history',
    desc: 'Every scan and status change for every parcel, newest first. "Courier update" came from the courier; "Staff" was entered by someone here.',
  },
  '/admin/failed': {
    title: 'Failed deliveries',
    desc: 'Parcels the rider could not deliver.',
    tips: [
      <><b>Delivery attempted</b>: the courier will try again. Call the recipient now — this is the cheapest moment to save the delivery.</>,
      <><b>Failed</b>: the parcel will go back to the merchant, and the return charge applies.</>,
    ],
  },
  '/admin/returns': {
    title: 'Returns',
    desc: 'Parcels going back to the merchant.',
    tips: [
      <>Accept a return, then mark it <b>Received back</b> when the merchant has the parcel.</>,
      <>If the <b>courier caused</b> the return (lost, damaged, their mistake), use <b>Waive fee</b>. The merchant is not charged, and LEOEX claims from the courier instead.</>,
    ],
  },
  '/admin/cancellations': {
    title: 'Cancellation requests',
    desc: 'Merchants asking to cancel a parcel before pickup.',
    tips: [
      <><b>Approve</b> cancels the parcel, reverses its charges and tells the courier.</>,
      <><b>Reject</b> leaves the parcel as it is and sends the merchant your reason.</>,
    ],
  },

  // ── Merchants ───────────────────────────────────────────────────────────
  '/admin/sellers': {
    title: 'Merchants',
    desc: 'Every business that books parcels with LEOEX. Open one to see its details, pricing plan, bank account, statements and earnings.',
  },
  '/admin/seller-applications': {
    title: 'New merchant applications',
    desc: 'Businesses that signed up and are waiting for a decision.',
    tips: [
      <>Open the application and check the documents (NIC or BR) and the bank account.</>,
      <>Approve and choose the merchant's <b>pricing plan</b> in the same step. They can book as soon as they are approved.</>,
      <>Reject with a reason if something is wrong. The merchant sees the reason.</>,
    ],
  },
  '/admin/finance-desk': { title: 'Finance desk', desc: 'The finance start page: what needs doing today, and every finance report in one place.' },
  '/admin/app-banner': { title: 'App banner', desc: 'The picture at the top of the app home screen. Upload it at 1200 × 500 px, choose who sees it, and switch it on or off.' },
  '/admin/overdue': { title: 'Overdue payments', desc: 'Merchants who owe LEOEX money and how long they have owed it. Send a payment notice, then record the money when it arrives.' },
  '/admin/branches': { title: 'Merchant branches', desc: 'Every shop or counter a merchant sends parcels from. Each branch has its own pickup address, contact and staff.' },
  '/admin/delivery-map': { title: 'Merchant map', desc: 'Every merchant branch on the map. Click a pin to open that branch, or a district to zoom in. The Zones & cities tab lists every city with its zone, and which cities have a merchant branch and which do not.' },
  '/admin/seller-agreement': {
    title: 'Merchant agreement',
    desc: 'The agreement for a merchant to sign: LEOEX terms, their details and the rates they will be charged. Choose the merchant, fill in anything missing, then save it as a PDF.',
  },
  '/admin/seller-staff': { title: 'Merchant staff', desc: 'People who can log in to a merchant account. Each person sees only their own branch\'s parcels.' },

  // ── Couriers ────────────────────────────────────────────────────────────
  '/admin/carriers': {
    title: 'Couriers',
    desc: 'The delivery companies LEOEX sends parcels with, such as Daraz Express. Open one to change its settings. Login details for a courier can only be changed by a Super Admin.',
  },
  '/admin/carrier-services': {
    title: 'Courier services',
    desc: 'The delivery options each courier offers, such as standard or express. A courier needs at least one active service before it can get parcels.',
  },
  '/admin/carrier-readiness': {
    title: 'Courier setup check',
    desc: 'For each courier, what is still missing before it can take parcels: services, zones, rates or login details.',
    tips: [<>Work down the red items for a courier until it shows ready. Each item says where to fix it.</>],
  },
  '/admin/carrier-health': {
    title: 'Courier health',
    desc: 'Whether each courier\'s system is answering. A courier that keeps failing is paused automatically and tried again later; meanwhile bookings go to its backup courier, if one is set.',
  },
  '/admin/webhooks': {
    title: 'Courier webhooks',
    desc: 'The web addresses couriers use to send LEOEX live status updates. Give each courier its own address from this page. Technical — usually set up once.',
  },
  '/admin/status-mapping': {
    title: 'Status mapping',
    desc: 'Translates each courier\'s own status words into LEOEX statuses.',
    tips: [<>When a courier sends a status the system does not know, it is listed here. Pick the LEOEX status it means; from then on, updates with that status move parcels correctly.</>],
  },
  '/admin/api-logs': {
    title: 'Courier API log',
    desc: 'Every message sent to a courier\'s system and its reply. Look here when a booking with a courier fails. Passwords are hidden.',
  },

  // ── Pricing ─────────────────────────────────────────────────────────────
  '/admin/pricing': {
    title: 'Pricing plans',
    desc: 'A plan is a price list for a group of merchants: its margins, fees and payout cycle. Every merchant is on one plan.',
    tips: [
      <>Changing a plan changes the price of <b>new</b> parcels for every merchant on it. Parcels already booked keep their price.</>,
      <>To try new prices safely, <b>duplicate</b> a plan. The copy starts inactive until you put merchants on it.</>,
    ],
  },
  '/admin/rate-cards': {
    title: 'Rate cards',
    desc: 'Each courier\'s price list, with versions. Make a draft, add the rates, then publish it. The old version stays for parcels already booked.',
  },
  '/admin/rate-matrix': {
    title: 'Rate matrix',
    desc: 'The main delivery price table: for each zone and weight, what the courier charges us and what LEOEX charges.',
    tips: [<>The difference between the two columns is split between the LEOEX margin and the merchant commission. See the <Link to="/admin/finance-guide">Finance guide</Link> for a worked example.</>],
  },
  '/admin/international-rates': { desc: 'Courier cost for each destination country and weight, with LEOEX\'s markup beside it.' },
  '/admin/rates': {
    title: 'Courier rates',
    desc: 'Each rate line: what a courier charges us for a zone and weight. A rate agreed for one merchant always wins over the general rate.',
  },
  '/admin/pricing/explain': { title: 'How a price is built', desc: 'For one parcel, every delivery company side by side: their cost to us, what the merchant or customer pays, who keeps what, and what happens if it comes back. Same calculation as a real booking.' },
  '/admin/pricing-simulator': {
    title: 'Price checker',
    desc: 'Try a route and a weight to see the price a merchant would be quoted, and which rate it came from. Use it to check a price before a merchant asks.',
  },
  '/admin/platform-margins': { title: 'LEOEX margins', desc: 'What LEOEX adds on top of the courier cost. A price below the minimum margin is refused, never sold at a loss.' },
  '/admin/seller-margins': { title: 'Merchant commission', desc: 'The commission a merchant earns on each parcel, up to the limit set in their pricing plan.' },
  '/admin/cod-fees': { title: 'COD handling fees', desc: 'Charged to the merchant for collecting cash at the door, and taken from their payout. It does not change what the recipient pays.' },
  '/admin/return-fees': { title: 'Return charges', desc: 'Charged when a parcel comes back to the merchant. Not charged when the courier caused the return.' },
  '/admin/pickup-fees': { desc: 'Charged when a courier collects parcels from a merchant\'s branch.' },
  '/admin/insurance-fees': { desc: 'Optional cover, priced on the declared value of the parcel.' },
  '/admin/weight-slabs': { title: 'Weight bands', desc: 'The weight bands prices are set in, for example 0–1 kg and 1–2 kg. Bands must not overlap.' },

  // ── People ──────────────────────────────────────────────────────────────
  '/admin/customers': { title: 'Customers (senders)', desc: 'The people and shops who hand parcels to a merchant or to LEOEX for delivery. Every parcel records who sent it.' },
  '/admin/recipients': { desc: 'People parcels are delivered to. They are added automatically when a parcel is booked for them.' },
  '/admin/tickets': { desc: 'Problems raised by merchants and recipients. Urgent tickets first, then the oldest.' },

  // ── Reports ─────────────────────────────────────────────────────────────
  '/admin/analytics/shipments': { title: 'Parcel report', desc: 'How many parcels got a carrier waybill each month, and how many were delivered or came back.' },
  '/admin/analytics/finance': { title: 'Finance', desc: 'Parcels and money month by month: what was billed, what the couriers cost, what LEOEX kept, and the cash collected.' },
  '/admin/performance': { desc: 'How quickly and how reliably parcels are delivered, by courier and by area.' },
  '/admin/analytics/sellers': { title: 'Merchant report', desc: 'Parcels and results for each merchant: who is growing, who has many returns, and who has not sent anything. Pick "Sent parcels" or "No parcels", then Export CSV for a call list.' },
  '/admin/analytics/carriers': { title: 'Courier report', desc: 'Parcels, delivery speed and returns for each courier.' },

  // ── Settings ────────────────────────────────────────────────────────────
  '/admin/users': { desc: 'Staff who can log in to this panel. Suspending someone logs them out of every device straight away.' },
  '/admin/users/:id/access': { desc: 'One person\'s role, plus permissions added or taken away just for them. Changes apply from their next click.' },
  '/admin/roles': { title: 'Roles & permissions', desc: 'What each staff role can see and do. Give each person only the role their job needs.' },
  '/admin/push': { title: 'Send a notification', desc: 'Send a message to merchants\' or staff phones. Tick SMS only for important messages — every SMS costs money.' },
  '/admin/seller-sms': {
    title: 'SMS to merchants',
    desc: 'Choose merchants with the filters, untick anyone who should not get it, and text them all at once from "LeoEx". Every SMS costs money.',
    tips: [
      'Filters: status, district (from their branch), when they joined, and parcels — for example "never booked a parcel" to remind new merchants, or "nothing in the last 30 days" for ones who went quiet.',
      'Write {business} or {owner} in the message and each merchant gets their own name. Check the preview before sending.',
      'English fits 160 characters in one SMS; one Sinhala or Tamil letter drops that to 70, so the same text can cost two or three SMS.',
      'Merchants whose number is not a mobile are skipped. The same number with the very same words is sent once.',
      'The send carries on in the background. "Recent SMS sends" shows how many went through; open Details to see who failed and why.',
    ],
  },
  '/admin/notifications': { title: 'Message log', desc: 'Every app, SMS, WhatsApp and email message the system has sent, and whether it went through.' },
  '/admin/templates': { title: 'Message templates', desc: 'The wording of the automatic messages sent to merchants and recipients, such as "your parcel is out for delivery".' },
  '/admin/countries': { desc: 'Countries LEOEX delivers to, with their currency and phone code.' },
  '/admin/cities': {
    title: 'Cities & towns',
    desc: 'Every delivery town. A town must be in a delivery zone to be priced; a town without a zone sends its parcels to "Needs a price".',
  },
  '/admin/zones': {
    desc: 'Zones group towns for pricing, such as Colombo, Suburbs and Outstation.',
    tips: [<>There are two kinds: <b>LEOEX zones</b> set the price we charge, and each <b>courier's own zones</b> set what they charge us. Every town is linked to both.</>],
  },
  '/admin/zone-map': { desc: 'The delivery zones on a map of Sri Lanka, by district. Use it to spot a town in the wrong zone. Switch to Seller cities to see only the towns your registered sellers are in.' },
  '/admin/settings': {
    desc: 'Company-wide settings: the bank details shown to merchants, the return policy, maintenance mode and more. Changes apply straight away, so change with care.',
  },
  '/admin/security': { desc: 'Login sessions and security settings. Sign out a lost or shared device from here.' },
  '/admin/audit': { title: 'Activity log', desc: 'Who changed what, and when, for every important action in the panel.' },
};

/** The help entry for an address, matching `/admin/x/:id` style patterns too. */
export function helpFor(pathname: string): PageHelp | null {
  if (HELP[pathname]) return HELP[pathname];
  const clean = pathname.replace(/\/+$/, '');
  return HELP[clean] ?? Object.entries(HELP).find(([p]) => p.includes(':') && matchPath(p, clean))?.[1] ?? null;
}

const KEY = 'leoex.help.closed';
const closedSet = (): Set<string> => {
  try { return new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]); } catch { return new Set(); }
};

/**
 * The collapsible "How to use this page" box. Open until someone closes it;
 * then it stays closed for them on that page (this browser only).
 */
export function HelpBox({ id, title = 'How to use this page', children }: { id: string; title?: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => !closedSet().has(id));
  const remember = (next: boolean) => {
    setOpen(next);
    try {
      const s = closedSet(); if (next) s.delete(id); else s.add(id);
      localStorage.setItem(KEY, JSON.stringify([...s]));
    } catch { /* private mode: just don't remember */ }
  };
  return (
    <details className="pguide" open={open} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; if (o !== open) remember(o); }}>
      <summary><span className="q">?</span>{title}<span className="chev" /></summary>
      <div className="pg-body">
        {children}
        <div className="pg-foot">New here? <Link to="/admin/guide">Read the admin guide →</Link></div>
      </div>
    </details>
  );
}
