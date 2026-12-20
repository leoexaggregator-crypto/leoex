import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { ApiError } from '../api';
import { ErrorNote, Spinner } from '../components/ui';
import AuthBrand from '../components/AuthBrand';
import { useMaintenance } from '../maintenance';

/**
 * Where a seller lands after signing in.
 *
 * The seller surface is the app bundle at /app — the same screens as the
 * Android app, on one bottom nav instead of a fifteen-item sidebar. It is not
 * a React route, so it is reached with a location change rather than
 * `navigate`. The session is shared (see `tokens` in api.ts), so nobody signs
 * in twice.
 */
const SELLER_HOME = '/app/#/home';

export default function Login() {
  const { me, login, loading } = useAuth();
  const maintenance = useMaintenance();
  const navigate = useNavigate();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  // Staff with an authenticator: the password was right, now the code.
  const [needCode, setNeedCode] = useState(false);
  const [otp, setOtp] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  if (loading) return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}><Spinner /></div>;
  if (me && me.type === 'ADMIN') return <Navigate to="/admin" replace />;
  if (me) { window.location.replace(SELLER_HOME); return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}><Spinner /></div>; }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const profile = await login(identifier.trim(), password, needCode ? otp.trim() : undefined);
      if (profile.type === 'ADMIN') navigate('/admin', { replace: true });
      else window.location.replace(SELLER_HOME);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MFA_REQUIRED') { setNeedCode(true); setError(null); }
      else setError(err);
    } finally { setBusy(false); }
  };

  const [show, setShow] = useState(false);

  return (
    <div className="auth">
      <AuthBrand title="Welcome back" text="Sign in to book parcels, print labels, follow every delivery and see your money — sellers and platform staff." />

      <section className="auth-form">
        <form className="box" onSubmit={submit}>
          <div className="box-k">Seller &amp; staff portal</div>
          <h2>Sign in</h2>
          <p className="sub">Use the email or phone number on your LEOEX account.</p>
          {maintenance.enabled ? <div className="note warn" style={{ marginBottom: 14 }}><strong>Maintenance in progress.</strong> Only platform staff can sign in right now — {maintenance.message}</div> : null}
          <label className="f">
            <span>Email or phone</span>
            <input value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" autoFocus required placeholder="you@shop.lk or 07X XXX XXXX" />
          </label>
          <label className="f">
            <span>Password <Link to="/forgot-password" className="f-side">Forgot?</Link></span>
            <div className="pw">
              <input type={show ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required placeholder="Your password" />
              <button type="button" className="pw-eye" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? 'Hide' : 'Show'}</button>
            </div>
          </label>
          {needCode ? (
            <label className="f">
              <span>Authenticator code</span>
              <input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric"
                autoComplete="one-time-code" placeholder="6 digits" autoFocus required pattern="\d{6}" />
              <div className="hint">Open your authenticator app (Google Authenticator, Microsoft Authenticator…) and type the LEOEX code.</div>
            </label>
          ) : null}
          {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}
          <button className="btn primary auth-go" disabled={busy}>
            {busy ? <Spinner /> : 'Sign in'}
          </button>
          <div className="auth-alt">
            <span>New to LEOEX?</span>
            <Link to="/become-a-seller" className="btn">Register your shop — free</Link>
          </div>
          <p className="auth-links">
            <Link to="/track">Track a parcel</Link> · <Link to="/">Back to leoex.lk</Link>
          </p>
        </form>
      </section>
    </div>
  );
}
