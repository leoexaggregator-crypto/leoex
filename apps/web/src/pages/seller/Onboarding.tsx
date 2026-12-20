import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, when } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../components/DataPage';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

interface Onboarding {
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED' | 'DISABLED';
  reason: string | null;
  business: string;
  applied_at: string;
  approved_at: string | null;
  plan: string | null;
  checklist: {
    identity: { done: boolean; hint: string };
    bank: { done: boolean; verified: boolean; hint: string };
    pickup_address: { done: boolean; hint: string };
  };
  documents: { type: string; label: string; status: string; reject_reason: string | null; uploaded_at: string | null }[];
  history: { id: string; type: string; status: string; reject_reason: string | null; uploaded_at: string }[];
}

const DOC_OPTIONS = [
  { value: 'BUSINESS_REGISTRATION', label: 'Business registration (BR)' },
  { value: 'NIC_FRONT', label: 'Owner NIC — front' },
  { value: 'NIC_BACK', label: 'Owner NIC — back' },
  { value: 'BANK_PROOF', label: 'Bank proof (passbook / statement header)' },
  { value: 'ADDRESS_PROOF', label: 'Address proof' },
  { value: 'OTHER', label: 'Other' },
];

const TONE: Record<string, string> = { APPROVED: 'go', PENDING: 'warn', REJECTED: 'bad', MISSING: '' };

const HEADLINE: Record<Onboarding['status'], { title: string; tone: string; body: string }> = {
  PENDING: { title: 'Your application is being reviewed', tone: 'warn', body: 'Usually within one business day. Finish the checklist below to speed it up — reviewers approve complete applications first.' },
  APPROVED: { title: 'You are approved', tone: '', body: 'Everything is set. Book your first delivery whenever you are ready.' },
  REJECTED: { title: 'We could not approve this application', tone: 'bad', body: 'Fix what is listed in the reason, upload replacement documents if asked, then raise a support ticket to have it reviewed again.' },
  SUSPENDED: { title: 'Your account is suspended', tone: 'bad', body: 'New bookings are paused. Shipments already in the network continue to be delivered and settled as normal.' },
  DISABLED: { title: 'This account has been closed', tone: 'bad', body: 'Contact support if you believe this is a mistake.' },
};

export default function SellerOnboarding() {
  const { me } = useAuth();
  const { data, error, reload } = useResource<Onboarding>('/v1/seller/onboarding');
  const [type, setType] = useState('BUSINESS_REGISTRATION');
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState<unknown>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  if (error) return <Page title="Account status"><ErrorNote error={error} /></Page>;
  if (!data) return <Page title="Account status"><Spinner /></Page>;

  const head = HEADLINE[data.status];
  const canUpload = data.status !== 'DISABLED';

  const upload = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) { setUploadError({ code: 'FILE_REQUIRED', message: 'Choose a file first' }); return; }
    setBusy(true); setUploadError(null);
    try {
      const body = new FormData();
      body.append('type', type);
      body.append('file', file);
      await api('/v1/seller/documents', { method: 'POST', body });
      if (fileRef.current) fileRef.current.value = '';
      reload();
    } catch (e) { setUploadError(e); } finally { setBusy(false); }
  };

  const steps = [
    { label: 'Business or owner identity', ...data.checklist.identity },
    { label: 'Bank account for payouts', done: data.checklist.bank.done, hint: data.checklist.bank.verified ? 'Verified' : data.checklist.bank.hint },
    { label: 'Pickup address', ...data.checklist.pickup_address },
  ];
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <Page title={data.business} description={`Applied ${when(data.applied_at)}${data.approved_at ? ` · approved ${when(data.approved_at)}` : ''}`}>
      <div className={`note ${head.tone}`} style={{ marginBottom: 16 }}>
        <strong>{head.title}</strong>
        {head.body}
        {data.reason && data.status !== 'APPROVED' ? <div style={{ marginTop: 8 }}><strong style={{ display: 'inline' }}>Reason: </strong>{data.reason}</div> : null}
      </div>

      <div className="grid g2">
        <div className="card">
          <h3>Checklist <span className="hint">{doneCount} of {steps.length}</span></h3>
          <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {steps.map((s) => (
              <li key={s.label} className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
                <Badge tone={s.done ? 'go' : 'warn'} plain>{s.done ? 'done' : 'to do'}</Badge>
                <div><strong style={{ fontSize: 13.5 }}>{s.label}</strong><div className="hint">{s.hint}</div></div>
              </li>
            ))}
          </ul>
          <div className="row" style={{ marginTop: 14, gap: 8 }}>
            <Link className="btn sm" to="/seller/profile">Bank & profile</Link>
            <Link className="btn sm" to="/seller/branches">Branches</Link>
            <Link className="btn sm" to="/seller/support">Contact support</Link>
            {data.status === 'APPROVED' ? <Link className="btn sm primary" to="/seller/new">Book a delivery</Link> : null}
          </div>
          {data.plan ? <p className="hint" style={{ marginTop: 12 }}>Pricing plan: <strong>{data.plan}</strong> — <Link to="/seller/rates">see your rates</Link></p> : null}
        </div>

        <div className="card">
          <h3>Documents</h3>
          <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {data.documents.map((d) => (
              <li key={d.type} className="spread">
                <div>
                  <strong style={{ fontSize: 13.5 }}>{d.label}</strong>
                  {d.reject_reason ? <div className="hint" style={{ color: 'var(--rust)' }}>{d.reject_reason}</div> : d.uploaded_at ? <div className="hint">Uploaded {when(d.uploaded_at)}</div> : null}
                </div>
                <Badge tone={TONE[d.status] ?? ''}>{d.status.toLowerCase()}</Badge>
              </li>
            ))}
          </ul>

          {canUpload ? (
            <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--rule)' }}>
              <div className="row" style={{ gap: 8 }}>
                <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Document type" style={{ maxWidth: 260 }}>
                  {DOC_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" aria-label="File" style={{ maxWidth: 260 }} />
                <button className="btn primary" disabled={busy} onClick={upload}>{busy ? 'Uploading…' : 'Upload'}</button>
              </div>
              <p className="hint" style={{ marginTop: 8 }}>JPG, PNG, WEBP or PDF up to 8 MB. A rejected document can be replaced by uploading it again.</p>
              {uploadError ? <div style={{ marginTop: 8 }}><ErrorNote error={uploadError} /></div> : null}
            </div>
          ) : null}
        </div>
      </div>

      {data.history.length > 0 ? (
        <div className="card" style={{ marginTop: 14 }}>
          <h3>Upload history</h3>
          <div className="tablewrap" style={{ border: 0 }}>
            <table style={{ minWidth: 0 }}>
              <thead><tr><th>Document</th><th>Uploaded</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.id}>
                    <td>{h.type.replace(/_/g, ' ').toLowerCase()}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{when(h.uploaded_at)}</td>
                    <td><Badge tone={TONE[h.status] ?? ''}>{h.status.toLowerCase()}</Badge>{h.reject_reason ? <span className="hint" style={{ marginLeft: 8 }}>{h.reject_reason}</span> : null}</td>
                    <td><DocLink id={h.id} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
      {me?.seller_status && me.seller_status !== data.status ? (
        <p className="hint" style={{ marginTop: 12 }}>Your status changed since you signed in — sign out and back in to refresh your session.</p>
      ) : null}
    </Page>
  );
}

/** Streams through the API with the bearer token, so the file never has a public URL. */
function DocLink({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn sm" disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        const blob = await api<Blob>(`/v1/seller/documents/${id}/file`, { blob: true });
        window.open(URL.createObjectURL(blob), '_blank', 'noopener');
      } finally { setBusy(false); }
    }}>View</button>
  );
}
