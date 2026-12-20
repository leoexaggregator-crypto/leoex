import { Link } from 'react-router-dom';
import { useMeta, useSite } from '../../components/PublicLayout';

/** Section scaffold shared by every marketing page below the homepage. */
function Head({ kicker, title, lede }: { kicker: string; title: string; lede: string }) {
  return (
    <section className="hero-x" style={{ padding: '48px 0 40px' }}>
      <div className="wrap">
        <div className="kicker">{kicker}</div>
        <h1 style={{ fontSize: 'clamp(28px,4.4vw,42px)', maxWidth: '20ch' }}>{title}</h1>
        <p className="lede" style={{ marginBottom: 0 }}>{lede}</p>
      </div>
    </section>
  );
}

function Cta() {
  return (
    <section className="cta-band">
      <div className="wrap">
        <h2>Start shipping today</h2>
        <p>Register in a few minutes. No setup fee, no monthly commitment.</p>
        <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
          <Link to="/become-a-seller" className="btn" style={{ padding: '10px 20px' }}>Become a seller</Link>
          <Link to="/contact" className="btn ghost" style={{ padding: '10px 20px' }}>Talk to us</Link>
        </div>
      </div>
    </section>
  );
}

// ═══ How it works ═══════════════════════════════════════════════════════

export function HowItWorks() {
  useMeta('How it works', 'From order creation to settlement — how deliveries move through LEOEX.');
  return (
    <>
      <Head kicker="How it works" title="From your shelf to their hand, and the money back"
        lede="Five steps, and what actually happens inside each one." />
      <section className="sec">
        <div className="wrap tight prose">
          {[
            ['01 · Create the order',
             'You enter the recipient, the parcel and the cash to collect. Recipients you have shipped to before are recalled with one tap, and your usual branch, weight and parcel type are already filled in. When a day is heavy, import the lot from a CSV instead.',
             'The address is captured as structured fields — district, city, postal code from a controlled list — rather than a free-text blob. That single decision is why our failed-delivery rate is lower: a rider can find a structured address.'],
            ['02 · Choose the delivery',
             'We price the parcel against every courier that can actually service the route, and show you each one with its real cost and committed transit time. You pick, or you set a standing rule — cheapest, fastest, or a named preference — and never see this screen again.',
             'Couriers that cannot take the parcel are excluded with a reason, not hidden. If DHL will not carry it because the declared value is too high, you are told that, not left wondering.'],
            ['03 · We collect',
             'Print the 4×6 label, request a pickup for the branch, and hand the parcels over against a signed manifest. Nothing about this changes whether the courier has an API or is booked by our desk over the phone.',
             'The label carries our tracking number as the largest element and the courier waybill in small print at the bottom, because the hub clerk needs one and your customer needs the other.'],
            ['04 · Everyone tracks',
             'Courier scans reach us by webhook or by polling and are translated into one plain set of statuses. You, your customer and our support desk are all looking at the same timeline.',
             'When a courier invents a new status code — which happens more often than you would expect — it lands in an operator inbox rather than breaking the timeline. Your customer never sees a gap.'],
            ['05 · Delivered and settled',
             'Cash collected at the door is recorded against the parcel. We chase the courier for the remittance, match it line by line, and pay you on your cycle with an itemised statement.',
             'Money is released to you once the courier has actually paid and the amount has been reconciled — not the moment the parcel is delivered. That gap is deliberate: it is what stops a courier paying late from becoming your cash-flow problem.'],
          ].map(([h, a, b]) => (
            <div key={h} style={{ marginBottom: 30 }}>
              <h2>{h}</h2>
              <p>{a}</p>
              <p style={{ borderLeft: '3px solid var(--pine)', paddingLeft: 14, color: 'var(--ink-2)' }}>{b}</p>
            </div>
          ))}
        </div>
      </section>
      <Cta />
    </>
  );
}

// ═══ Services ═══════════════════════════════════════════════════════════

export function Services() {
  useMeta('Services', 'Local island-wide delivery, international shipping, cash on delivery and returns.');
  return (
    <>
      <Head kicker="Services" title="Everything between the sale and the doorstep"
        lede="Four services, one account, one settlement." />
      <section className="sec">
        <div className="wrap">
          <div className="cards c2">
            {[
              ['Local delivery', '/local-delivery',
               'All 25 districts. Next-day across the Western Province, two to three days island-wide. Multiple couriers per route, so a single courier having a bad week does not become your bad week.'],
              ['International shipping', '/international-delivery',
               'Documents and parcels worldwide through established global carriers, with customs paperwork and landed-cost guidance before you commit.'],
              ['Cash on delivery', '/services',
               'Collected at the door, reconciled against the courier’s remittance, and paid to you on your cycle with a statement itemised per parcel.'],
              ['Returns', '/services',
               'A failed delivery becomes a decision in your queue with the courier’s reason attached — reattempt, correct the address, or take it back. Return charges are configured in advance, never a surprise.'],
            ].map(([h, to, p]) => (
              <div className="fcard" key={h} id={h.toLowerCase().includes('cash') ? 'cod' : undefined}>
                <h3>{h}</h3>
                <p>{p}</p>
                {to !== '/services' ? <Link className="btn sm" to={to} style={{ marginTop: 14 }}>Read more →</Link> : null}
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="sec alt">
        <div className="wrap tight prose">
          <h2>What we are, and what we are not</h2>
          <p>
            We are a delivery aggregator and reseller. We do not own the vans. What we own is the
            layer above them: the tracking identity, the price, the money flow and the support
            relationship. That is a deliberate choice — it means we can put your parcel on
            whichever courier is right for that route today, and change our mind tomorrow, without
            you or your customer noticing anything.
          </p>
          <p>
            We are <strong>not</strong> a warehouse, a fulfilment service or a marketplace. We do not
            hold your stock and we do not sell your products. You pack the parcel; everything after
            that is ours.
          </p>
        </div>
      </section>
      <Cta />
    </>
  );
}

// ═══ Local ══════════════════════════════════════════════════════════════

const DISTRICTS = [
  'Colombo', 'Gampaha', 'Kalutara', 'Kandy', 'Matale', 'Nuwara Eliya', 'Galle', 'Matara',
  'Hambantota', 'Jaffna', 'Kilinochchi', 'Mannar', 'Vavuniya', 'Mullaitivu', 'Batticaloa',
  'Ampara', 'Trincomalee', 'Kurunegala', 'Puttalam', 'Anuradhapura', 'Polonnaruwa',
  'Badulla', 'Monaragala', 'Ratnapura', 'Kegalle',
];

export function LocalDelivery() {
  useMeta('Local delivery', 'Island-wide parcel delivery across all 25 districts of Sri Lanka, with cash on delivery.');
  return (
    <>
      <Head kicker="Local delivery" title="Every district, including the ones others skip"
        lede="Colombo to Jaffna, Point Pedro to Hambantota. Cash on delivery on every route." />
      <section className="sec">
        <div className="wrap">
          <div className="cards c3">
            {[
              ['Zone 1 · Western', '1 working day', 'Colombo, Gampaha, Kalutara. Same-day available on selected routes.'],
              ['Zone 2 · Near provinces', '1–2 working days', 'Kandy, Kurunegala, Galle, Kegalle, Matale, Puttalam.'],
              ['Zone 3 · Outstation', '2–3 working days', 'Matara, Hambantota, Ratnapura, Badulla, Anuradhapura and the hill country.'],
              ['Zone 4 · North & East', '2–4 working days', 'Jaffna, Vavuniya, Batticaloa, Trincomalee, Ampara, Mannar, Mullaitivu.'],
            ].map(([h, t, p]) => (
              <div className="fcard" key={h}>
                <div className="ic">{h.split(' ')[1]}</div>
                <h3>{h}</h3>
                <p style={{ fontFamily: 'var(--mono)', fontSize: 12.5, color: 'var(--pine)', margin: '2px 0 7px' }}>{t}</p>
                <p>{p}</p>
              </div>
            ))}
          </div>
          <p className="hint" style={{ marginTop: 14 }}>
            Transit times are working days from pickup, and are the courier’s committed window —
            the actual price and ETA for your specific parcel are shown before you confirm.
          </p>
        </div>
      </section>
      <section className="sec alt">
        <div className="wrap">
          <h2 className="sec-title" style={{ fontSize: 24 }}>All 25 districts</h2>
          <div className="row" style={{ gap: 7 }}>
            {DISTRICTS.map((d) => <span className="badge" key={d} style={{ fontSize: 12, padding: '5px 10px' }}>{d}</span>)}
          </div>
        </div>
      </section>
      <Cta />
    </>
  );
}

// ═══ International ══════════════════════════════════════════════════════

export function InternationalDelivery() {
  useMeta('International shipping', 'Send documents and parcels worldwide from Sri Lanka, with customs handled.');
  return (
    <>
      <Head kicker="International" title="Worldwide, with the customs part handled"
        lede="Documents and parcels to most countries, priced before you commit." />
      <section className="sec">
        <div className="wrap">
          <div className="cards c3">
            {[
              ['Express', '2–5 days', 'Priority air freight through global carriers. Full tracking, signature on delivery.'],
              ['Economy', '5–12 days', 'Consolidated air or sea-air. Materially cheaper for anything not urgent.'],
              ['Documents', '2–4 days', 'Certificates, contracts and paperwork at document rates rather than parcel rates.'],
            ].map(([h, t, p]) => (
              <div className="fcard" key={h}>
                <h3>{h}</h3>
                <p style={{ fontFamily: 'var(--mono)', fontSize: 12.5, color: 'var(--pine)', margin: '2px 0 7px' }}>{t}</p>
                <p>{p}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="sec alt">
        <div className="wrap tight prose">
          <h2>What you need to know before shipping abroad</h2>
          <p>
            <strong>Duties are usually the recipient’s.</strong> Most destinations charge import
            duty and tax on arrival, payable by whoever receives the parcel. We show an estimate
            before you confirm so you can tell your customer — the single biggest cause of a
            refused international delivery is a duty bill nobody warned them about.
          </p>
          <p>
            <strong>Declare the real value.</strong> Under-declaring to reduce duty is the recipient’s
            problem when customs disagrees, and the parcel is held. We ask for the actual commercial
            value and put it on the paperwork.
          </p>
          <p>
            <strong>Some things cannot go.</strong> Batteries, liquids, perishables, and a long list
            that varies by destination. If your parcel is likely to be refused, the courier will not
            appear as an option for that route rather than taking your money first.
          </p>
          <h3>Included with every international shipment</h3>
          <ul>
            <li>Commercial invoice and customs declaration prepared from your order</li>
            <li>Landed-cost estimate shown before you confirm</li>
            <li>End-to-end tracking on your LEOEX number, not the carrier’s</li>
            <li>Support desk that deals with the carrier so you do not have to</li>
          </ul>
        </div>
      </section>
      <Cta />
    </>
  );
}

// ═══ For sellers ════════════════════════════════════════════════════════

export function ForSellers() {
  useMeta('For sellers', 'Everything an online shop gets with LEOEX — branches, COD, returns, settlements and reports.');
  return (
    <>
      <Head kicker="For online sellers" title="Run every delivery from one screen"
        lede="Built by watching people reconcile courier spreadsheets on a Sunday night." />
      <section className="sec">
        <div className="wrap">
          <div className="cards c2">
            {[
              ['Multiple branches', 'Dispatch from Colombo, Gampaha, Kandy — each with its own pickup address, contact and staff. Choose the branch at order time, or let it default.'],
              ['Staff with real permissions', 'Give a packer the ability to create orders and print labels without showing them your settlement figures. Permissions are per person, not per role guesswork.'],
              ['Order creation that keeps up', 'Recall past recipients, default everything you always repeat, or import a whole day from CSV. The screen is built for the fiftieth parcel, not the first.'],
              ['Courier comparison', 'Real prices, real transit windows, every time. Set a standing rule if you would rather not decide each time.'],
              ['Cash on delivery', 'Collected, reconciled against the courier’s remittance, and paid on your cycle. Short payments are our dispute with the courier, not a deduction from you.'],
              ['Returns that are a decision, not a phone call', 'Failed deliveries arrive in a queue with the reason attached. Reattempt, fix the address, or take it back.'],
              ['Settlements you can audit', 'Every statement itemised per parcel with every fee named. Download as CSV and check it against your own books.'],
              ['Reports that answer real questions', 'Which courier fails most on your routes. Which area returns most. What a delivery actually costs you once fees are counted.'],
            ].map(([h, p]) => (
              <div className="fcard" key={h}><h3>{h}</h3><p>{p}</p></div>
            ))}
          </div>
        </div>
      </section>
      <section className="sec alt">
        <div className="wrap tight prose">
          <h2>What it takes to get started</h2>
          <ol>
            <li>Register your business — a few minutes, online.</li>
            <li>We verify your details and bank account, usually within one business day.</li>
            <li>Add your pickup address and any extra branches.</li>
            <li>Create your first delivery and print the label.</li>
          </ol>
          <p>
            No setup fee, no monthly minimum, no contract term. You pay per delivery, and the price
            is on screen before you confirm each one.
          </p>
        </div>
      </section>
      <Cta />
    </>
  );
}

// ═══ Pricing ════════════════════════════════════════════════════════════

export function Pricing() {
  useMeta('Pricing', 'Transparent per-delivery pricing with no setup fee and no monthly commitment.');
  return (
    <>
      <Head kicker="Pricing" title="You see the price before you confirm. Every time."
        lede="No setup fee. No monthly fee on Standard. No minimum volume." />
      <section className="sec">
        <div className="wrap">
          <div className="plans">
            {[
              { name: 'Standard', price: 'Free', note: 'to join', feature: false, for: 'New and growing shops',
                items: ['Published delivery rates', 'Cash on delivery included', 'Weekly settlement', 'All 25 districts', 'Unlimited branches', 'Email support'] },
              { name: 'Premium', price: '5%', note: 'off published rates', feature: true, for: 'Shops shipping daily',
                items: ['5% discount on delivery rates', 'Lower COD handling fee', 'Twice-weekly settlement', 'Reduced return charges', 'Priority pickup windows', 'Priority support'] },
              { name: 'Enterprise', price: 'Custom', note: 'negotiated', feature: false, for: 'High volume and marketplaces',
                items: ['Rates negotiated per route', 'Daily settlement', 'Dedicated account manager', 'API access for your own system', 'Custom courier routing rules', 'Phone support'] },
            ].map((p) => (
              <div className={`plan ${p.feature ? 'feature' : ''}`} key={p.name}>
                {p.feature ? <span className="tag">Most popular</span> : null}
                <h3>{p.name}</h3>
                <div className="price">{p.price} <small>{p.note}</small></div>
                <p style={{ fontSize: 13, color: 'var(--ink-3)' }}>{p.for}</p>
                <ul>{p.items.map((i) => <li key={i}>{i}</li>)}</ul>
                <Link to="/become-a-seller" className={`btn ${p.feature ? 'primary' : ''}`} style={{ width: '100%', justifyContent: 'center' }}>
                  {p.name === 'Enterprise' ? 'Talk to us' : 'Get started'}
                </Link>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="sec alt">
        <div className="wrap tight prose">
          <h2>How a delivery is priced</h2>
          <p>
            Every quote is built the same way, and you see the whole of it before you confirm:
          </p>
          <div className="tablewrap" style={{ margin: '16px 0' }}>
            <table style={{ minWidth: 0 }}>
              <tbody>
                <tr><td>Courier cost</td><td className="num mono">Rs. 350.00</td><td className="hint">What the courier charges for that route and weight</td></tr>
                <tr><td>Platform margin</td><td className="num mono">Rs. 75.00</td><td className="hint">Our fee for handling it</td></tr>
                <tr><td>Your margin</td><td className="num mono">Rs. 50.00</td><td className="hint">Optional — what you add for your customer</td></tr>
                <tr><td><strong>Customer pays</strong></td><td className="num mono"><strong>Rs. 475.00</strong></td><td className="hint">Shown to you before you confirm</td></tr>
              </tbody>
            </table>
          </div>
          <p>
            Rates vary by zone and weight. A 1 kg parcel within Colombo is not priced like a 5 kg
            parcel to Jaffna, and the quote screen reflects that honestly rather than averaging it.
          </p>
          <h3>Other charges</h3>
          <ul>
            <li><strong>COD handling</strong> — a small percentage of the collected amount, deducted at settlement. Waived on some plans.</li>
            <li><strong>Returns</strong> — a proportion of the outbound charge when a parcel comes back. Configured in advance and shown before you accept a return.</li>
            <li><strong>Insurance</strong> — optional, priced on declared value.</li>
          </ul>
          <p>
            <strong>Once you confirm, the price is fixed.</strong> A rate change tomorrow cannot alter
            what a parcel booked today costs you. That is enforced in the system, not a promise.
          </p>
        </div>
      </section>
      <Cta />
    </>
  );
}

// ═══ About ══════════════════════════════════════════════════════════════

export function About() {
  useMeta('About', 'Why LEOEX exists and how we work.');
  const site = useSite();
  return (
    <>
      <Head kicker="About" title="We sit between the shop and the courier"
        lede="And we take responsibility for the part in between." />
      <section className="sec">
        <div className="wrap tight prose">
          <h2>Why this exists</h2>
          <p>
            Sri Lankan online sellers do not have a courier problem. They have a
            <em> coordination </em> problem. Three courier portals, three tracking formats, three
            settlement spreadsheets, and a customer who just wants to know where their parcel is.
          </p>
          <p>
            LEOEX collapses that into one account. You book once. We choose the courier, own the
            tracking number, chase the cash and pay you on a cycle. When a courier underperforms we
            move your volume without you having to renegotiate anything.
          </p>

          <h2>How we work</h2>
          <h3>Your customer only ever sees one number</h3>
          <p>
            Every parcel gets a LEOEX tracking number at the moment it is created — before we have
            even contacted a courier. It never changes, even if we reroute the parcel to a different
            carrier mid-journey. Courier waybills exist internally so our support desk can chase
            them; your customer never sees one.
          </p>
          <h3>Money is a ledger, not a balance</h3>
          <p>
            Every rupee collected, every fee deducted and every payout is a permanent entry tied to
            a parcel. Nothing is a lump sum you have to take on trust, and nothing can be quietly
            edited afterwards — the database itself refuses.
          </p>
          <h3>We carry the courier risk, not you</h3>
          <p>
            If a courier remits late or short, that is our dispute with them. Your settlement is
            calculated from what was collected, and a shortfall sits in our books as a variance to
            chase — not as a deduction from your payout.
          </p>

          <h2>Where we operate</h2>
          <p>
            All 25 districts of Sri Lanka for local delivery, and{' '}
            {site?.stats.countries ? `${site.stats.countries} countries` : 'a growing list of countries'}{' '}
            for international shipping. We add courier partners continuously; because of how the
            platform is built, a new courier is configuration rather than a rebuild.
          </p>
        </div>
      </section>
      <Cta />
    </>
  );
}
