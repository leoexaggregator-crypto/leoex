import { CityPicker } from './CityPicker';
import { matchTown } from './town-match';
import { CustomerPicker, type CustomerLite } from './CustomerPicker';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode, useRef } from 'react';
import { api, grams, money, newIdempotencyKey, volumetricGrams } from '../api';
import { ErrorNote, Spinner } from './ui';
import { useToast } from './Toast';
import { openPrintable } from './printable';

export interface Branch { id: number; name: string }
interface City { id: number; name: string; district: string | null }
interface Option {
  courier_id: number; service_id: number; courier_name: string; service_name: string;
  transit_hours: { min: number; max: number };
  customer_charge_minor: string; currency: string;
  /**
   * Whatever the surface is allowed to see. The seller endpoint sends the
   * delivery charge, their own margin and the fees; only the admin endpoint
   * adds what the carrier charges us and what the platform keeps.
   */
  breakdown: {
    delivery_charge_minor?: string; seller_margin_minor: string; fees_minor: string;
    courier_cost_minor?: string; platform_margin_minor?: string;
  };
}

/** The confirmation the counter works from: print the bill, text it, then move on. */
interface Booked {
  tracking_number: string;
  customer_charge_minor: string;
  courier: string;
  /** What the counter takes from the sender. */
  due_now_minor: string;
  /** What the rider takes at the door — goods, plus the charge when the receiver pays. */
  collect_minor: string;
}

/**
 * A booking nothing could price, parked with everything the customer said.
 * Not a failure — there is a reference to read out and staff will finish it.
 */
interface Pending {
  draft_id: string;
  reason: string;
  message: string;
}

/** The seller's running account, as the booking form needs it. */
interface Account {
  currency: string;
  default_payer: Payer | null;
  outstanding_minor: string;
  credit_limit_minor: string;
  available_minor: string | null;
  has_limit: boolean;
  blocked: boolean;
}

type Payer = 'SENDER' | 'RECIPIENT';

/** Rupees typed by a human → integer minor units. Never via parseFloat. */
function toMinor(input: string): string {
  const cleaned = input.trim().replace(/[^\d.]/g, '');
  if (!cleaned) return '0';
  const [whole = '0', fraction = ''] = cleaned.split('.');
  return `${whole}${fraction.padEnd(2, '0').slice(0, 2)}`.replace(/^0+(?=\d)/, '') || '0';
}

/**
 * What the counter sees the moment a parcel is booked.
 *
 * The customer is still standing there, so the two things they are owed —
 * paper and a text — are the two buttons, and neither is behind a navigation.
 * "Book another" comes last because the next customer is already waiting.
 */
function BookedPanel({ booked, receiptBase, defaultPhone, recipientName, onDone }: {
  booked: Booked; receiptBase?: string; defaultPhone: string; recipientName: string; onDone: () => void;
}) {
  const toast = useToast();
  const [smsTo, setSmsTo] = useState(defaultPhone);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const receiptUrl = receiptBase ? `${receiptBase}/${encodeURIComponent(booked.tracking_number)}/receipt` : null;

  /**
   * The receipt is an authenticated HTML document, so it cannot simply be a
   * link: the print tab would arrive without a token. It is fetched here and
   * handed to a blank tab as a blob, which prints identically and never puts
   * an access token in a URL.
   */
  const printBill = async () => {
    if (!receiptUrl) return;
    setError(null);
    const tab = window.open('', '_blank');
    try {
      const html = await api<string>(receiptUrl, { raw: true });
      if (!openPrintable(tab, html)) toast.err('Allow pop-ups', 'The browser blocked the receipt tab.');
    } catch (err) { tab?.close(); setError(err); }
  };

  const textBill = async () => {
    if (!receiptBase) return;
    setSending(true); setError(null);
    try {
      const r = await api<{ sent: boolean; to: string | null; error: string | null }>(
        `${receiptBase}/${encodeURIComponent(booked.tracking_number)}/receipt/sms`,
        { method: 'POST', body: { to: smsTo.trim() || undefined } },
      );
      if (r.sent) { setSent(r.to); toast.ok('Receipt texted', r.to ?? ''); }
      else setError({ code: 'SMS_FAILED', message: r.error ?? 'The SMS gateway did not accept the message' });
    } catch (err) { setError(err); } finally { setSending(false); }
  };

  return (
    <div className="order-layout">
      <div className="stack">
        <div className="card" style={{ borderColor: 'var(--pine)' }}>
          <h3>Booked — {booked.tracking_number}</h3>
          <p className="sub" style={{ marginTop: 4 }}>
            {recipientName ? `Parcel to ${recipientName}, ` : ''}with {booked.courier}. Give the customer their bill.
          </p>
          <dl className="kv" style={{ marginTop: 12 }}>
            <dt>Delivery charge</dt><dd className="mono">{money(booked.customer_charge_minor)}</dd>
            <dt>Taken now</dt><dd className="mono">{money(booked.due_now_minor)}</dd>
            <dt>Rider collects</dt><dd className="mono">{booked.collect_minor === '0' ? 'Nothing' : money(booked.collect_minor)}</dd>
          </dl>

          {receiptBase ? (
            <>
              <div className="row" style={{ marginTop: 14, gap: 8 }}>
                <button type="button" className="btn primary" style={{ flex: 1, justifyContent: 'center', padding: 12 }} onClick={printBill}>
                  Print bill
                </button>
              </div>
              <label className="f" style={{ marginTop: 14 }}><span>Text the bill to</span>
                <input value={smsTo} onChange={(e) => { setSmsTo(e.target.value); setSent(null); }}
                  placeholder="07XXXXXXXX" inputMode="tel" className="mono" maxLength={20} />
              </label>
              <button type="button" className="btn" style={{ width: '100%', justifyContent: 'center' }}
                onClick={textBill} disabled={sending || !smsTo.trim()}>
                {sending ? <Spinner /> : sent ? 'Send again' : 'Send SMS receipt'}
              </button>
              {sent ? <p className="hint" style={{ marginTop: 8 }}>Sent to {sent}. It carries the tracking number and the amounts.</p> : null}
            </>
          ) : null}

          {error ? <div style={{ marginTop: 12 }}><ErrorNote error={error} /></div> : null}

          <button type="button" className="btn ghost" style={{ width: '100%', justifyContent: 'center', marginTop: 16 }} onClick={onDone}>
            Done — open the shipment
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The booking form, shared by the seller portal and the admin "book on
 * behalf" screen. Both go through the same quote → confirm sequence and the
 * same idempotency key, so a phone order keyed in by support is priced and
 * recorded exactly as if the seller had done it.
 */
export function OrderForm({ quoteEndpoint, orderEndpoint, customersEndpoint, receiptBase, accountEndpoint, branches, extraBody = {}, before, onCreated }: {
  quoteEndpoint: string; orderEndpoint: string;
  /** Customer list to look the sender up in — the seller's own, or theirs as staff. */
  customersEndpoint: string;
  /**
   * Where this surface's shipments live, e.g. `/v1/seller/shipments`. The
   * receipt and its SMS hang off it. Omitted on a surface that cannot print.
   */
  receiptBase?: string;
  /**
   * Where this surface reads the seller's credit position from. Omitted on a
   * surface that has no seller context yet.
   */
  accountEndpoint?: string;
  branches: Branch[];
  extraBody?: Record<string, unknown>; before?: ReactNode;
  onCreated: (trackingNumber: string) => void;
}) {
  const toast = useToast();
  const [cities, setCities] = useState<City[]>([]);
  const [error, setError] = useState<unknown>(null);

  const [branchId, setBranchId] = useState<number | ''>('');
  const [customer, setCustomer] = useState<CustomerLite | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [line1, setLine1] = useState('');
  const [cityId, setCityId] = useState<number | ''>('');
  const [countries, setCountries] = useState<{ id: number; iso2: string; name: string }[]>([]);
  const [countryId, setCountryId] = useState<number | ''>('');
  const [cityText, setCityText] = useState('');
  const [postal, setPostal] = useState('');
  const [weight, setWeight] = useState('1000');
  const [length, setLength] = useState('');
  const [width, setWidth] = useState('');
  const [height, setHeight] = useState('');
  const [pieces, setPieces] = useState('1');
  const [cod, setCod] = useState('');
  // Overwritten by the seller's own terms as soon as their account loads.
  const [payer, setPayer] = useState<Payer>('RECIPIENT');
  const [account, setAccount] = useState<Account | null>(null);
  const [declared, setDeclared] = useState('');
  const [fragile, setFragile] = useState(false);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');

  // What was typed into the city box, resolved or not. An unlisted town is
  // still the address the customer gave.
  const [cityTyped, setCityTyped] = useState('');
  const [booked, setBooked] = useState<Booked | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [parking, setParking] = useState(false);
  const [options, setOptions] = useState<Option[] | null>(null);
  const [excluded, setExcluded] = useState<{ courierName: string; reason: string }[]>([]);
  const [chosen, setChosen] = useState<Option | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // One key per priced draft: a retry after a lost response replays the same
  // booking instead of creating a second shipment.
  const idemKey = useRef(newIdempotencyKey());

  useEffect(() => { api<City[]>('/v1/public/cities').then(setCities).catch(() => setCities([])); }, []);
  useEffect(() => {
    api<{ id: number; iso2: string; name: string }[]>('/v1/public/countries')
      .then((rows) => { setCountries(rows); const home = rows.find((c) => c.iso2 === 'LK') ?? rows[0]; if (home) setCountryId(home.id); })
      .catch(() => setCountries([]));
  }, []);
  const home = countries.find((c) => c.iso2 === 'LK');
  const international = countryId !== '' && home != null && countryId !== home.id;
  useEffect(() => { if (branches[0] && branchId === '') setBranchId(branches[0].id); }, [branches, branchId]);
  // The seller's own terms arrive with their account, so the form opens on
  // the payer they normally use without a second request.
  useEffect(() => {
    if (!accountEndpoint) return;
    api<Account>(accountEndpoint)
      .then((a) => { setAccount(a); if (a.default_payer) setPayer(a.default_payer); })
      .catch(() => setAccount(null));
  }, [accountEndpoint]);

  const invalidate = () => { idemKey.current = newIdempotencyKey(); setOptions(null); setChosen(null); setPending(null); };
  const canQuote = branchId !== '' && (international ? cityText.trim().length > 1 : cityId !== '') && Number(weight) > 0;
  /**
   * A domestic town typed in full that resolved to nothing. This is the case
   * that used to end the booking: no city id means no zone, no zone means no
   * price. The form now offers to park it instead of throwing the address away.
   */
  const unlistedCity = !international && cityId === '' && cityTyped.trim().length > 1;
  // Close spellings of listed towns, offered before the booking is parked.
  const townSuggestions = useMemo(() => (unlistedCity ? matchTown(cityTyped, cities).suggestions : []), [unlistedCity, cityTyped, cities]);
  const dims = { l: Number(length) || 0, w: Number(width) || 0, h: Number(height) || 0 };
  const hasDims = dims.l > 0 && dims.w > 0 && dims.h > 0;
  // Shown, never applied: the price on this screen is the price, and a number
  // the counter can see is a number they can act on before the parcel leaves.
  const volumetric = hasDims ? volumetricGrams(dims) : 0;
  // Nothing is collected at an international door, so the sender always pays.
  const effectivePayer: Payer = international ? 'SENDER' : payer;
  const chargeMinor = chosen ? BigInt(chosen.customer_charge_minor) : 0n;
  // What the counter takes now, and what the rider takes at the door.
  const dueNowMinor = effectivePayer === 'SENDER' ? chargeMinor : 0n;
  const collectMinor = BigInt(toMinor(cod)) + (effectivePayer === 'RECIPIENT' ? chargeMinor : 0n);
  const overLimit = account?.has_limit && account.available_minor != null
    && chargeMinor > BigInt(account.available_minor);
  const cityName = international ? [cityText.trim(), countries.find((c) => c.id === countryId)?.name].filter(Boolean).join(', ') : cities.find((c) => c.id === cityId)?.name;
  const destination = international
    ? { countryId: Number(countryId), city: cityText.trim() }
    : cityId !== ''
      ? { cityId: Number(cityId) }
      // Unlisted town: send the country and the name as typed. The server
      // cannot price it, parks it, and staff map the town afterwards.
      : { countryId: home ? home.id : undefined, city: cityTyped.trim() };

  const parcelBody = () => ({
    weightGrams: Number(weight),
    pieces: Number(pieces) || 1,
    ...(hasDims ? { lengthCm: dims.l, widthCm: dims.w, heightCm: dims.h } : {}),
    declaredValueMinor: toMinor(declared),
    isFragile: fragile,
  });

  const bookingBody = (serviceId?: number) => ({
    ...extraBody,
    branchId: Number(branchId),
    ...(serviceId ? { courierServiceId: serviceId } : {}),
    recipient: { name: name.trim(), phone: phone.trim() },
    customer: customer ? { id: customer.id } : { name: customerName.trim(), phone: customerPhone.trim() },
    destination: { line1: line1.trim(), ...destination, postalCode: postal.trim() || undefined },
    parcel: parcelBody(),
    codAmountMinor: toMinor(cod),
    deliveryPayer: effectivePayer,
    sellerReference: reference.trim() || undefined,
    notes: notes.trim() || undefined,
  });

  const getQuote = async () => {
    if (!canQuote) return;
    setQuoting(true); setError(null); setChosen(null); setOptions(null);
    try {
      const res = await api<{ options: Option[]; excluded: { courierName: string; reason: string }[] }>(quoteEndpoint, {
        method: 'POST',
        body: { ...extraBody, branchId: Number(branchId), ...(international ? { destCountryId: Number(countryId) } : { destCityId: Number(cityId) }), weightGrams: Number(weight), codAmountMinor: toMinor(cod), declaredValueMinor: toMinor(declared) },
      });
      setPending(null);
      setOptions(res.options); setExcluded(res.excluded);
      if (res.options.length === 1) setChosen(res.options[0]!);
    } catch (e) { setError(e); } finally { setQuoting(false); }
  };

  type CreateResult =
    | { tracking_number: string; courier: string; customer_charge: { amount_minor: string }; pending?: undefined }
    | ({ pending: true } & Pending);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!chosen) return;
    setSubmitting(true); setError(null);
    try {
      const created = await api<CreateResult>(orderEndpoint, {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey.current },
        body: bookingBody(chosen.service_id),
      });
      // The route can stop being priceable between the quote and the confirm —
      // a rate card edited underneath us, a carrier switched off. The server
      // parks it rather than losing it, and the counter is told which happened.
      if (created.pending) {
        setPending(created);
        toast.ok('Saved as pending', `PND-${created.draft_id}`);
        return;
      }
      setBooked({
        tracking_number: created.tracking_number,
        customer_charge_minor: created.customer_charge.amount_minor,
        courier: created.courier,
        due_now_minor: dueNowMinor.toString(),
        collect_minor: collectMinor.toString(),
      });
      toast.ok('Booked', created.tracking_number);
    } catch (err) { setError(err); } finally { setSubmitting(false); }
  };

  /**
   * Parks the booking without a carrier. Only reachable when the town is not
   * on the list — the server refuses to park anything it could have priced.
   */
  const saveAsPending = async () => {
    setParking(true); setError(null);
    try {
      const res = await api<{ pending: true } & Pending>(orderEndpoint, {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey.current },
        body: bookingBody(),
      });
      setPending(res);
      toast.ok('Saved as pending', `PND-${res.draft_id}`);
    } catch (err) { setError(err); } finally { setParking(false); }
  };

  if (booked) {
    return (
      <BookedPanel
        booked={booked} receiptBase={receiptBase}
        defaultPhone={customer?.phone || customerPhone.trim()}
        recipientName={name.trim()}
        onDone={() => onCreated(booked.tracking_number)}
      />
    );
  }

  if (pending) {
    return (
      <div className="order-layout">
        <div className="stack">
          <div className="card" style={{ borderColor: 'var(--amber)' }}>
            <h3>Saved as pending — PND-{pending.draft_id}</h3>
            <p className="sub" style={{ marginTop: 4 }}>{pending.message}</p>
            <dl className="kv" style={{ marginTop: 12 }}>
              <dt>Recipient</dt><dd>{name.trim() || '—'}<div className="hint">{phone.trim()}</div></dd>
              <dt>Destination</dt><dd>{cityTyped || cityName || '—'}<div className="hint">{line1.trim()}</div></dd>
              <dt>Held because</dt><dd>{pending.reason}</dd>
            </dl>
            <div className="note" style={{ marginTop: 12 }}>
              Read <strong>PND-{pending.draft_id}</strong> out to the customer. There is no tracking number yet — one is
              issued when our team prices the route, and the sender is texted it automatically. Nothing needs to be typed again.
            </div>
            <button type="button" className="btn primary" style={{ width: '100%', justifyContent: 'center', marginTop: 14 }}
              onClick={() => { setPending(null); setBooked(null); }}>
              Book another parcel
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="order-layout">
      <div className="stack">
        {before}
        <div className="card">
          <h3>Customer</h3>
          <p className="hint" style={{ marginTop: -4, marginBottom: 10 }}>
            Who handed this parcel over. A returning customer is found by phone; a new one is added to the list as the booking is made.
          </p>
          <CustomerPicker
            endpoint={customersEndpoint}
            phone={customerPhone} name={customerName} picked={customer}
            onPhone={setCustomerPhone} onName={setCustomerName}
            onPick={(c) => { setCustomer(c); setCustomerPhone(c.phone); setCustomerName(c.name); }}
            onClear={() => { setCustomer(null); setCustomerPhone(''); setCustomerName(''); }}
          />
        </div>

        <div className="card">
          <h3>Recipient</h3>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <label className="f" style={{ flex: 2, minWidth: 180 }}><span>Full name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} />
            </label>
            <label className="f" style={{ flex: 1, minWidth: 150 }}><span>Phone</span>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} required maxLength={20} placeholder="07XXXXXXXX" inputMode="tel" className="mono" />
            </label>
          </div>
          <label className="f"><span>Address</span>
            <input value={line1} onChange={(e) => setLine1(e.target.value)} required maxLength={200} placeholder="House number, street" />
          </label>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            {countries.length > 1 ? (
              <label className="f" style={{ flex: 1.2, minWidth: 160 }}><span>Country</span>
                <select value={countryId} onChange={(e) => { setCountryId(Number(e.target.value)); setCityId(''); setCod(''); invalidate(); }}>
                  {countries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
            ) : null}
            {international ? (
              <label className="f" style={{ flex: 2, minWidth: 180 }}><span>City</span>
                <input value={cityText} onChange={(e) => { setCityText(e.target.value); invalidate(); }} required maxLength={120} placeholder="City or town" />
              </label>
            ) : (
              <label className="f" style={{ flex: 2, minWidth: 180 }}><span>City</span>
                <CityPicker cities={cities} value={cityId} required={false}
                  onChange={(id) => { setCityId(id); invalidate(); }}
                  onText={(t) => { setCityTyped(t); if (t !== cityTyped) invalidate(); }} />
              </label>
            )}
            <label className="f" style={{ flex: 1, minWidth: 120 }}><span>Postal code</span>
              <input value={postal} onChange={(e) => setPostal(e.target.value)} maxLength={20} className="mono" required={international} />
            </label>
          </div>
          {unlistedCity && townSuggestions.length ? (
            <div className="note warn" style={{ marginTop: 4 }}>
              <strong>“{cityTyped}” is not on the list. Did you mean:</strong>
              <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {townSuggestions.map((c) => (
                  <button key={c.id} type="button" className="btn sm" onClick={() => { setCityId(c.id); invalidate(); }}>
                    {c.name}{c.district && c.district !== c.name ? ` — ${c.district}` : ''}
                  </button>
                ))}
              </div>
              <div className="hint" style={{ marginTop: 6 }}>Pick the town to see prices. If none of these is right, finish the form and use <em>Save as pending</em>.</div>
            </div>
          ) : unlistedCity ? (
            <div className="note warn" style={{ marginTop: 4 }}>
              <strong>“{cityTyped}” is not on the delivery list yet.</strong> We cannot price it here — but nothing you have
              typed is lost. Finish the form and use <em>Save as pending</em>: the customer gets a reference by SMS and our
              team confirms the charge and the tracking number, usually the same day.
            </div>
          ) : null}
          {international ? <p className="hint">International parcels are prepaid — cash on delivery is not available. Include the recipient's phone with country code.</p> : null}
          <p className="hint">The rider calls the phone number. A wrong one is the most common cause of a failed delivery.</p>
        </div>

        <div className="card">
          <h3>Parcel</h3>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <label className="f" style={{ flex: 1.4, minWidth: 160 }}><span>Dispatch from</span>
              <select value={branchId} onChange={(e) => { setBranchId(Number(e.target.value)); invalidate(); }} required>
                {branches.length === 0 ? <option value="">No branches</option> : null}
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
            <label className="f" style={{ flex: 1, minWidth: 130 }}><span>Weight (grams)</span>
              <input type="number" min={1} max={100000} value={weight} className="mono" onChange={(e) => { setWeight(e.target.value); invalidate(); }} required />
            </label>
            <label className="f" style={{ flex: 0.6, minWidth: 90 }}><span>Pieces</span>
              <input type="number" min={1} max={99} value={pieces} className="mono" onChange={(e) => setPieces(e.target.value)} />
            </label>
          </div>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <label className="f" style={{ flex: 1, minWidth: 100 }}><span>Length (cm)</span>
              <input type="number" min={1} max={1000} value={length} className="mono" placeholder="—" onChange={(e) => setLength(e.target.value)} />
            </label>
            <label className="f" style={{ flex: 1, minWidth: 100 }}><span>Width (cm)</span>
              <input type="number" min={1} max={1000} value={width} className="mono" placeholder="—" onChange={(e) => setWidth(e.target.value)} />
            </label>
            <label className="f" style={{ flex: 1, minWidth: 100 }}><span>Height (cm)</span>
              <input type="number" min={1} max={1000} value={height} className="mono" placeholder="—" onChange={(e) => setHeight(e.target.value)} />
            </label>
          </div>
          <p className="hint" style={{ marginTop: -6 }}>
            {hasDims
              ? `${dims.l} × ${dims.w} × ${dims.h} cm — volumetric weight ${grams(volumetric)}.${volumetric > Number(weight) ? ' That is more than the weight entered; a bulky parcel is usually billed on the larger of the two, so check the box before it leaves.' : ''}`
              : 'Optional. Measure the box if it is bulky — the carrier prices oversized parcels on size, not weight, and the dimensions print on the label.'}
          </p>
          <div className="f">
            <span>Delivery charge paid by</span>
            <div className="row" style={{ gap: 8 }}>
              {([
                ['SENDER', 'Sender', 'Paid where the parcel is handed in. The rider collects the goods only.'],
                ['RECIPIENT', 'Receiver', 'The rider collects the goods and the delivery charge together at the door.'],
              ] as const).map(([value, label, help]) => (
                <button type="button" key={value} className={`opt ${effectivePayer === value ? 'sel' : ''}`}
                  style={{ flex: 1 }} disabled={international}
                  onClick={() => setPayer(value)}>
                  <div style={{ fontWeight: 700 }}>{label}</div>
                  <div className="hint" style={{ marginTop: 2 }}>{help}</div>
                </button>
              ))}
            </div>
          </div>
          {international ? <p className="hint" style={{ marginTop: -6 }}>International parcels are prepaid, so the sender always pays.</p> : null}

          <div className="row" style={{ alignItems: 'flex-start' }}>
            <label className="f" style={{ flex: 1, minWidth: 150 }}><span>Cash to collect (Rs.)</span>
              <input value={cod} onChange={(e) => { setCod(e.target.value); invalidate(); }} placeholder="0.00" inputMode="decimal" className="mono" disabled={international} />
            </label>
            <label className="f" style={{ flex: 1, minWidth: 150 }}><span>Declared value (Rs.)</span>
              <input value={declared} onChange={(e) => { setDeclared(e.target.value); invalidate(); }} placeholder="0.00" inputMode="decimal" className="mono" />
            </label>
            <label className="row" style={{ gap: 7, fontSize: 12.5, paddingTop: 26 }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={fragile} onChange={(e) => setFragile(e.target.checked)} />
              Fragile
            </label>
          </div>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <label className="f" style={{ flex: 1, minWidth: 150, marginBottom: 0 }}><span>Your reference (optional)</span>
              <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={64} className="mono" placeholder="Order #1042" />
            </label>
            <label className="f" style={{ flex: 2, minWidth: 180, marginBottom: 0 }}><span>Handling notes (optional)</span>
              <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder="Call before delivery, leave with security…" />
            </label>
          </div>
        </div>

        {error ? <ErrorNote error={error} /> : null}
      </div>

      <aside className="order-summary stack">
        <div className="card">
          <h3>Summary</h3>
          <dl className="kv">
            <dt>From</dt><dd>{customer?.name || customerName || <span className="hint">—</span>}</dd>
            <dt>To</dt><dd>{name || <span className="hint">—</span>}{cityName ? <div className="hint">{cityName}</div> : null}</dd>
            <dt>Parcel</dt><dd>{grams(Number(weight) || 0)}{Number(pieces) > 1 ? ` · ${pieces} pieces` : ''}{fragile ? ' · fragile' : ''}{hasDims ? <div className="hint">{dims.l} × {dims.w} × {dims.h} cm</div> : null}</dd>
            <dt>Goods</dt><dd>{toMinor(cod) === '0' ? 'Prepaid' : money(toMinor(cod))}</dd>
            <dt>Delivery paid by</dt><dd>{effectivePayer === 'SENDER' ? 'Sender, at the counter' : 'Receiver, at the door'}</dd>
          </dl>
          {account?.has_limit ? (
            <p className="hint" style={{ marginTop: 10 }}>
              Account owes {money(account.outstanding_minor)} of a {money(account.credit_limit_minor)} limit
              {account.available_minor != null ? ` · ${money(account.available_minor)} left` : ''}.
            </p>
          ) : null}
          <button type="button" className="btn primary" style={{ width: '100%', justifyContent: 'center', marginTop: 14 }}
            onClick={getQuote} disabled={!canQuote || quoting}>
            {quoting ? <Spinner /> : options ? 'Refresh prices' : 'Get prices'}
          </button>
          {!canQuote ? <p className="hint" style={{ marginTop: 8 }}>{international ? 'Enter the destination city and weight to see prices.' : unlistedCity ? 'This town cannot be priced here — save the booking as pending below.' : 'Choose a city and weight to see prices.'}</p> : null}
          {unlistedCity ? (
            <>
              <button type="button" className="btn" style={{ width: '100%', justifyContent: 'center', marginTop: 10 }}
                onClick={saveAsPending}
                disabled={parking || branchId === '' || !name.trim() || !phone.trim() || !line1.trim() || !(Number(weight) > 0)}>
                {parking ? <Spinner /> : 'Save as pending booking'}
              </button>
              <p className="hint" style={{ marginTop: 8 }}>
                Keeps the address, the parcel and the customer exactly as typed. Fill in the recipient and the weight first.
              </p>
            </>
          ) : null}
        </div>

        {options ? (
          <div className="card">
            <h3>Delivery options <span className="hint">{options.length} available</span></h3>
            {options.length === 0 ? (
              <div className="note warn">
                <strong>No carrier can take this parcel.</strong>
                <ul style={{ margin: '6px 0 0 16px', fontSize: 12.5 }}>
                  {excluded.map((x, i) => <li key={i}>{x.courierName}: {x.reason}</li>)}
                </ul>
              </div>
            ) : (
              <div className="stack" style={{ gap: 8 }}>
                {options.map((o) => {
                  const sel = chosen?.service_id === o.service_id;
                  return (
                    <button type="button" key={o.service_id} className={`opt ${sel ? 'sel' : ''}`} onClick={() => setChosen(o)}>
                      <div className="spread">
                        <div>
                          <div style={{ fontWeight: 700 }}>{o.courier_name}</div>
                          <div className="hint">{o.service_name} · {Math.round(o.transit_hours.min / 24)}–{Math.round(o.transit_hours.max / 24)} days</div>
                        </div>
                        <div className="price">{money(o.customer_charge_minor)}</div>
                      </div>
                      {sel ? (
                        <div className="hint" style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--rule)' }}>
                          {o.breakdown.courier_cost_minor && o.breakdown.platform_margin_minor
                            ? `Carrier ${money(o.breakdown.courier_cost_minor)} · Platform ${money(o.breakdown.platform_margin_minor)}`
                            : `Delivery ${money(o.breakdown.delivery_charge_minor ?? o.customer_charge_minor)}`}
                          {o.breakdown.seller_margin_minor !== '0' ? ` · Your margin ${money(o.breakdown.seller_margin_minor)}` : ''}
                          {o.breakdown.fees_minor !== '0' ? ` · Fees ${money(o.breakdown.fees_minor)}` : ''}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
            {excluded.length > 0 && options.length > 0 ? (
              <details style={{ marginTop: 10 }}>
                <summary className="hint" style={{ cursor: 'pointer' }}>{excluded.length} not available for this route</summary>
                <ul style={{ margin: '6px 0 0 16px', fontSize: 12, color: 'var(--ink-3)' }}>
                  {excluded.map((x, i) => <li key={i}>{x.courierName}: {x.reason}</li>)}
                </ul>
              </details>
            ) : null}
          </div>
        ) : null}

        {chosen ? (
          <div className="card" style={{ borderColor: overLimit ? 'var(--rust)' : 'var(--pine)' }}>
            <div className="spread" style={{ marginBottom: 10 }}>
              <span className="hint">Delivery charge</span>
              <strong className="mono" style={{ fontSize: 20 }}>{money(chosen.customer_charge_minor)}</strong>
            </div>
            <div className="spread" style={{ marginBottom: 10 }}>
              <span className="hint">{effectivePayer === 'SENDER' ? 'Take from the sender now' : 'Sender pays now'}</span>
              <strong className="mono">{money(dueNowMinor.toString())}</strong>
            </div>
            <div className="spread" style={{ marginBottom: 10 }}>
              <span className="hint">Rider collects at the door</span>
              <strong className="mono">{collectMinor === 0n ? 'Nothing' : money(collectMinor.toString())}</strong>
            </div>
            {overLimit ? (
              <div className="note warn" style={{ marginBottom: 12 }}>
                <strong>This would pass the credit limit.</strong> The account owes {money(account!.outstanding_minor)} of
                a {money(account!.credit_limit_minor)} limit. Booking will save the parcel as pending instead — nothing
                is lost, and it goes out as soon as the account is settled.
              </div>
            ) : null}
            <button className="btn primary" style={{ width: '100%', justifyContent: 'center' }} disabled={submitting}>
              {submitting ? <Spinner /> : 'Confirm and book'}
            </button>
            <p className="hint" style={{ marginTop: 8, textAlign: 'center' }}>Price is fixed the moment you confirm.</p>
          </div>
        ) : null}
      </aside>
    </form>
  );
}
