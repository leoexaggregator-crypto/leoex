import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money, newIdempotencyKey } from '../../api';
import { Page } from '../../components/Shell';
import { Badge, ErrorNote, Spinner } from '../../components/ui';

interface Branch { id: number; name: string }
interface City { id: number; name: string; district: string | null }
interface Option { service_id: number; courier_name: string; service_name: string; customer_charge_minor: string; transit_hours: { min: number; max: number } }

interface Row {
  /** Minted once per row so a retry replays rather than double-books. */
  idemKey?: string;
  n: number;
  reference: string; name: string; phone: string; line1: string; city: string; postal: string;
  weightGrams: number; codMinor: string; declaredMinor: string; notes: string;
  cityId: number | null;
  problems: string[];
  state: 'ready' | 'quoting' | 'booking' | 'done' | 'failed' | 'skipped';
  quote?: Option | null;
  tracking?: string;
  error?: string;
}

const COLUMNS = ['reference', 'recipient_name', 'phone', 'address', 'city', 'postal_code', 'weight_kg', 'cod_amount', 'declared_value', 'notes'] as const;
const TEMPLATE = `${COLUMNS.join(',')}\nINV-1001,Nimal Perera,0771234567,"12 Galle Road, Colombo 03",Colombo,00300,1.5,4500,4500,Call before delivery\n`;

/** RFC 4180-ish CSV parse: quoted fields, doubled quotes, CRLF. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function toMinor(input: string): string {
  const cleaned = (input ?? '').trim().replace(/[^\d.]/g, '');
  if (!cleaned) return '0';
  const [whole = '0', fraction = ''] = cleaned.split('.');
  return `${whole}${fraction.padEnd(2, '0').slice(0, 2)}`.replace(/^0+(?=\d)/, '') || '0';
}

const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Bulk booking from a spreadsheet — the way a shop with forty parcels a day
 * actually works. Rows are validated locally, every row is quoted through
 * the same endpoint as a single booking, and each is booked with its own
 * idempotency key so a retry never double-books.
 */
export default function BulkImport() {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [cities, setCities] = useState<City[]>([]);
  const [branchId, setBranchId] = useState<number | ''>('');
  const [rows, setRows] = useState<Row[]>([]);
  const [strategy, setStrategy] = useState<'CHEAPEST' | 'FASTEST'>('CHEAPEST');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fileName, setFileName] = useState('');

  useEffect(() => {
    api<Branch[]>('/v1/seller/branches').then((b) => { setBranches(b); if (b[0]) setBranchId(b[0].id); }).catch(setError);
    api<City[]>('/v1/public/cities').then(setCities).catch(() => setCities([]));
  }, []);

  const cityIndex = useMemo(() => {
    const m = new Map<string, City[]>();
    for (const c of cities) { const k = norm(c.name); if (!m.has(k)) m.set(k, []); m.get(k)!.push(c); }
    return m;
  }, [cities]);

  const load = async (file: File) => {
    setError(null); setFileName(file.name);
    const table = parseCsv(await file.text());
    if (table.length < 2) { setError({ code: 'EMPTY', message: 'The file has no data rows' }); setRows([]); return; }
    const header = table[0]!.map((h) => norm(h).replace(/ /g, '_'));
    // `customer_name` was this column's name before the platform separated the
    // sender from the receiver. Sheets people already keep still load.
    const ALIASES: Record<string, string[]> = { recipient_name: ['customer_name'] };
    const idx = (name: string) => {
      const hit = header.indexOf(name);
      if (hit >= 0) return hit;
      for (const alias of ALIASES[name] ?? []) {
        const alt = header.indexOf(alias);
        if (alt >= 0) return alt;
      }
      return -1;
    };
    const missing = ['recipient_name', 'phone', 'address', 'city', 'weight_kg'].filter((c) => idx(c) < 0);
    if (missing.length) { setError({ code: 'BAD_HEADER', message: `Missing columns: ${missing.join(', ')}. Download the template to see the expected layout.` }); setRows([]); return; }
    const get = (r: string[], name: string) => { const i = idx(name); return i < 0 ? '' : (r[i] ?? '').trim(); };

    const parsed: Row[] = table.slice(1).map((r, i) => {
      const problems: string[] = [];
      const name = get(r, 'recipient_name'), phone = get(r, 'phone').replace(/[^\d+]/g, ''), line1 = get(r, 'address'), city = get(r, 'city');
      const kg = Number(get(r, 'weight_kg'));
      const weightGrams = Number.isFinite(kg) && kg > 0 ? Math.round(kg * 1000) : 0;
      if (!name) problems.push('name');
      if (phone.replace(/\D/g, '').length < 9) problems.push('phone');
      if (line1.length < 3) problems.push('address');
      if (!weightGrams) problems.push('weight');
      const matches = cityIndex.get(norm(city)) ?? [];
      let cityId: number | null = null;
      if (matches.length === 1) cityId = matches[0]!.id;
      else if (matches.length > 1) {
        // Same city name in two districts: use the district if the sheet gave one ("Galle / Galle").
        const district = norm(get(r, 'district'));
        const hit = district ? matches.find((c) => norm(c.district ?? '') === district) : null;
        if (hit) cityId = hit.id; else problems.push(`city "${city}" is ambiguous — add a district column`);
      } else problems.push(city ? `city "${city}" not found` : 'city');
      return {
        n: i + 2, reference: get(r, 'reference'), name, phone, line1, city, postal: get(r, 'postal_code'),
        weightGrams, codMinor: toMinor(get(r, 'cod_amount')), declaredMinor: toMinor(get(r, 'declared_value')), notes: get(r, 'notes'),
        cityId, problems, state: problems.length ? 'skipped' : 'ready',
      };
    });
    setRows(parsed);
  };

  const update = (n: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.n === n ? { ...r, ...patch } : r)));

  const quoteAll = async () => {
    if (branchId === '') return;
    setRunning(true); setError(null);
    for (const r of rows) {
      if (r.state !== 'ready' && r.state !== 'failed') continue;
      update(r.n, { state: 'quoting', error: undefined });
      try {
        const res = await api<{ options: Option[]; excluded: { courierName: string; reason: string }[] }>('/v1/seller/quotes', {
          method: 'POST',
          body: { branchId: Number(branchId), destCityId: r.cityId, weightGrams: r.weightGrams, codAmountMinor: r.codMinor, declaredValueMinor: r.declaredMinor },
        });
        const sorted = [...res.options].sort((a, b) => strategy === 'CHEAPEST'
          ? Number(BigInt(a.customer_charge_minor) - BigInt(b.customer_charge_minor))
          : a.transit_hours.max - b.transit_hours.max);
        const best = sorted[0] ?? null;
        update(r.n, { state: best ? 'ready' : 'failed', quote: best, error: best ? undefined : (res.excluded[0]?.reason ?? 'No carrier can take this parcel') });
      } catch (e) {
        update(r.n, { state: 'failed', quote: null, error: e instanceof Error ? e.message : 'Quote failed' });
      }
    }
    setRunning(false);
  };

  const bookAll = async () => {
    if (branchId === '') return;
    setRunning(true); setError(null);
    for (const r of rows) {
      if (r.state !== 'ready' || !r.quote) continue;
      update(r.n, { state: 'booking' });
      try {
        const created = await api<{ tracking_number?: string; pending?: true; draft_id?: string; reason?: string }>('/v1/seller/orders', {
          method: 'POST',
          headers: { 'Idempotency-Key': (r.idemKey ??= newIdempotencyKey()) },
          body: {
            branchId: Number(branchId), courierServiceId: r.quote.service_id,
            recipient: { name: r.name, phone: r.phone },
            destination: { line1: r.line1, cityId: r.cityId, postalCode: r.postal || undefined },
            parcel: { weightGrams: r.weightGrams, pieces: 1, declaredValueMinor: r.declaredMinor, isFragile: false },
            codAmountMinor: r.codMinor, sellerReference: r.reference || undefined, notes: r.notes || undefined,
          },
        });
        // The route can stop being priceable between the quote and the book —
        // a rate card edited mid-run. The server parks the row rather than
        // losing it; the sheet must say so instead of showing a blank
        // tracking number next to a green tick.
        if (created.pending) {
          update(r.n, { state: 'failed', error: `Held for review as PND-${created.draft_id} — ${created.reason ?? 'this route cannot be priced'}` });
        } else {
          update(r.n, { state: 'done', tracking: created.tracking_number });
        }
      } catch (e) {
        update(r.n, { state: 'failed', error: e instanceof Error ? e.message : 'Booking failed' });
      }
    }
    setRunning(false);
  };

  const counts = useMemo(() => ({
    ready: rows.filter((r) => r.state === 'ready').length,
    quoted: rows.filter((r) => r.state === 'ready' && r.quote).length,
    done: rows.filter((r) => r.state === 'done').length,
    failed: rows.filter((r) => r.state === 'failed').length,
    skipped: rows.filter((r) => r.state === 'skipped').length,
  }), [rows]);
  const total = rows.filter((r) => r.state === 'ready' && r.quote).reduce((acc, r) => acc + BigInt(r.quote!.customer_charge_minor), 0n);

  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([`﻿${TEMPLATE}`], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'leoex-bulk-template.csv'; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Page title="Bulk booking" description="Upload a CSV of parcels, check the prices, book them all. Each row is priced and booked exactly as a single booking would be."
      actions={<button className="btn" onClick={downloadTemplate}>Download template</button>}>
      {error ? <div style={{ marginBottom: 12 }}><ErrorNote error={error} /></div> : null}

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="row" style={{ gap: 12, alignItems: 'flex-end' }}>
          <label className="f"><span>Pickup branch</span>
            <select value={branchId} onChange={(e) => setBranchId(Number(e.target.value))} disabled={running}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label className="f"><span>When more than one carrier can take a parcel</span>
            <select value={strategy} onChange={(e) => setStrategy(e.target.value as 'CHEAPEST' | 'FASTEST')} disabled={running}>
              <option value="CHEAPEST">Pick the cheapest</option>
              <option value="FASTEST">Pick the fastest</option>
            </select>
          </label>
          <label className="f"><span>CSV file</span>
            <input type="file" accept=".csv,text/csv" disabled={running} onChange={(e) => { const f = e.target.files?.[0]; if (f) void load(f); }} />
          </label>
        </div>
        <p className="hint" style={{ marginTop: 10 }}>
          Columns: <span className="mono">{COLUMNS.join(', ')}</span>. Weight in kilograms; amounts in rupees. City must match a city we deliver to — <Link to="/seller/rates">see zones</Link>.
        </p>
      </div>

      {rows.length > 0 ? (
        <>
          <div className="row" style={{ marginBottom: 12, gap: 8 }}>
            <Badge>{fileName} · {rows.length} rows</Badge>
            {counts.skipped ? <Badge tone="warn">{counts.skipped} need fixing</Badge> : null}
            {counts.quoted ? <Badge tone="info">{counts.quoted} priced · {money(total.toString())}</Badge> : null}
            {counts.done ? <Badge tone="go">{counts.done} booked</Badge> : null}
            {counts.failed ? <Badge tone="bad">{counts.failed} failed</Badge> : null}
            {running ? <Spinner /> : null}
            <span style={{ flex: 1 }} />
            <button className="btn" disabled={running || counts.ready + counts.failed === 0 || branchId === ''} onClick={quoteAll}>Price {counts.ready + counts.failed} rows</button>
            <button className="btn primary" disabled={running || counts.quoted === 0} onClick={bookAll}>Book {counts.quoted} parcels</button>
          </div>

          <div className="tablewrap">
            <table>
              <thead><tr><th>#</th><th>Reference</th><th>Recipient</th><th>Address</th><th style={{ textAlign: 'right' }}>Weight</th><th style={{ textAlign: 'right' }}>COD</th><th>Carrier</th><th style={{ textAlign: 'right' }}>Price</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.n} style={{ opacity: r.state === 'skipped' ? 0.6 : 1 }}>
                    <td className="mono hint">{r.n}</td>
                    <td className="mono" style={{ fontSize: 12 }}>{r.reference || '—'}</td>
                    <td><strong>{r.name || '—'}</strong><div className="hint mono">{r.phone}</div></td>
                    <td><span style={{ fontSize: 12.5 }}>{r.line1}</span><div className="hint">{r.city}{r.postal ? ` ${r.postal}` : ''}</div></td>
                    <td className="num">{r.weightGrams ? `${r.weightGrams / 1000} kg` : '—'}</td>
                    <td className="num">{r.codMinor !== '0' ? money(r.codMinor) : <span className="hint">—</span>}</td>
                    <td>{r.quote ? <>{r.quote.courier_name}<div className="hint">{r.quote.service_name}</div></> : <span className="hint">—</span>}</td>
                    <td className="num">{r.quote ? money(r.quote.customer_charge_minor) : '—'}</td>
                    <td>
                      {r.state === 'skipped' ? <Badge tone="warn">fix: {r.problems.join(', ')}</Badge>
                        : r.state === 'quoting' ? <Badge tone="info">pricing…</Badge>
                        : r.state === 'booking' ? <Badge tone="info">booking…</Badge>
                        : r.state === 'done' ? <Link to={`/seller/shipments/${r.tracking}`}><Badge tone="go">{r.tracking}</Badge></Link>
                        : r.state === 'failed' ? <Badge tone="bad">{r.error}</Badge>
                        : r.quote ? <Badge tone="info">priced</Badge> : <Badge>ready</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </Page>
  );
}
