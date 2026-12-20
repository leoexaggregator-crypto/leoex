import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { StatusPhotos } from '../components/StatusPhotos';
import { Logo } from '../components/PublicLayout';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, day, when } from '../api';
import { Badge, ErrorNote, Spinner } from '../components/ui';
import { statusTone } from '../api';
import { Stepper } from '../components/Stepper';

interface TrackEvent {
  status: string; label: string; description: string | null;
  location: string | null; at: string; photos?: { id: string; url: string }[];
}
interface TrackResult {
  tracking_number: string; status: string; status_label: string;
  is_complete: boolean; estimated_delivery: string | null; delivered_at: string | null;
  delivery_attempts: number; destination_city: string; seller_name: string;
  courier: string | null; timeline: TrackEvent[];
}

export default function Track() {
  const { trackingNumber } = useParams();
  const navigate = useNavigate();
  const [input, setInput] = useState(trackingNumber ?? '');
  const [result, setResult] = useState<TrackResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  const lookup = useCallback(async (value: string) => {
    setLoading(true); setError(null); setResult(null);
    try {
      setResult(await api<TrackResult>(`/v1/public/track/${encodeURIComponent(value.trim())}`));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (trackingNumber) { setInput(trackingNumber); void lookup(trackingNumber); }
  }, [trackingNumber, lookup]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = input.trim();
    if (!value) return;
    // Deep-linkable, so the URL in an SMS opens straight to the parcel.
    navigate(`/track/${encodeURIComponent(value)}`);
  };

  const notFound = error instanceof ApiError && error.status === 404;

  return (
    <div className="pub">
      <header className="pub-head">
        <Logo />
        <div className="row" style={{ gap: 8 }}>
          <Link to="/" className="btn sm">Home</Link>
          <Link to="/login" className="btn sm">Sign in</Link>
        </div>
      </header>

      <div className="pub-body">
        <div className="pub-inner">
          <div className="hero">
            <h1>Where is my parcel?</h1>
            <p>Enter the tracking number from your delivery message.</p>
          </div>

          <form className="tform" onSubmit={submit}>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="LEO-2026-000001"
              aria-label="Tracking number"
              autoFocus
              spellCheck={false}
              autoComplete="off"
            />
            <button className="btn primary" type="submit" disabled={loading || !input.trim()}>
              {loading ? <Spinner /> : 'Track'}
            </button>
          </form>
          <p className="hint" style={{ textAlign: 'center', marginBottom: 22 }}>
            Dashes and capitals are optional — <span className="mono">leo2026000001</span> works too.
          </p>

          {notFound ? (
            <div className="note warn">
              <strong>No parcel found with that number.</strong>
              <div className="hint" style={{ marginTop: 4 }}>
                Check the number in your delivery message. If it was sent in the last few minutes,
                it may take a moment to appear.
              </div>
            </div>
          ) : error ? <ErrorNote error={error} /> : null}

          {result ? (
            <div className="result">
              <div className="result-head">
                <div className="tn">{result.tracking_number}</div>
                <div className="st">{result.status_label}</div>
              </div>
              <div className="result-body">
                <div style={{ marginBottom: 18 }}>
                  <Stepper status={result.status} events={result.timeline.map((e) => ({ status: e.status, at: e.at }))} />
                </div>
                <dl className="kv">
                  <dt>From</dt><dd>{result.seller_name}</dd>
                  <dt>Going to</dt><dd>{result.destination_city}</dd>
                  {result.delivered_at ? (
                    <><dt>Delivered</dt><dd>{when(result.delivered_at)}</dd></>
                  ) : result.estimated_delivery ? (
                    <><dt>Expected by</dt><dd>{day(result.estimated_delivery)}</dd></>
                  ) : null}
                  {result.delivery_attempts > 0 ? (
                    <><dt>Attempts</dt><dd>{result.delivery_attempts}</dd></>
                  ) : null}
                  {result.courier ? (<><dt>Carrier</dt><dd>{result.courier}</dd></>) : null}
                </dl>

                {result.timeline.length ? (
                  <ol className="tl" style={{ marginTop: 18 }}>
                    {result.timeline.map((event, i) => (
                      <li key={i}>
                        <div className="t">{event.label}</div>
                        {event.description ? <div className="d">{event.description}</div> : null}
                        <div className="w">
                          {when(event.at)}{event.location ? ` · ${event.location}` : ''}
                        </div>
                        <StatusPhotos photos={event.photos} />
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="hint">No movement recorded yet.</p>
                )}

                <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--rule)' }}>
                  <Badge tone={statusTone(result.status)}>{result.status_label}</Badge>
                  <span className="hint" style={{ marginLeft: 10 }}>
                    Problem with this delivery? Contact {result.seller_name}.
                  </span>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <footer className="pub-foot">
        <Link to="/" style={{ color: 'inherit' }}>LEOEX</Link> · Delivery across Sri Lanka ·{' '}
        <Link to="/faq" style={{ color: 'inherit' }}>Help</Link> ·{' '}
        <Link to="/contact" style={{ color: 'inherit' }}>Contact</Link>
      </footer>
    </div>
  );
}
