import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Spinner } from './ui';

export interface CustomerLite {
  id: string; name: string; phone: string; nic: string | null;
  address: string | null; city_id: number | null; blocked: boolean;
}

/**
 * The customer — whoever handed the parcel over — chosen by phone number.
 *
 * Typing the phone is the search: it is the one thing a counter clerk always
 * has, it is the key the customer list is unique on, and a regular sender is
 * found in three digits rather than by scrolling a list. Nothing is picked
 * automatically; a match has to be tapped, because two shops sharing a landline
 * is a real thing and silently booking under the wrong one is worse than
 * typing a name twice.
 */
export function CustomerPicker({ endpoint, phone, name, picked, onPhone, onName, onPick, onClear }: {
  /** List endpoint for the surface in use — seller's own list, or a seller's list as staff. */
  endpoint: string;
  phone: string;
  name: string;
  picked: CustomerLite | null;
  onPhone: (value: string) => void;
  onName: (value: string) => void;
  onPick: (customer: CustomerLite) => void;
  onClear: () => void;
}) {
  const [matches, setMatches] = useState<CustomerLite[]>([]);
  const [searching, setSearching] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  // Only the newest search may write to state: a slow response for "07" must
  // not overwrite the results for "0771234".
  const seq = useRef(0);

  useEffect(() => {
    const term = phone.trim();
    if (picked || dismissed || term.length < 3) { setMatches([]); return; }
    const mine = ++seq.current;
    setSearching(true);
    const timer = setTimeout(() => {
      api<{ data: CustomerLite[] }>(`${endpoint}${endpoint.includes('?') ? '&' : '?'}q=${encodeURIComponent(term)}&per_page=6`)
        .then((r) => { if (seq.current === mine) setMatches(r.data); })
        .catch(() => { if (seq.current === mine) setMatches([]); })
        .finally(() => { if (seq.current === mine) setSearching(false); });
    }, 250);
    return () => clearTimeout(timer);
  }, [endpoint, phone, picked, dismissed]);

  if (picked) {
    return (
      <div className="note">
        <div className="spread" style={{ alignItems: 'flex-start', gap: 10 }}>
          <div>
            <strong>{picked.name}</strong>
            <div className="hint mono">{picked.phone}</div>
            {picked.address ? <div className="hint">{picked.address}</div> : null}
            {picked.nic ? <div className="hint mono">NIC {picked.nic}</div> : null}
          </div>
          <button type="button" className="btn sm" onClick={onClear}>Change</button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <label className="f" style={{ flex: 1, minWidth: 150 }}><span>Customer phone</span>
          <input
            value={phone} required maxLength={20} inputMode="tel" className="mono" placeholder="07XXXXXXXX"
            onChange={(e) => { onPhone(e.target.value); setDismissed(false); }}
          />
        </label>
        <label className="f" style={{ flex: 2, minWidth: 180 }}><span>Customer name</span>
          <input value={name} required maxLength={120} placeholder="Who handed the parcel over"
            onChange={(e) => onName(e.target.value)} />
        </label>
      </div>
      {searching && matches.length === 0 ? <p className="hint"><Spinner /> Looking up…</p> : null}
      {matches.length > 0 ? (
        <div className="stack" style={{ gap: 6, marginBottom: 10 }}>
          <p className="hint">Already on your list — tap to use:</p>
          {matches.map((c) => (
            <button type="button" key={c.id} className="opt" disabled={c.blocked} onClick={() => onPick(c)}>
              <div className="spread">
                <div>
                  <div style={{ fontWeight: 700 }}>{c.name}</div>
                  <div className="hint mono">{c.phone}{c.address ? ` · ${c.address}` : ''}</div>
                </div>
                {c.blocked ? <span className="hint">blocked</span> : null}
              </div>
            </button>
          ))}
          <button type="button" className="btn sm" onClick={() => setDismissed(true)}>None of these — new customer</button>
        </div>
      ) : null}
    </>
  );
}
