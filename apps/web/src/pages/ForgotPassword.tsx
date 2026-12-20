import { useState, type FormEvent } from 'react';
import AuthBrand from '../components/AuthBrand';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { ErrorNote, Spinner } from '../components/ui';

/** Two steps: who are you → the code we texted you plus a new password. */
export default function ForgotPassword() {
  const navigate = useNavigate();
  const [step, setStep] = useState<'identify' | 'reset' | 'done'>('identify');
  const [identifier, setIdentifier] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const requestCode = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await api<{ sent: boolean; hint?: string }>('/v1/auth/password/forgot', { method: 'POST', body: { identifier: identifier.trim() } });
      setHint(r.hint ?? null); setStep('reset');
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  const reset = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) { setError({ code: 'MISMATCH', message: 'The two passwords do not match' }); return; }
    setBusy(true); setError(null);
    try {
      await api('/v1/auth/password/reset', { method: 'POST', body: { identifier: identifier.trim(), code: code.trim(), password } });
      setStep('done');
      setTimeout(() => navigate('/login'), 2500);
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <div className="auth">
      <AuthBrand title="Locked out? Two minutes and you are back in." text="We text a one-time code to the phone number on your account. Nothing changes until you enter it." />

      <section className="auth-form">
        {step === 'identify' ? (
          <form className="box" onSubmit={requestCode}>
            <h2>Reset your password</h2>
            <p className="sub">Enter the email or phone number you sign in with.</p>
            <label className="f"><span>Email or phone</span>
              <input value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" autoFocus required />
            </label>
            {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}
            <button className="btn primary" style={{ width: '100%', justifyContent: 'center', padding: 12 }} disabled={busy}>{busy ? <Spinner /> : 'Text me a code'}</button>
            <p className="hint" style={{ marginTop: 14 }}>
              Platform staff accounts cannot be reset this way — a swapped SIM must not be a route into the admin panel.
              Ask a Super Admin to reset yours from <span className="mono">Admin → Users</span>.
            </p>
            <p className="hint" style={{ marginTop: 12, textAlign: 'center' }}><Link to="/login">Back to sign in</Link></p>
          </form>
        ) : step === 'reset' ? (
          <form className="box" onSubmit={reset}>
            <h2>Enter the code</h2>
            <p className="sub">{hint ? `We sent a 6-digit code to ${hint}.` : 'If the account exists, a 6-digit code was sent by SMS.'} It expires in 10 minutes.</p>
            <label className="f"><span>Code</span>
              <input className="mono" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required autoFocus style={{ letterSpacing: '.3em', fontSize: 20, textAlign: 'center' }} />
            </label>
            <label className="f"><span>New password</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={10} required />
            </label>
            <label className="f"><span>Confirm new password</span>
              <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" minLength={10} required />
            </label>
            <p className="hint" style={{ marginBottom: 12 }}>At least 10 characters and not a commonly used password.</p>
            {error ? <div style={{ marginBottom: 14 }}><ErrorNote error={error} /></div> : null}
            <button className="btn primary" style={{ width: '100%', justifyContent: 'center', padding: 12 }} disabled={busy || code.length !== 6}>{busy ? <Spinner /> : 'Change password'}</button>
            <p className="hint" style={{ marginTop: 18, textAlign: 'center' }}>
              No code? <button type="button" className="btn ghost sm" onClick={() => { setStep('identify'); setCode(''); setError(null); }}>Send again</button> · <Link to="/login">Back to sign in</Link>
            </p>
          </form>
        ) : (
          <div className="box">
            <h2>Password changed</h2>
            <p className="sub">You have been signed out of every other device. Taking you to sign in…</p>
            <Link to="/login" className="btn primary" style={{ width: '100%', justifyContent: 'center', padding: 12 }}>Sign in now</Link>
          </div>
        )}
      </section>
    </div>
  );
}
