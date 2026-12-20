import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

/**
 * Where Daraz sends the merchant back after they authorise us.
 *
 * The callback URL is registered on the Daraz app console and cannot be
 * anything else, so this page has to exist at exactly that path. Its whole job
 * is to catch the one-time `code` on the query string and get it into the
 * carrier's credentials before it expires — a code is single-use and
 * short-lived, and the old way of doing this was reading it out of a browser
 * address bar and retyping it, which is exactly when it lapses.
 *
 * Signed in as an admin with the permission, it stores the code in one click.
 * Signed out — the merchant did the authorising on their own machine — it
 * shows the code to copy, because that is all anyone can do from here.
 */
export default function DarazCallback() {
  const [params] = useSearchParams();
  const { me, can } = useAuth();
  const code = params.get('code');
  const state = params.get('state') ?? '';
  const error = params.get('error') ?? params.get('error_description');

  // The authorize URL carries `state=courier-<id>`, so the page knows which
  // carrier this authorisation belongs to without being told.
  const courierId = /^courier-(\d+)$/.exec(state)?.[1] ?? null;

  const [busy, setBusy] = useState(false);
  const [stored, setStored] = useState<{ seller?: { account: string | null } | null; access_token_expires_at?: string } | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [copied, setCopied] = useState(false);

  const store = async (e: FormEvent) => {
    e.preventDefault();
    if (!courierId || !code) return;
    setBusy(true); setFailure(null);
    try {
      setStored(await api(`/v1/admin/carriers/${courierId}/authorisation`, { method: 'POST', body: { code } }));
    } catch (err) { setFailure(err); } finally { setBusy(false); }
  };

  const canStore = Boolean(courierId && code && me && can('courier_credential.write'));

  return (
    <main className="site-narrow" style={{ maxWidth: 640, margin: '0 auto', padding: '64px 24px' }}>
      <h1 style={{ fontSize: 26, marginBottom: 6 }}>Daraz authorisation</h1>

      {error ? (
        <>
          <p className="hint">Daraz refused the authorisation.</p>
          <div className="note warn" style={{ marginTop: 12 }}><span className="mono">{error}</span></div>
          <p className="hint" style={{ marginTop: 12 }}>
            Start again from the carrier's API tab. If it keeps failing, check that the callback URL on
            the Daraz app console matches this page's address exactly.
          </p>
        </>
      ) : !code ? (
        <>
          <p className="hint">
            Nothing to do here. This page only has a purpose when Daraz sends a merchant back to it
            after they have signed in and authorised LEOEX.
          </p>
        </>
      ) : stored ? (
        <>
          <div className="note" style={{ marginTop: 12 }}>
            <strong>Authorised.</strong>
            <div className="hint" style={{ marginTop: 4 }}>
              {stored.seller?.account ? <>Bound to {stored.seller.account}. </> : null}
              The token now renews itself — nobody has to do this again unless the integration sits
              idle for a month.
            </div>
          </div>
          <a className="btn primary" href={`/admin/carriers/${courierId}`} style={{ marginTop: 14 }}>Back to the carrier →</a>
        </>
      ) : (
        <>
          <p className="hint">
            The merchant has signed in and Daraz has handed back a one-time code.
            {canStore ? ' Store it now — it expires in minutes.' : ' Copy it into the carrier’s API tab — it expires in minutes.'}
          </p>

          <div className="card" style={{ marginTop: 14 }}>
            <div className="spread" style={{ marginBottom: 8 }}>
              <span className="k">Authorisation code</span>
              {courierId ? <Badge>carrier #{courierId}</Badge> : <Badge tone="warn">no carrier in the link</Badge>}
            </div>
            <div className="mono" style={{ wordBreak: 'break-all', fontSize: 13, lineHeight: 1.5 }}>{code}</div>
            <button className="btn" style={{ marginTop: 10 }}
              onClick={() => { void navigator.clipboard?.writeText(code).then(() => setCopied(true)).catch(() => setCopied(false)); }}>
              {copied ? 'Copied' : 'Copy code'}
            </button>
          </div>

          {canStore ? (
            <form onSubmit={store} style={{ marginTop: 14 }}>
              {failure ? <ErrorNote error={failure} /> : null}
              <button className="btn primary" disabled={busy}>{busy ? <Spinner /> : 'Store this authorisation'}</button>
            </form>
          ) : (
            <p className="hint" style={{ marginTop: 14 }}>
              {!me
                ? 'Sign in to the admin panel on this browser and reload, or paste the code into Delivery network → the carrier → API → Seller authorisation.'
                : 'Your role cannot write carrier credentials, so paste the code to a Super Admin instead.'}
            </p>
          )}
        </>
      )}
    </main>
  );
}
