import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMeta, useSite } from '../../components/PublicLayout';

// ═══ Contact ════════════════════════════════════════════════════════════

export function Contact() {
  useMeta('Contact', 'Get in touch with the LEOEX team.');
  const site = useSite();
  const [sent, setSent] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', subject: 'general', message: '' });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // No inbound-message endpoint is built yet. Rather than pretend the form
    // works and drop the message on the floor, it composes a mail the person
    // actually sends — which is honest and still gets them an answer.
    const to = site?.company.email || 'hello@leoex.lk';
    const body = `From: ${form.name} <${form.email}>\nTopic: ${form.subject}\n\n${form.message}`;
    window.location.href =
      `mailto:${to}?subject=${encodeURIComponent(`[${form.subject}] ${form.name}`)}&body=${encodeURIComponent(body)}`;
    setSent(true);
  };

  return (
    <>
      <section className="hero-x" style={{ padding: '48px 0 40px' }}>
        <div className="wrap">
          <div className="kicker">Contact</div>
          <h1 style={{ fontSize: 'clamp(28px,4.4vw,42px)' }}>Talk to a person</h1>
          <p className="lede" style={{ marginBottom: 0 }}>
            Tracking a parcel? Use the tracking page — it is faster than we are.
          </p>
        </div>
      </section>

      <section className="sec">
        <div className="wrap hero-grid" style={{ alignItems: 'start' }}>
          <form className="fcard" onSubmit={submit}>
            <h3 style={{ marginBottom: 14 }}>Send a message</h3>
            {sent ? (
              <div className="note">
                <strong>Your mail app should have opened.</strong>
                <div className="hint" style={{ marginTop: 4 }}>
                  If it did not, write to {site?.company.email || 'hello@leoex.lk'} directly.
                </div>
              </div>
            ) : null}
            <label className="f"><span>Your name</span>
              <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="f"><span>Email</span>
              <input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </label>
            <label className="f"><span>What is this about?</span>
              <select value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })}>
                <option value="general">General enquiry</option>
                <option value="seller">Becoming a seller</option>
                <option value="delivery">A specific delivery</option>
                <option value="billing">Billing or settlement</option>
                <option value="partnership">Courier partnership</option>
              </select>
            </label>
            <label className="f"><span>Message</span>
              <textarea rows={5} required value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} />
            </label>
            <button className="btn primary" style={{ width: '100%', justifyContent: 'center' }}>Send</button>
          </form>

          <div>
            <div className="fcard" style={{ marginBottom: 14 }}>
              <h3>Tracking a parcel?</h3>
              <p>The tracking page answers this instantly, at any hour.</p>
              <Link to="/track" className="btn sm" style={{ marginTop: 12 }}>Track a parcel →</Link>
            </div>
            <div className="fcard" style={{ marginBottom: 14 }}>
              <h3>Already a seller?</h3>
              <p>Raise it from inside your dashboard — we can see the parcel and the account, so it gets resolved faster.</p>
              <Link to="/login" className="btn sm" style={{ marginTop: 12 }}>Sign in →</Link>
            </div>
            <div className="fcard">
              <h3>Reach us directly</h3>
              <dl className="kv" style={{ marginBottom: 0 }}>
                {site?.company.email ? <><dt>Email</dt><dd>{site.company.email}</dd></> : null}
                {site?.company.phone ? <><dt>Phone</dt><dd>{site.company.phone}</dd></> : null}
                {site?.company.address ? <><dt>Address</dt><dd>{site.company.address}</dd></> : null}
              </dl>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

// ═══ FAQ ════════════════════════════════════════════════════════════════

const GROUPS: [string, [string, string][]][] = [
  ['Tracking a parcel', [
    ['Where do I find my tracking number?', 'It is in the SMS or message the shop sent you when they dispatched. It looks like LEO-2026-000458. Dashes and capitals do not matter — leo2026000458 works too.'],
    ['My tracking number is not found.', 'If the shop dispatched it in the last few minutes, give it a moment. If it still does not work, the number may have been typed with a wrong digit — check it against the original message, then contact the shop you bought from.'],
    ['The status has not changed in two days.', 'Movement between hubs is not always scanned. If nothing has changed for longer than the expected delivery window, contact the shop — they can raise it with us and we chase the courier.'],
    ['Can I change the delivery address?', 'Contact the shop you bought from. They can request an address correction through their dashboard. We cannot change a delivery on a customer’s instruction alone, because we have no way to verify who is asking.'],
    ['I missed the delivery.', 'The courier will normally attempt again. After the final attempt the parcel goes back to the shop, and they decide what happens next.'],
  ]],
  ['Cash on delivery', [
    ['How much do I pay at the door?', 'The exact amount is on the tracking page and on the parcel label. Have it ready in cash — riders often cannot make change for large notes.'],
    ['Can I pay by card at the door?', 'Not currently. Cash on delivery means cash.'],
    ['Can I open the parcel before paying?', 'That is the shop’s policy, not ours. Ask them before the parcel is dispatched.'],
  ]],
  ['Selling with LEOEX', [
    ['What does it cost to join?', 'Nothing. No setup fee and no monthly fee on Standard. You pay per delivery and see the price before confirming each one.'],
    ['How long does approval take?', 'Usually one business day. We verify your business details and bank account before enabling cash on delivery, because that is us handling your money.'],
    ['Do I have to commit to a volume?', 'No. There is no minimum and no contract term.'],
    ['When do I get my COD money?', 'On your settlement cycle — daily, weekly or monthly. Money is released once the courier has remitted it and it has been reconciled. That gap protects you: if a courier pays us late, it does not silently become your loss.'],
    ['Which courier will carry my parcel?', 'Whichever you choose. You see every courier that can service the route with its price and transit time, or you set a standing rule and we choose.'],
    ['Can I use my own courier account?', 'On the Enterprise plan, yes — talk to us.'],
    ['Do you integrate with my website?', 'API access is available on Enterprise. Shopify and WooCommerce plugins are on the roadmap.'],
  ]],
  ['Returns and problems', [
    ['A delivery failed. What now?', 'It appears in your action queue with the courier’s reason. You choose: reattempt, correct the address, or accept the return. Return charges are shown before you decide.'],
    ['Who pays for a return?', 'Normally the seller, at a configured proportion of the outbound charge. Where the courier is at fault — damage, loss, an unattempted delivery — the charge is waived and we claim from the courier.'],
    ['My parcel was damaged.', 'Report it from your dashboard within the claim window with photos. We raise it with the courier and keep you informed.'],
  ]],
];

export function Faq() {
  useMeta('FAQ', 'Answers about tracking, cash on delivery, selling and returns.');
  return (
    <>
      <section className="hero-x" style={{ padding: '48px 0 40px' }}>
        <div className="wrap">
          <div className="kicker">FAQ</div>
          <h1 style={{ fontSize: 'clamp(28px,4.4vw,42px)' }}>Questions, answered plainly</h1>
        </div>
      </section>
      <section className="sec">
        <div className="wrap tight">
          {GROUPS.map(([group, items]) => (
            <div key={group} style={{ marginBottom: 30 }}>
              <h2 className="sec-title" style={{ fontSize: 20, marginBottom: 14 }}>{group}</h2>
              <div className="faq">
                {items.map(([q, a]) => (
                  <details key={q}><summary>{q}</summary><div className="a">{a}</div></details>
                ))}
              </div>
            </div>
          ))}
          <div className="fcard">
            <h3>Still stuck?</h3>
            <p>If your question is about a specific parcel, the shop you bought from can see more than we can tell you directly.</p>
            <Link to="/contact" className="btn sm" style={{ marginTop: 12 }}>Contact us →</Link>
          </div>
        </div>
      </section>
    </>
  );
}

// ═══ Legal ══════════════════════════════════════════════════════════════

export function Terms() {
  useMeta('Terms of service', 'The terms under which LEOEX provides delivery services.');
  const site = useSite();
  return (
    <>
      <section className="hero-x" style={{ padding: '48px 0 36px' }}>
        <div className="wrap">
          <div className="kicker">Legal</div>
          <h1 style={{ fontSize: 'clamp(26px,4vw,38px)' }}>Terms of service</h1>
          <p className="lede" style={{ marginBottom: 0 }}>Last updated 27 August 2026.</p>
        </div>
      </section>
      <section className="sec">
        <div className="wrap tight prose">
          <div className="note warn" style={{ marginBottom: 22 }}>
            <strong>This is a working draft, not legal advice.</strong> Have a qualified lawyer
            review and adapt it to Sri Lankan law before you rely on it commercially.
          </div>

          <h2>1. Who we are</h2>
          <p>
            {site?.company.name ?? 'LEOEX'} (“we”, “us”) operates a delivery aggregation platform.
            We arrange for parcels to be carried by third-party courier companies. We are not
            ourselves the carrier.
          </p>

          <h2>2. Accounts</h2>
          <p>
            Seller accounts require approval. You are responsible for the accuracy of the business
            and bank details you provide, and for everything done under your account and by staff
            you grant access to. Tell us immediately if you believe your credentials are compromised.
          </p>

          <h2>3. Bookings and pricing</h2>
          <p>
            The price shown at the moment you confirm a delivery is the price that applies to it.
            Later rate changes do not affect confirmed shipments. Prices depend on the weight,
            dimensions, destination and declared value you provide; if a parcel is found to differ
            materially from what was declared, the carrier may reweigh it and the charge may be
            adjusted.
          </p>

          <h2>4. Prohibited items</h2>
          <p>
            You may not ship anything unlawful, dangerous, or prohibited by the carrier or by the
            destination country — including but not limited to narcotics, weapons, explosives,
            corrosives, live animals, currency and counterfeit goods. You are responsible for
            knowing what your destination prohibits.
          </p>

          <h2>5. Cash on delivery</h2>
          <p>
            Where you enable cash on delivery, the carrier collects the amount you specify from the
            recipient. Funds are payable to you after the carrier has remitted them to us and the
            remittance has been reconciled, on the settlement cycle set on your account. We deduct
            delivery charges, handling fees and any agreed adjustments before payout.
          </p>

          <h2>6. Delivery attempts, failures and returns</h2>
          <p>
            Carriers attempt delivery a limited number of times. Where delivery fails, the parcel is
            returned to your registered return address and a return charge applies at the rate
            configured on your account. Where the failure is the carrier’s fault, the return charge
            is waived.
          </p>

          <h2>7. Loss and damage</h2>
          <p>
            Claims for loss or damage must be raised within the claim window shown in your dashboard.
            Liability is limited to the declared value of the parcel or the carrier’s liability
            limit, whichever is lower, unless additional insurance was purchased. We do not accept
            liability for consequential loss, including lost sales or reputational harm.
          </p>

          <h2>8. Transit times</h2>
          <p>
            Transit times are estimates provided by carriers and are not guarantees. Weather,
            customs, industrial action and events outside our control may delay delivery.
          </p>

          <h2>9. Suspension</h2>
          <p>
            We may suspend an account for non-payment, suspected fraud, repeated prohibited-item
            breaches, or abuse of our staff or carriers. Where we suspend an account we will tell
            you why.
          </p>

          <h2>10. Changes</h2>
          <p>
            We may change these terms. Material changes will be notified to the email on your
            account before they take effect.
          </p>

          <h2>11. Contact</h2>
          <p>Questions about these terms: {site?.company.email ?? 'hello@leoex.lk'}.</p>
        </div>
      </section>
    </>
  );
}

export function Privacy() {
  useMeta('Privacy policy', 'How LEOEX collects, uses and protects personal data.');
  const site = useSite();
  return (
    <>
      <section className="hero-x" style={{ padding: '48px 0 36px' }}>
        <div className="wrap">
          <div className="kicker">Legal</div>
          <h1 style={{ fontSize: 'clamp(26px,4vw,38px)' }}>Privacy policy</h1>
          <p className="lede" style={{ marginBottom: 0 }}>Last updated 27 August 2026.</p>
        </div>
      </section>
      <section className="sec">
        <div className="wrap tight prose">
          <h2>What we collect</h2>
          <h3>From sellers</h3>
          <ul>
            <li>Business name, registration number, owner name, NIC where required</li>
            <li>Contact details and pickup addresses</li>
            <li>Bank account details, for settlement</li>
            <li>Login credentials, stored only as a one-way hash</li>
            <li>Activity in the platform, including IP address and device</li>
          </ul>
          <h3>From recipients</h3>
          <ul>
            <li>Name, phone number and delivery address, supplied by the seller</li>
            <li>Delivery events recorded by carriers</li>
            <li>Where you use the customer app: your account details and saved addresses</li>
          </ul>

          <h2>Why we hold it</h2>
          <p>
            To arrange and track deliveries, to collect and settle cash on delivery, to provide
            support, to detect fraud, and to meet legal record-keeping obligations. We do not sell
            personal data, and we do not use it for advertising.
          </p>

          <h2>Who we share it with</h2>
          <p>
            <strong>Carriers</strong> receive the recipient’s name, address and phone number, because
            they cannot deliver without them. <strong>Sellers</strong> see the recipients of their own
            shipments and nobody else’s. <strong>Service providers</strong> — SMS, email and hosting —
            process data on our instructions only. We disclose data to authorities where legally
            required.
          </p>

          <h2>How long we keep it</h2>
          <p>
            Shipment and financial records are retained for seven years to meet accounting and tax
            obligations. Operational logs are retained for a shorter period and then purged.
            Deleting an account does not delete financial records we are required to keep.
          </p>

          <h2>How we protect it</h2>
          <ul>
            <li>Encrypted in transit and at rest</li>
            <li>Bank account numbers and courier credentials encrypted at the column level</li>
            <li>Access limited by role, and every access to sensitive data recorded</li>
            <li>Financial and audit records are append-only and cannot be altered after the fact</li>
          </ul>

          <h2>Your rights</h2>
          <p>
            You may ask what we hold about you, ask for it to be corrected, and ask for deletion
            where we are not legally required to keep it. Write to {site?.company.email ?? 'hello@leoex.lk'}.
            If you are a delivery recipient, note that the seller who shipped to you is the origin of
            your details — you may need to contact them as well.
          </p>

          <h2>Cookies</h2>
          <p>
            We use browser storage to keep you signed in and to remember preferences. We do not use
            advertising or third-party tracking cookies.
          </p>

          <h2>Mobile apps</h2>
          <p>
            This policy also covers the <strong>LEOEX</strong> customer app and the{' '}
            <strong>LEOEX Seller</strong> app published on Google Play.
          </p>
          <h3>LEOEX (customer app)</h3>
          <ul>
            <li>No account or sign-in is required. Tracking numbers you look up, and any name or
              addresses you save, are stored only on your device and can be cleared by uninstalling
              the app or clearing its data.</li>
            <li>When you track a parcel the tracking number is sent to our servers to fetch its status.
              Our servers record the request, including your IP address, in short-lived operational logs.</li>
            <li><strong>Camera:</strong> used only to scan a barcode or QR code on a parcel label,
              and only while you have the scanner open. Images are processed on the device and are
              never stored or uploaded.</li>
            <li><strong>Maps:</strong> the live tracking map loads map tiles from OpenStreetMap, which
              receives your IP address and the app’s user agent as part of that request. No
              location permission is requested and your device location is never collected.</li>
          </ul>
          <h3>LEOEX Seller (seller app)</h3>
          <ul>
            <li>Sign-in uses the same seller account as the web portal; the data handled is the same as
              described under “From sellers” above.</li>
            <li>Sign-in tokens are stored on the device to keep you signed in and are removed when you
              sign out.</li>
            <li>Printing labels uses the Android print service on your device; label contents are not
              sent to any third party by us.</li>
          </ul>
          <p>Neither app contains advertising or third-party analytics SDKs.</p>

          <h2>Deleting your data</h2>
          <p>
            Sellers may request account deletion at <Link to="/delete-account">leoex.lk/delete-account</Link> or by
            emailing {site?.company.email ?? 'hello@leoex.lk'} from the registered address; we close the account and remove personal data that we are not
            legally required to retain within 30 days. Customer app data lives on your device — uninstall
            the app to remove it.
          </p>

          <h2>Changes to this policy</h2>
          <p>
            We will post any changes on this page and update the date at the top. Material changes
            affecting sellers are also announced by email.
          </p>

          <h2>Contact</h2>
          <p>
            Questions about this policy: {site?.company.email ?? 'hello@leoex.lk'}.
          </p>
        </div>
      </section>
    </>
  );
}

// ═══ Account deletion ═══════════════════════════════════════════════════
// Google Play requires a public page describing how a user of an app with
// sign-in (the seller app) can request account deletion. Same honest
// mailto pattern as Contact — there is no inbound-message endpoint yet.

export function DeleteAccount() {
  useMeta('Delete your account', 'How to request deletion of your LEOEX seller account and the data we hold.');
  const site = useSite();
  const to = site?.company.email ?? 'hello@leoex.lk';
  const [sent, setSent] = useState(false);
  const [form, setForm] = useState({ business: '', email: '', phone: '', reason: '' });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body =
      `Please delete my LEOEX seller account.\n\n` +
      `Business name: ${form.business}\nRegistered email: ${form.email}\nRegistered phone: ${form.phone}\n` +
      (form.reason ? `\nReason (optional): ${form.reason}\n` : '') +
      `\nI understand that open shipments must be completed and any outstanding settlement paid out before the account is closed.`;
    window.location.href =
      `mailto:${to}?subject=${encodeURIComponent(`[account-deletion] ${form.business}`)}&body=${encodeURIComponent(body)}`;
    setSent(true);
  };

  return (
    <>
      <section className="hero-x" style={{ padding: '48px 0 36px' }}>
        <div className="wrap">
          <div className="kicker">Your data</div>
          <h1 style={{ fontSize: 'clamp(26px,4vw,38px)' }}>Delete your account</h1>
          <p className="lede" style={{ marginBottom: 0 }}>
            For sellers using the LEOEX Seller app or the web portal. The LEOEX customer app has no
            account — uninstalling it removes everything it stored on your device.
          </p>
        </div>
      </section>

      <section className="sec">
        <div className="wrap hero-grid" style={{ alignItems: 'start' }}>
          <div className="prose">
            <h2>How it works</h2>
            <ol>
              <li>Send the request below from the email address registered on your seller account, or
                write to {to} with your business name and registered phone number.</li>
              <li>We confirm the request by replying to the registered email, so nobody else can close
                your account.</li>
              <li>Open shipments are completed or returned and any cash-on-delivery balance owed to you
                is settled. This normally takes one settlement cycle.</li>
              <li>The account is closed and personal data is deleted within <strong>30 days</strong> of
                confirmation. You receive an email when it is done.</li>
            </ol>

            <h2>What is deleted</h2>
            <ul>
              <li>Your login and password hash — you can no longer sign in to the portal or the app</li>
              <li>Owner name, contact details, pickup addresses and saved recipient contacts</li>
              <li>Bank account details used for settlement</li>
              <li>Notification preferences, device sign-in tokens and activity logs</li>
            </ul>

            <h2>What we keep, and for how long</h2>
            <ul>
              <li><strong>Shipment and financial records</strong> (invoices, settlements, COD ledger
                entries) for <strong>seven years</strong>, because Sri Lankan accounting and tax law
                requires it. They are kept under a closed-account reference, not your login.</li>
              <li><strong>Recipient names, addresses and phone numbers</strong> on completed shipments
                stay with those shipment records for the same period; they are needed to answer
                delivery disputes and courier claims.</li>
              <li><strong>Fraud and dispute records</strong>, where a case is open, until it is resolved.</li>
            </ul>
            <p>
              Nothing retained is used for marketing, and it is never shared except with authorities
              where legally required. See the <Link to="/privacy-policy">privacy policy</Link> for
              the full picture.
            </p>

            <h2>Deleting data without closing the account</h2>
            <p>
              You can remove saved recipient contacts and pickup addresses yourself from the seller
              dashboard at any time. Signing out of the seller app removes the sign-in token from that
              device.
            </p>
          </div>

          <form className="fcard" onSubmit={submit}>
            <h3 style={{ marginBottom: 14 }}>Request deletion</h3>
            {sent ? (
              <div className="note">
                <strong>Your mail app should have opened.</strong>
                <div className="hint" style={{ marginTop: 4 }}>
                  If it did not, email {to} with the same details.
                </div>
              </div>
            ) : null}
            <label className="f"><span>Business name</span>
              <input required value={form.business} onChange={(e) => setForm({ ...form, business: e.target.value })} />
            </label>
            <label className="f"><span>Registered email</span>
              <input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </label>
            <label className="f"><span>Registered phone</span>
              <input type="tel" required value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </label>
            <label className="f"><span>Reason (optional)</span>
              <textarea rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            </label>
            <button className="btn primary" style={{ width: '100%', justifyContent: 'center' }}>Send deletion request</button>
            <p className="hint" style={{ marginTop: 10 }}>
              Opens your mail app with the request addressed to {to}. Send it from the registered address.
            </p>
          </form>
        </div>
      </section>
    </>
  );
}
