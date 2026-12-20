import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { ErrorNote, Spinner } from '../components/ui';

/**
 * One-time authenticator setup for staff. Every admin and staff login needs a
 * code from an authenticator app as well as the password; until this is done
 * the admin screens stay closed (the server refuses them, not just this page).
 */
export function MfaSetup() {
  const { me, reload, logout } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; qr_svg: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ secret: string; qr_svg: string }>('/v1/auth/mfa/setup', { method: 'POST' }).then(setSetup).catch(setError);
  }, []);

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api('/v1/auth/mfa/enable', { method: 'POST', body: { code: code.trim() } });
      await reload();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16 }}>
      <form className="card" onSubmit={confirm} style={{ maxWidth: 440, width: '100%' }}>
        <h2 style={{ marginTop: 0 }}>Protect your login</h2>
        <p className="hint">Staff logins need a code from an authenticator app as well as the password, so a stolen password alone cannot open LEOEX. This takes a minute, once.</p>
        <ol className="hint" style={{ paddingLeft: 18 }}>
          <li>Install <strong>Google Authenticator</strong> or <strong>Microsoft Authenticator</strong> on your phone.</li>
          <li>In the app, tap <strong>+</strong> → <strong>Scan a QR code</strong>, and scan this:</li>
        </ol>
        {setup ? (
          <>
            <div style={{ background: '#fff', padding: 12, borderRadius: 8, width: 220, margin: '8px auto' }}
              dangerouslySetInnerHTML={{ __html: setup.qr_svg }} />
            <p className="hint" style={{ textAlign: 'center' }}>Can't scan? Enter this key by hand:<br />
              <span className="mono" style={{ userSelect: 'all', letterSpacing: '.08em' }}>{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</span></p>
          </>
        ) : !error ? <div style={{ textAlign: 'center', padding: 20 }}><Spinner /></div> : null}
        <label className="f"><span>3. Type the 6-digit code the app shows</span>
          <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric"
            autoComplete="one-time-code" placeholder="123456" required pattern="\d{6}" autoFocus />
        </label>
        {error ? <div style={{ marginBottom: 12 }}><ErrorNote error={error} /></div> : null}
        <button className="btn primary" style={{ width: '100%', justifyContent: 'center' }} disabled={busy || !setup}>{busy ? <Spinner /> : 'Turn on and continue'}</button>
        <p className="hint" style={{ marginTop: 12, textAlign: 'center' }}>
          Signed in as {me?.roles.join(', ') || 'staff'} · <a href="#" onClick={(e) => { e.preventDefault(); void logout(); }}>Sign out</a>
        </p>
        <p className="hint" style={{ textAlign: 'center' }}>Lost or changed phone later? A Super Admin can reset it under Admin users.</p>
      </form>
    </div>
  );
}

/** An older session that never passed the code: sign in again. */
export function MfaSignInAgain() {
  const { logout } = useAuth();
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div className="card" style={{ maxWidth: 420 }}>
        <h2 style={{ marginTop: 0 }}>Sign in again</h2>
        <p className="hint">Your login now needs the code from your authenticator app. Sign in again and enter it.</p>
        <button className="btn primary" onClick={() => { void logout(); }}>Go to sign in</button>
      </div>
    </div>
  );
}
