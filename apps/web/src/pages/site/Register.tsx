import { CityPicker } from '../../components/CityPicker';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../../api';
import { useAuth } from '../../auth';
import { useMeta, useSite } from '../../components/PublicLayout';
import { ErrorNote, Spinner } from '../../components/ui';

interface City { id: number; name: string; district: string | null }

interface Form {
  businessName: string; ownerName: string; email: string; phone: string;
  password: string; confirm: string;
  addressLine1: string; cityId: string; postalCode: string;
  registrationNo: string; nic: string;
  bankName: string; accountNumber: string; accountHolder: string;
  agreed: boolean;
}

const EMPTY: Form = {
  businessName: '', ownerName: '', email: '', phone: '',
  password: '', confirm: '',
  addressLine1: '', cityId: '', postalCode: '',
  registrationNo: '', nic: '',
  bankName: '', accountNumber: '', accountHolder: '',
  agreed: false,
};

const STEPS = ['Business', 'Account', 'Pickup address', 'Settlement', 'Review'] as const;

export default function Register() {
  useMeta('Become a seller', 'Register your shop and start shipping with LEOEX.');
  const navigate = useNavigate();
  const site = useSite();
  const { login } = useAuth();
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<Form>(EMPTY);
  const [cities, setCities] = useState<City[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => { api<City[]>('/v1/public/cities').then(setCities).catch(() => setCities([])); }, []);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  /**
   * Per-step validation.
   *
   * Validating on the step rather than only at submit means someone does not
   * fill five screens and then get told the second one was wrong.
   */
  const problems = (index: number): string[] => {
    const p: string[] = [];
    if (index === 0) {
      if (form.businessName.trim().length < 2) p.push('Enter your business name');
      if (form.ownerName.trim().length < 2) p.push('Enter the owner’s full name');
    }
    if (index === 1) {
      if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) p.push('Enter a valid email address');
      if (form.phone.replace(/\D/g, '').length < 9) p.push('Enter a valid phone number');
      if (form.password.length < 10) p.push('Password must be at least 10 characters');
      if (form.password !== form.confirm) p.push('Passwords do not match');
    }
    if (index === 2) {
      if (form.addressLine1.trim().length < 4) p.push('Enter the pickup address');
      if (!form.cityId) p.push('Select the city we collect from');
    }
    if (index === 4 && !form.agreed) p.push('Accept the terms to continue');
    return p;
  };

  const stepProblems = problems(step);
  const canAdvance = stepProblems.length === 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canAdvance) return;
    setBusy(true); setError(null);
    try {
      await api('/v1/public/seller-applications', {
        method: 'POST',
        body: {
          businessName: form.businessName.trim(),
          ownerName: form.ownerName.trim(),
          email: form.email.trim(),
          phone: form.phone.trim(),
          password: form.password,
          addressLine1: form.addressLine1.trim(),
          cityId: Number(form.cityId),
          postalCode: form.postalCode.trim() || undefined,
          registrationNo: form.registrationNo.trim() || undefined,
          nic: form.nic.trim() || undefined,
          bankName: form.bankName.trim() || undefined,
          accountNumber: form.accountNumber.trim() || undefined,
          accountHolder: form.accountHolder.trim() || undefined,
        },
      });
      setDone(true);
      // Sign them straight in. The account exists and is usable for setup; it
      // simply cannot book a delivery until a human approves it.
      try {
        await login(form.email.trim(), form.password);
        setTimeout(() => navigate('/seller/onboarding'), 2500);
      } catch { /* they can sign in manually */ }
    } catch (err) {
      setError(err);
      if (err instanceof ApiError && err.code === 'ALREADY_REGISTERED') setStep(1);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <section className="sec" style={{ borderBottom: 0 }}>
        <div className="wrap tight" style={{ textAlign: 'center', paddingTop: 40 }}>
          <div className="eyebrow">Application received</div>
          <h1 className="sec-title">Welcome to LEOEX, {form.ownerName.split(' ')[0]}.</h1>
          <p className="sec-sub" style={{ margin: '0 auto 24px' }}>
            We are reviewing {form.businessName} now — usually within one business day. You can
            sign in and set up your branches straight away; booking deliveries unlocks once your
            account is approved.
          </p>
          <Link to="/seller/onboarding" className="btn primary" style={{ padding: '10px 20px' }}>Track my application</Link>
        </div>
      </section>
    );
  }

  return (
    <>
      <section className="hero-x" style={{ padding: '40px 0 30px' }}>
        <div className="wrap">
          <div className="kicker">Become a seller</div>
          <h1 style={{ fontSize: 'clamp(26px,4vw,38px)' }}>Register your shop</h1>
          <p className="lede" style={{ marginBottom: 0 }}>
            A few minutes now. No setup fee, no monthly commitment.
          </p>
        </div>
      </section>

      <section className="sec reg-sec">
        <div className="wrap reg-grid">
          <div>
          <ol className="reg-prog" aria-label="Steps">
            {STEPS.map((label, i) => (
              <li key={label} className={i < step ? 'done' : i === step ? 'on' : ''}>
                <span className="n">{i < step ? '✓' : i + 1}</span>
                <span className="t">{label}</span>
              </li>
            ))}
          </ol>

          <form className="reg-card" onSubmit={submit}>
            {step === 0 ? (
              <>
                <h3 style={{ marginBottom: 14 }}>About your business</h3>
                <label className="f"><span>Business name</span>
                  <input value={form.businessName} onChange={(e) => set('businessName', e.target.value)}
                    placeholder="Ceylon Threads" autoFocus />
                  <div className="hint">This is what your customers see as the sender.</div>
                </label>
                <label className="f"><span>Owner’s full name</span>
                  <input value={form.ownerName} onChange={(e) => set('ownerName', e.target.value)} />
                </label>
                <div className="row">
                  <label className="f" style={{ flex: 1, minWidth: 150 }}><span>Business registration no. (optional)</span>
                    <input value={form.registrationNo} onChange={(e) => set('registrationNo', e.target.value)} />
                  </label>
                  <label className="f" style={{ flex: 1, minWidth: 150 }}><span>NIC (optional)</span>
                    <input value={form.nic} onChange={(e) => set('nic', e.target.value)} />
                  </label>
                </div>
                <p className="hint">
                  Either speeds up approval. Without one we may ask for documents before enabling
                  cash on delivery.
                </p>
              </>
            ) : null}

            {step === 1 ? (
              <>
                <h3 style={{ marginBottom: 14 }}>Your login</h3>
                <label className="f"><span>Email</span>
                  <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)}
                    autoComplete="email" autoFocus />
                </label>
                <label className="f"><span>Mobile number</span>
                  <input value={form.phone} onChange={(e) => set('phone', e.target.value)}
                    placeholder="07XXXXXXXX" inputMode="tel" autoComplete="tel" />
                  <div className="hint">Used for delivery alerts and account recovery.</div>
                </label>
                <div className="row">
                  <label className="f" style={{ flex: 1, minWidth: 160 }}><span>Password</span>
                    <input type="password" value={form.password} onChange={(e) => set('password', e.target.value)}
                      autoComplete="new-password" />
                    <div className="hint">At least 10 characters. A short phrase beats a short password.</div>
                  </label>
                  <label className="f" style={{ flex: 1, minWidth: 160 }}><span>Confirm password</span>
                    <input type="password" value={form.confirm} onChange={(e) => set('confirm', e.target.value)}
                      autoComplete="new-password" />
                  </label>
                </div>
              </>
            ) : null}

            {step === 2 ? (
              <>
                <h3 style={{ marginBottom: 4 }}>Where do we collect from?</h3>
                <p className="hint" style={{ marginBottom: 14 }}>
                  This becomes your first branch. You can add more once you are set up.
                </p>
                <label className="f"><span>Pickup address</span>
                  <input value={form.addressLine1} onChange={(e) => set('addressLine1', e.target.value)}
                    placeholder="18 Main Street" autoFocus />
                </label>
                <div className="row">
                  <label className="f" style={{ flex: 2, minWidth: 170 }}><span>City</span>
                    <CityPicker cities={cities} value={form.cityId} onChange={(id) => set('cityId', id === '' ? '' : String(id))} />
                  </label>
                  <label className="f" style={{ flex: 1, minWidth: 120 }}><span>Postal code</span>
                    <input value={form.postalCode} onChange={(e) => set('postalCode', e.target.value)} />
                  </label>
                </div>
              </>
            ) : null}

            {step === 3 ? (
              <>
                <h3 style={{ marginBottom: 4 }}>Where should we send your money?</h3>
                <p className="hint" style={{ marginBottom: 14 }}>
                  Optional now — you can add it before your first settlement. We verify the account
                  before enabling cash on delivery.
                </p>
                <label className="f"><span>Bank</span>
                  <input value={form.bankName} onChange={(e) => set('bankName', e.target.value)}
                    placeholder="Commercial Bank" />
                </label>
                <div className="row">
                  <label className="f" style={{ flex: 1, minWidth: 160 }}><span>Account number</span>
                    <input value={form.accountNumber} onChange={(e) => set('accountNumber', e.target.value)}
                      inputMode="numeric" className="mono" />
                  </label>
                  <label className="f" style={{ flex: 1, minWidth: 160 }}><span>Account holder</span>
                    <input value={form.accountHolder} onChange={(e) => set('accountHolder', e.target.value)}
                      placeholder={form.ownerName} />
                  </label>
                </div>
              </>
            ) : null}

            {step === 4 ? (
              <>
                <h3 style={{ marginBottom: 14 }}>Check and submit</h3>
                <dl className="kv">
                  <dt>Business</dt><dd>{form.businessName}</dd>
                  <dt>Owner</dt><dd>{form.ownerName}</dd>
                  <dt>Email</dt><dd>{form.email}</dd>
                  <dt>Phone</dt><dd className="mono">{form.phone}</dd>
                  <dt>Pickup</dt>
                  <dd>
                    {form.addressLine1}
                    {form.cityId ? `, ${cities.find((c) => String(c.id) === form.cityId)?.name ?? ''}` : ''}
                    {form.postalCode ? ` ${form.postalCode}` : ''}
                  </dd>
                  <dt>Bank</dt>
                  <dd>{form.bankName ? `${form.bankName} · ••••${form.accountNumber.slice(-4)}` : 'To be added later'}</dd>
                </dl>
                <label className="row" style={{ gap: 8, fontSize: 13.5, alignItems: 'flex-start', marginTop: 6 }}>
                  <input type="checkbox" style={{ width: 'auto', marginTop: 3 }}
                    checked={form.agreed} onChange={(e) => set('agreed', e.target.checked)} />
                  <span>
                    I accept the <Link to="/terms" target="_blank">terms of service</Link> and the{' '}
                    <Link to="/privacy" target="_blank">privacy policy</Link>.
                  </span>
                </label>
              </>
            ) : null}

            {error ? <div style={{ marginTop: 14 }}><ErrorNote error={error} /></div> : null}

            {stepProblems.length > 0 && step > 0 ? (
              <ul style={{ margin: '14px 0 0 18px', fontSize: 12.5, color: 'var(--ink-3)' }}>
                {stepProblems.map((p) => <li key={p}>{p}</li>)}
              </ul>
            ) : null}

            <div className="row" style={{ marginTop: 20, justifyContent: 'space-between' }}>
              <button type="button" className="btn" disabled={step === 0 || busy}
                onClick={() => { setError(null); setStep((s) => s - 1); }}>
                Back
              </button>
              {step < STEPS.length - 1 ? (
                <button type="button" className="btn primary" disabled={!canAdvance}
                  onClick={() => setStep((s) => s + 1)}>
                  Continue
                </button>
              ) : (
                <button className="btn primary" disabled={!canAdvance || busy}>
                  {busy ? <Spinner /> : 'Submit application'}
                </button>
              )}
            </div>
          </form>

          <p className="hint" style={{ marginTop: 16, textAlign: 'center' }}>
            Already registered? <Link to="/login">Sign in</Link>
          </p>
          </div>

          <aside className="reg-side">
            <div className="reg-why">
              <div className="kicker">What you get</div>
              <ul>
                {[
                  ['Free to join', 'No setup fee, no monthly fee. Pay per delivery.'],
                  ['Cash on delivery everywhere', 'Every rupee traced to a parcel and paid to your bank on your cycle.'],
                  ['One tracking number', 'Your customer follows one LEOEX number, whichever courier carries it.'],
                  ['Approved in a day', 'We check your details and usually approve within one business day.'],
                ].map(([b, t]) => <li key={b}><span className="ck">✓</span><span><b>{b}</b>{t}</span></li>)}
              </ul>
            </div>
            {site?.company.phone ? (
              <div className="reg-help">
                <small>Need a hand? Call the hotline</small>
                <a href={`tel:${site.company.phone.replace(/\s+/g, '')}`}>{site.company.phone}</a>
                {site.company.whatsapp ? <span>or WhatsApp {site.company.whatsapp}</span> : null}
              </div>
            ) : null}
          </aside>
        </div>
      </section>
    </>
  );
}
