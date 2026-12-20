import { useState, type FormEvent } from 'react';
import { useReveal } from '../../components/motion';
import { CountUp } from '../../components/Chart';
import { Link, useNavigate } from 'react-router-dom';
import { useMeta, useSite } from '../../components/PublicLayout';
import LankaMap from '../../components/LankaMap';

/** Published Android builds. Bump here with every release — href, filename and small print all derive from it. */
const APPS = {
  // The one LeoEx app (Flutter, lk.leoex) — customers and sellers both. Filed
  // as "customer" because that is the package it updates and the key the
  // app-config update check reads.
  customer: { version: '3.6.1', size: '74 MB', notes: 'New: your weekly bill on the home screen with the parcels it is for and a report to download; local or international delivery on the first booking screen; One app for customers and sellers; new maroon & gold design; book with parcel photos, e-bill by SMS, Bluetooth printing, සිංහල · தமிழ் · English' },
  seller: { version: '2.10.1', size: '2.0 MB', notes: "New LeoEx logo and app icon; profit shown on My rates; Pay LEOEX from the app, Bluetooth counter printing, සිංහල · தமிழ் · English" },
} as const;
const apk = (app: keyof typeof APPS) => `leoex-${app}-${APPS[app].version}.apk`;

// The seller app for a counter machine. Only the seller one is offered here —
// the admin shell is a staff tool and lives in the panel's own settings page.
const DESKTOP = {
  version: '1.0.0',
  win: { file: 'LEOEX-Seller-Setup-1.0.0.exe', size: '80 MB' },
  mac: { file: 'LEOEX-Seller-1.0.0-arm64.zip', size: '94 MB' },
} as const;

const Android = () => <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85a.637.637 0 0 0-.83.22l-1.88 3.24a11.43 11.43 0 0 0-8.94 0L5.65 5.67a.643.643 0 0 0-.87-.2c-.28.18-.37.54-.22.83L6.4 9.48A10.81 10.81 0 0 0 1 18h22a10.81 10.81 0 0 0-5.4-8.52zM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z"/></svg>;
const Check = () => <span className="ck"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" /></svg></span>;

const TILE_ICONS = {
  bike: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M15 6h3l2.5 5M6 17.5l3-8h4l3 8M9 9.5h5"/></svg>,
  cash: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5h.01M18 14.5h.01"/></svg>,
  globe: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18"/></svg>,
  phone: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><rect x="6.5" y="2.5" width="11" height="19" rx="2.2"/><path d="M10.5 18h3"/></svg>,
};

export default function Home() {
  useMeta(
    'Courier and parcel delivery across Sri Lanka',
    'LEOEX Delivery: island-wide parcel delivery with cash on delivery, one tracking number, and weekly payouts for online sellers. Book, track and settle in one place.',
  );
  const site = useSite();
  const navigate = useNavigate();
  const [tn, setTn] = useState('');
  useReveal();

  const track = (e: FormEvent) => {
    e.preventDefault();
    if (tn.trim()) navigate(`/track/${encodeURIComponent(tn.trim())}`);
  };

  const fmt = (n: number) => (n >= 1000 ? `${Math.floor(n / 1000)}K+` : n > 0 ? `${n}+` : '—');
  const Num = ({ n }: { n: number }) => (n >= 1000 ? <>{fmt(n)}</> : n > 0 ? <><CountUp value={n} />+</> : <>—</>);

  return (
    <>
      {/* ── Hero ─────────────────────────────────────────────────────── */}
      <section className="hm">
        <div className="hm-bg" aria-hidden="true"><img src="/img/hero-warehouse.webp" alt="" fetchPriority="high" /></div>
        <div className="wrap hm-in">
          <div>
            <span className="pill"><i className="live-dot" /> Sri Lanka's delivery partner for online sellers</span>
            <h1>Fast. Safe.<br /><em>Trust.</em></h1>
            <div className="hm-rule" aria-hidden="true" />
            <p className="lede">
              Island-wide parcel delivery with cash on delivery on every route. Book in
              seconds, give your customer one tracking number, and get your money paid
              into your bank on a schedule you can check parcel by parcel.
            </p>
            <div className="hm-ctas">
              <Link to="/become-a-seller" className="btn primary xl">Become a seller</Link>
              <Link to="/pricing" className="btn glass xl">See delivery rates</Link>
            </div>
            <div className="hm-proof">
              <span><b><Num n={site?.stats.shipments ?? 0} /></b>parcels delivered</span>
              <span><b>25</b>districts covered</span>
              <span><b>Next day</b>Western Province</span>
              <span><b>COD</b>on every route</span>
            </div>
          </div>
          <form className="trk" onSubmit={track}>
            <div className="trk-k">Live tracking</div>
            <h3>Track your parcel</h3>
            <p>Enter the LEOEX number from your SMS or receipt.</p>
            <input value={tn} onChange={(e) => setTn(e.target.value)} placeholder="LEO-2026-000458" aria-label="Tracking number" spellCheck={false} autoComplete="off" />
            <button className="btn primary" type="submit" disabled={!tn.trim()}>Track now</button>
            <small>Sellers: <Link to="/login">sign in</Link> to see every parcel at once.</small>
          </form>
        </div>
      </section>

      {/* ── Service tiles ────────────────────────────────────────────── */}
      <div className="htiles">
        <div className="wrap">
          <div className="htiles-in">
            {[
              ['bike', 'Island-wide delivery', 'Riders and vans to all 25 districts, Colombo to Jaffna. Next day across the Western Province.', '/local-delivery'],
              ['cash', 'Cash on delivery', 'We collect at the door, reconcile the courier’s remittance and pay you on your cycle.', '/services#cod'],
              ['globe', 'International', 'Documents and parcels to 200+ countries through established global carriers.', '/international-delivery'],
              ['phone', 'Seller app', 'Book parcels, print labels and check your money from your phone or the counter PC.', '/#app'],
            ].map(([ic, h, p, to]) => (
              <Link to={to} className="htile" key={h}>
                <div className="ti">{TILE_ICONS[ic as keyof typeof TILE_ICONS]}</div>
                <b>{h}</b>
                <span>{p}</span>
                <i>Learn more →</i>
              </Link>
            ))}
          </div>
        </div>
      </div>

      {/* ── Services ─────────────────────────────────────────────────── */}
      <section className="sec">
        <div className="wrap">
          <div className="sec-head" data-reveal>
            <div>
              <div className="kicker">What we do</div>
              <h2 className="sec-title" style={{ marginBottom: 0 }}>Delivery, from your counter to their door</h2>
            </div>
            <p className="sec-sub">One booking, one label, one tracking number — whichever courier carries the parcel.</p>
          </div>
          <div className="svc" data-reveal>
            {[
              ['/img/rider-leoex.webp', 'Local delivery', 'Rider to door, island-wide', 'Colombo, Gampaha and Kandy branches out to every district. Same-day pickup, next day across the Western Province, cash on delivery everywhere.', '/local-delivery'],
              ['/img/containers.webp', 'International', 'Documents and parcels worldwide', 'Established global carriers, customs paperwork handled, and the landed cost estimated before you commit — no surprises at the far end.', '/international-delivery'],
              ['/img/aisle.webp', 'For sellers', 'Built for shops that ship every day', 'Fast order entry, bulk import, multiple branches, returns as decisions instead of phone calls, and a statement itemised per parcel.', '/for-sellers'],
            ].map(([img, k, h, p, to]) => (
              <Link to={to} key={h}>
                <div className="im"><img src={img} alt="" loading="lazy" /><span>{k}</span><h3>{h}</h3></div>
                <div className="tx"><p>{p}</p><i>Learn more →</i></div>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* ── Stats ────────────────────────────────────────────────────── */}
      <section className="sec alt" style={{ paddingTop: 0 }}>
        <div className="wrap" data-reveal>
          <div className="stats">
            <div><div className="v"><Num n={site?.stats.shipments ?? 0} /></div><div className="k">Parcels delivered</div></div>
            <div><div className="v"><Num n={site?.stats.sellers ?? 0} /></div><div className="k">Sellers on board</div></div>
            <div><div className="v"><Num n={site?.stats.couriers ?? 0} /></div><div className="k">Delivery partners</div></div>
            <div><div className="v"><Num n={site?.stats.countries ?? 0} /></div><div className="k">Countries served</div></div>
          </div>
          <p style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 12 }}>Live figures from the platform.</p>
        </div>
      </section>

      {/* ── How it works ─────────────────────────────────────────────── */}
      <section className="sec">
        <div className="wrap" data-reveal>
          <div className="kicker">How it works</div>
          <h2 className="sec-title">Four steps from order to doorstep</h2>
          <p className="sec-sub">You handle the sale. We handle everything between your shelf and your customer's hand — including the part where the money comes back.</p>
          <div className="steps">
            {[
              ['Step 1', 'Book the parcel', 'Enter the recipient, the weight and the cash to collect. Thirty seconds on the app, or import a whole day at once.'],
              ['Step 2', 'We collect', 'Print the label and hand the parcel to our rider at your counter, or drop it at a branch.'],
              ['Step 3', 'Everyone tracks', 'You, your customer and our support desk all follow the same LEOEX number, pickup to doorstep.'],
              ['Step 4', 'Delivered and paid', 'Cash collected at the door is reconciled and paid to your bank on your cycle, itemised per parcel.'],
            ].map(([n, h, p]) => (
              <div className="step" key={n}><div className="n"><span>{n.replace('Step ', '')}</span>{n}</div><h4>{h}</h4><p>{p}</p></div>
            ))}
          </div>
        </div>
      </section>

      {/* ── For sellers ──────────────────────────────────────────────── */}
      <section className="sec alt">
        <div className="wrap split" data-reveal>
          <div className="im">
            <img src="/img/forklift.webp" alt="Parcels racked and ready for dispatch" loading="lazy" />
            <div className="tag"><b>Rs. 0</b>to join · pay per delivery</div>
          </div>
          <div>
            <div className="kicker">For online sellers</div>
            <h2 className="sec-title">If you pack parcels at 9pm, this is built for you</h2>
            <p className="sec-sub" style={{ marginBottom: 22 }}>Most of our sellers are small shops and Facebook and Instagram stores. Everything is made so one person can run it from a phone.</p>
            <ul className="hchecks">
              {[
                ['Compare couriers on every parcel', ' — real prices and delivery times before you confirm.'],
                ['Cash on delivery you can trust', ' — every rupee traced back to a parcel, nothing is a lump sum.'],
                ['Failed deliveries become decisions', ' — reattempt, fix the address, or take it back. No phone calls.'],
                ['Print at the counter', ' — labels and bills on a Bluetooth or USB roll printer.'],
              ].map(([b, s]) => <li key={b}><Check /><span><b>{b}</b>{s}</span></li>)}
            </ul>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <Link to="/become-a-seller" className="btn primary">Register — it's free</Link>
              <Link to="/for-sellers" className="btn">Everything sellers get</Link>
            </div>
          </div>
        </div>
      </section>

      {/* ── COD ──────────────────────────────────────────────────────── */}
      <section className="band">
        <div className="wrap" data-reveal>
          <div className="kicker light">Cash on delivery</div>
          <h2 className="sec-title">The money comes back, and you can prove it</h2>
          <p className="sec-sub">COD is most of Sri Lankan e-commerce, and it is where delivery companies quietly lose sellers money. Ours is a ledger: every rupee collected, every fee and every payout is an entry you can trace to a parcel.</p>
          <div className="ledger">
            {[
              ['01', 'Collected', 'The rider takes cash at the door and it is recorded against your parcel immediately.'],
              ['02', 'Reconciled', 'We match the courier’s remittance line by line. Short payments become our dispute, not your loss.'],
              ['03', 'Itemised', 'Your statement lists every parcel with its charge and its fee. No lump sums.'],
              ['04', 'Paid', 'Daily, weekly or monthly into your bank account, on the cycle you choose.'],
            ].map(([n, h, p]) => <div key={n}><b>{n}</b><h3>{h}</h3><p>{p}</p></div>)}
          </div>
        </div>
      </section>

      {/* ── Coverage ─────────────────────────────────────────────────── */}
      <section className="net-sec">
        <div className="wrap net-grid" data-reveal>
          <div>
            <div className="kicker light">Coverage</div>
            <h2 className="sec-title">Every district. One network.</h2>
            <p className="sec-sub">Couriers with an API are booked automatically. Couriers without one — most of the island — are booked by our operations desk, and you cannot tell the difference. Same tracking number, same label, same settlement.</p>
            <div className="net-points">
              {[
                ['25', 'districts, Colombo to Jaffna'],
                ['Next day', 'across the Western Province'],
                ['COD', 'everywhere, including routes others refuse'],
                ['200+', 'countries through global carriers'],
              ].map(([b, s]) => <div key={s}><b>{b}</b><span>{s}</span></div>)}
            </div>
            <div className="row" style={{ gap: 10, marginTop: 24, flexWrap: 'wrap' }}>
              <Link to="/local-delivery" className="btn light">Local delivery</Link>
              <Link to="/international-delivery" className="btn glass">International</Link>
            </div>
          </div>
          <LankaMap />
        </div>
      </section>

      {/* ── Testimonials ─────────────────────────────────────────────── */}
      <section className="sec">
        <div className="wrap" data-reveal>
          <div className="kicker">From our sellers</div>
          <h2 className="sec-title">What changed for them</h2>
          <div className="cards c3" style={{ marginTop: 30 }}>
            {[
              ['We were juggling three courier portals and a spreadsheet. Now it is one screen and one settlement. Reconciling Sunday night stopped being a thing.', 'NP', 'Nimali Perera', 'Ceylon Threads, Colombo'],
              ['The part that sold me was the failed-delivery inbox. I used to find out a week later. Now I decide the same day and stop paying to ship things twice.', 'RF', 'Rusiru Fernando', 'Lanka Gadgets, Gampaha'],
              ['Customers stopped calling to ask which courier had their parcel, because there is only one number now. Support load halved.', 'AH', 'Ayesha Hameed', 'Bloom & Co, Kandy'],
            ].map(([q, av, name, biz]) => (
              <div className="quote" key={name}>
                <span className="qm" aria-hidden="true">“</span>
                <p>{q}</p>
                <div className="who"><div className="av">{av}</div><div><b>{name}</b><span>{biz}</span></div></div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Apps ─────────────────────────────────────────────────────── */}
      <section className="sec app-band" id="app">
        <div className="wrap" data-reveal>
          <div className="sec-head">
            <div>
              <div className="kicker">Download the apps</div>
              <h2 className="sec-title" style={{ marginBottom: 0 }}>LEOEX in your pocket and on the counter</h2>
            </div>
            <p className="sec-sub">One free Android app for customers and sellers, the seller app on the web, and the seller app for Windows and Mac.</p>
          </div>
          <div className="app-cards">
            <div className="app-card">
              <div className="app-card-k">For customers and sellers</div>
              <h3>LeoEx</h3>
              <p>One app for everyone. Customers track parcels and get an alert the moment one moves. Sellers book parcels, print labels and bills, request pickups, handle failed deliveries and see their money.</p>
              <a className="btn primary app-dl" href={`/downloads/${apk('customer')}`} download={apk('customer')}><Android /> Download for Android</a>
              <span className="app-fine">v{APPS.customer.version} · {APPS.customer.size} · Android 7.0+</span>
              <span className="app-fine">New: {APPS.customer.notes}</span>
              <span className="app-fine">Already have the LEOEX app? This installs over it as an update.</span>
            </div>
            <div className="app-card seller">
              <div className="app-card-k">For sellers · Web</div>
              <h3>LeoEx on the web</h3>
              <p>The seller app in your browser — no install. Same account, same screens, and bulk booking from a CSV on a computer.</p>
              <a className="btn primary app-dl" href="/app/">Open the web app</a>
              <span className="app-fine">Still using the separate LEOEX Seller app? <a href={`/downloads/${apk('seller')}`} download={apk('seller')}>Download v{APPS.seller.version}</a>, or move to LeoEx above.</span>
            </div>
            <div className="app-card">
              <div className="app-card-k">For sellers · Desktop</div>
              <h3>LEOEX Seller for PC and Mac</h3>
              <p>The same seller app on the counter computer. Books parcels on a full keyboard and prints bills and labels straight to the counter roll printer over USB or Bluetooth.</p>
              <a className="btn primary app-dl" href={`/downloads/${DESKTOP.win.file}`} download={DESKTOP.win.file}>
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M3 5.6l7.5-1.03v7.02H3V5.6zm0 12.8l7.5 1.03v-6.93H3v5.9zm8.33 1.14L21 20.9V12.6h-9.67v6.94zM11.33 3.1v7.49H21V1.77L11.33 3.1z"/></svg>
                Download for Windows
              </a>
              <a className="btn app-dl" href={`/downloads/${DESKTOP.mac.file}`} download={DESKTOP.mac.file}>
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M16.37 12.78c.03 2.9 2.55 3.87 2.58 3.88-.02.07-.4 1.38-1.33 2.73-.8 1.17-1.63 2.33-2.94 2.35-1.29.03-1.7-.76-3.17-.76-1.47 0-1.93.74-3.15.79-1.26.05-2.22-1.26-3.03-2.42-1.65-2.39-2.91-6.76-1.22-9.71.84-1.46 2.35-2.39 3.98-2.41 1.24-.03 2.42.84 3.18.84.76 0 2.19-1.03 3.69-.88.63.02 2.4.25 3.53 1.92-.09.06-2.11 1.24-2.09 3.67M13.98 4.2c.67-.81 1.12-1.94 1-3.06-.97.04-2.14.64-2.83 1.45-.62.71-1.16 1.86-1.02 2.96 1.08.08 2.18-.55 2.85-1.35"/></svg>
                Download for Mac
              </a>
              <span className="app-fine">v{DESKTOP.version} · Windows 10/11 64-bit ({DESKTOP.win.size}) · macOS 11+ Apple Silicon ({DESKTOP.mac.size})</span>
            </div>
          </div>
          <p className="app-fine">Direct APK downloads — your phone will ask you to allow installs from your browser. The desktop downloads are not signed with a bought certificate yet, so the first launch is held back once: Windows shows “More info → Run anyway”, and on a Mac open System Settings → Privacy &amp; Security → “Open Anyway”. iPhone versions are coming.</p>
        </div>
      </section>

      {/* ── FAQ ──────────────────────────────────────────────────────── */}
      <section className="sec">
        <div className="wrap tight" data-reveal>
          <div className="kicker">Questions</div>
          <h2 className="sec-title">Before you sign up</h2>
          <div className="faq" style={{ marginTop: 26 }}>
            {[
              ['What does it cost to join?', 'Nothing. There is no signup fee and no monthly fee on the Standard plan — you pay per delivery, and the price is shown before you confirm each one.'],
              ['How quickly can I start shipping?', 'Registration takes a few minutes. Approval is usually within one business day; we verify your business details and bank account before enabling COD.'],
              ['When do I get my COD money?', 'On your settlement cycle — daily, weekly or monthly. Money is released once the courier has actually remitted it and it has been reconciled, which is what protects you if a courier pays late.'],
              ['What happens when a delivery fails?', 'It lands in your action queue with the courier’s reason. You choose to reattempt, correct the address, or accept the return. Return charges are shown up front.'],
              ['Do my customers see the courier?', 'Your customer tracks a LEOEX number and never sees a courier waybill, so the experience stays consistent even when we change carrier.'],
              ['Can I ship internationally?', 'Yes. Documents and parcels to most countries, with landed-cost guidance before you commit so your customer is not surprised by duties.'],
            ].map(([q, a]) => (
              <details key={q}><summary>{q}</summary><div className="a">{a}</div></details>
            ))}
          </div>
          <div style={{ marginTop: 18 }}><Link to="/faq" className="btn">All questions</Link></div>
        </div>
      </section>

      {/* ── CTA ──────────────────────────────────────────────────────── */}
      <section className="cta-band">
        <div className="wrap" data-reveal>
          <h2>Start shipping today</h2>
          <p>Register in a few minutes. No setup fee, no monthly commitment, no minimum volume.{site?.company.phone ? <> Or call the hotline: <a href={`tel:${site.company.phone.replace(/\s+/g, '')}`}><b>{site.company.phone}</b></a>.</> : null}</p>
          <div className="row" style={{ justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <Link to="/become-a-seller" className="btn primary xl">Become a seller</Link>
            <Link to="/contact" className="btn glass xl">Talk to us</Link>
          </div>
        </div>
      </section>
    </>
  );
}
