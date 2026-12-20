import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { Page } from './Shell';
import { Empty, ErrorNote, Pager, Spinner, useDebounced } from './ui';
import { Icon } from './icons';
import { downloadCsv } from './csv';
import { applyDays, daysFileName, describeDays, ExportRangeDialog, type ExportDays } from './ExportRange';

export interface Column<T> {
  key: string;
  header: string;
  /** Right-aligns and applies tabular figures. Use for anything numeric. */
  numeric?: boolean;
  width?: number | string;
  render: (row: T) => ReactNode;
  /** Value to sort by. Defaults to `row[key]` when that exists. */
  sort?: (row: T) => string | number | null | undefined;
  /**
   * Where this column goes on a card.
   *
   * The card layout needs to know which value is the thing being looked at
   * and which are its attributes — a distinction a table does not have to
   * make, because a table's answer is "they are all columns". Left off, the
   * scaffold guesses: the first column is the title, an unlabelled trailing
   * column is the actions, a column headed "Status" is the status, and the
   * rest become labelled fields. The guess is usually right, and naming the
   * role is how a screen that matters gets it exactly right.
   */
  role?: 'title' | 'status' | 'field' | 'actions' | 'hide';
}

export interface FilterDef {
  key: string;
  label: string;
  options: { value: string; label: string }[];
}

interface Envelope<T> {
  data?: T[];
  meta?: { page: number; per_page: number; total: number };
}

export interface DataPageProps<T> {
  title: string;
  description?: ReactNode;
  /** Base path without query string. Pagination and filters are appended. */
  endpoint: string;
  columns: Column<T>[];
  rowKey: (row: T, index: number) => string;
  searchPlaceholder?: string;
  filters?: FilterDef[];
  actions?: ReactNode;
  /** A plain-language "how to read this page" box, shown under the header. */
  guide?: ReactNode;
  /** Rendered above the table from the raw response — summaries, ageing, etc. */
  banner?: (raw: Record<string, unknown>) => ReactNode;
  emptyTitle?: string;
  emptyHint?: string;
  perPage?: number;
  /** Response is a bare array rather than a paged envelope. */
  unpaged?: boolean;
  refreshKey?: number;
  /**
   * Adds an Export CSV button. Fetches every page of the current filter, not
   * just the visible one, after asking which days (see ExportRange).
   */
  exportName?: string;
  /** What the export's days are counted by, said in the picker: "booking date", "pickup date", … */
  exportDateLabel?: string;
  /**
   * A table, or the card list the apps use.
   *
   * Table by default: this is a desktop back office, and a dispatcher scans a
   * column of forty destinations faster than forty cards. Below 760px the
   * table restacks itself into cards anyway (see pro.css), so `cards` is for
   * a screen that wants that shape at every width.
   */
  layout?: 'cards' | 'table';
  /** Colours the stripe down a card's left edge: 'info' | 'ok' | 'warn' | 'err' | 'cyan'. */
  tone?: (row: T) => string | null | undefined;
}


/**
 * Which column plays which part on a card.
 *
 * Resolved once per page rather than per row — the columns do not change
 * between rows, and doing this inside the map would run it a hundred times to
 * reach the same answer.
 */
function cardParts<T>(columns: Column<T>[]): {
  title: Column<T> | null; status: Column<T> | null;
  fields: Column<T>[]; actions: Column<T>[];
} {
  const named = (r: Column<T>['role']) => columns.filter((c) => c.role === r);
  const explicit = columns.some((c) => c.role);

  // Annotated, not inferred: without `noUncheckedIndexedAccess` TypeScript
  // reads `named('title')[0]` as always present and fixes the type at
  // `Column<T>`, so the fallback assignment below would not compile.
  let title: Column<T> | null = named('title')[0] ?? null;
  let status: Column<T> | null = named('status')[0] ?? null;
  const actions = named('actions');
  const hidden = new Set(named('hide'));

  if (!explicit) {
    // The guess. An unlabelled column is almost always a row of buttons, and
    // a column headed "Status" is almost always the badge.
    title = columns[0] ?? null;
    status = columns.find((c) => /^status$/i.test(c.header)) ?? null;
    for (const c of columns) if (!c.header.trim()) actions.push(c);
  }

  const taken = new Set<Column<T>>([
    ...(title ? [title] : []), ...(status ? [status] : []), ...actions, ...hidden,
  ] as Column<T>[]);
  const fields = columns.filter((c) => !taken.has(c) && c.role !== 'hide');
  return { title, status, fields, actions };
}

function RowCard<T>({ row, parts, tone }: {
  row: T;
  parts: ReturnType<typeof cardParts<T>>;
  tone?: string | null;
}) {
  const { title, status, fields, actions } = parts;
  return (
    <article className={`order ${tone ? `s-${tone}` : ''}`}>
      {title || status ? (
        <div className="spread" style={{ gap: 10, alignItems: 'flex-start' }}>
          <div className="tn" style={{ minWidth: 0 }}>{title ? title.render(row) : null}</div>
          {status ? <div style={{ flexShrink: 0 }}>{status.render(row)}</div> : null}
        </div>
      ) : null}

      {fields.length ? (
        <div className="fields">
          {fields.map((c) => (
            <div key={c.key}>
              {c.header ? <span className="k">{c.header}</span> : null}
              <span className="v">{c.render(row)}</span>
            </div>
          ))}
        </div>
      ) : null}

      {actions.length ? (
        <div className="foot">
          <span />
          <div className="acts">{actions.map((c) => <span key={c.key}>{c.render(row)}</span>)}</div>
        </div>
      ) : null}
    </article>
  );
}

/**
 * The list-page scaffold every admin table is built from.
 *
 * Consolidating loading, empty, error and pagination states here is what makes
 * fifty screens behave identically — and means a fix to any one of those states
 * lands everywhere at once rather than in whichever pages someone remembers.
 */
export function DataPage<T>({
  title, description, endpoint, columns, rowKey, searchPlaceholder,
  filters = [], actions, banner, emptyTitle, emptyHint, perPage = 25, unpaged, refreshKey, exportName, exportDateLabel = 'the date each row was created',
  layout = 'table', tone, guide,
}: DataPageProps<T>) {
  const parts = useMemo(() => cardParts(columns), [columns]);
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  const [params, setParams] = useSearchParams();
  const [raw, setRaw] = useState<Record<string, unknown> | null>(null);
  const [rows, setRows] = useState<T[] | null>(null);
  const [meta, setMeta] = useState<{ page: number; per_page: number; total: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const debounced = useDebounced(search);

  const page = Number(params.get('page') ?? 1);
  const [sortBy, setSortBy] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const filterValues = useMemo(
    () => Object.fromEntries(filters.map((f) => [f.key, params.get(f.key) ?? ''])),
    [filters, params],
  );
  const filterSignature = JSON.stringify(filterValues);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const query = new URLSearchParams();
    if (!unpaged) { query.set('page', String(page)); query.set('per_page', String(perPage)); }
    if (debounced.trim()) query.set('q', debounced.trim());
    for (const [k, v] of Object.entries(JSON.parse(filterSignature) as Record<string, string>)) {
      if (v) query.set(k, v);
    }
    try {
      const res = await api<Envelope<T> | T[]>(
        `${endpoint}${query.toString() ? `?${query}` : ''}`,
      );
      if (Array.isArray(res)) {
        setRows(res); setMeta(null); setRaw(null);
      } else {
        setRows(res.data ?? []);
        setMeta(res.meta ?? null);
        setRaw(res as unknown as Record<string, unknown>);
      }
    } catch (e) {
      setError(e); setRows(null);
    } finally {
      setLoading(false);
    }
  }, [endpoint, page, perPage, debounced, filterSignature, unpaged]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    // Any filter change invalidates the page number — staying on page 4 of a
    // newly filtered set usually lands on an empty screen.
    if (key !== 'page') next.delete('page');
    setParams(next);
  };

  const hasControls = Boolean(searchPlaceholder) || filters.length > 0 || Boolean(exportName);

  const exportAll = async (days: ExportDays = {}) => {
    setExporting(true);
    setExportError(null);
    try {
      const query = new URLSearchParams();
      if (debounced.trim()) query.set('q', debounced.trim());
      for (const [k, v] of Object.entries(JSON.parse(filterSignature) as Record<string, string>)) if (v) query.set(k, v);
      const all: T[] = [];
      let truncated = false;
      if (unpaged) {
        const res = await api<T[] | Envelope<T>>(`${endpoint}${query.toString() ? `?${query}` : ''}`);
        all.push(...(Array.isArray(res) ? res : res.data ?? []));
      } else {
        // Test shops never go into an exported file (the API's `real_only`);
        // the on-screen list still shows them. A seller's own export is their
        // own shop, so it is left alone.
        if (endpoint.startsWith('/v1/admin/')) query.set('real_only', '1');
        applyDays(query, days);
        // 200 a page (the API rejects per_page > 200 with VALIDATION_FAILED),
        // 50 pages: a 10,000-row ceiling that keeps a runaway export from
        // hammering the API while still covering any real month.
        for (let p = 1; p <= 50; p += 1) {
          query.set('page', String(p)); query.set('per_page', '200');
          const res = await api<Envelope<T>>(`${endpoint}?${query}`);
          all.push(...(res.data ?? []));
          if (!res.meta || res.meta.page * res.meta.per_page >= res.meta.total) break;
          if (p === 50) truncated = true;
        }
      }
      if (all.length === 0) {
        // downloadCsv would quietly do nothing; say why instead.
        const none = new Error(unpaged ? 'Nothing to export.' : `Nothing to export for ${describeDays(days)}. Try more days, or clear the filters.`);
        if (unpaged) setError(none); else setExportError(none);
        return;
      }
      downloadCsv(all as Record<string, unknown>[], unpaged ? (exportName ?? 'export') : daysFileName(exportName ?? 'export', days));
      setExportOpen(false);
      if (truncated) setError(new Error(`Exported the newest ${all.length} rows only — pick fewer days to export the rest.`));
    } catch (e) { if (unpaged) setError(e); else setExportError(e); } finally { setExporting(false); }
  };

  const sortValue = (c: Column<T>, row: T): string | number => {
    const v = c.sort ? c.sort(row) : (row as Record<string, unknown>)[c.key];
    if (v == null) return '';
    if (typeof v === 'number') return v;
    const s = String(v);
    // Money and counts arrive as numeric strings; compare them as numbers.
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s.toLowerCase();
  };
  const canSort = (c: Column<T>) => Boolean(c.sort) || (rows?.[0] != null && c.key in (rows[0] as object));
  const sorted = useMemo(() => {
    if (!rows || !sortBy) return rows;
    const col = columns.find((c) => c.key === sortBy.key);
    if (!col) return rows;
    return [...rows].sort((a, b) => {
      const x = sortValue(col, a), y = sortValue(col, b);
      return (x < y ? -1 : x > y ? 1 : 0) * sortBy.dir;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sortBy, columns]);
  const toggleSort = (c: Column<T>) => {
    if (!canSort(c)) return;
    setSortBy((s) => (s?.key === c.key ? (s.dir === 1 ? { key: c.key, dir: -1 } : null) : { key: c.key, dir: 1 }));
  };

  return (
    <Page title={title} description={description} actions={actions} guide={guide}>
      {hasControls ? (
        <div className="filters">
          {searchPlaceholder ? (
            <div className="search-wrap">
              <Icon.search />
              <input
                placeholder={searchPlaceholder}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label={`Search ${title.toLowerCase()}`}
              />
            </div>
          ) : null}
          {filters.map((f) => (
            <select key={f.key}
              value={filterValues[f.key] ?? ''}
              onChange={(e) => update(f.key, e.target.value)}
              aria-label={f.label}>
              <option value="">{f.label}</option>
              {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ))}
          {loading ? <Spinner /> : null}
          {exportName ? (
            <button className="btn sm" style={{ marginLeft: 'auto' }}
              // An unpaged endpoint has no from/to to send, so it exports straight away.
              onClick={() => { if (unpaged) void exportAll(); else { setExportError(null); setExportOpen(true); } }}
              disabled={exporting || !rows?.length}>
              {exporting && !exportOpen ? <Spinner /> : 'Export CSV'}
            </button>
          ) : null}
        </div>
      ) : null}

      {error ? <ErrorNote error={error} /> : null}
      {raw && banner ? banner(raw) : null}

      {layout === 'table' ? (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                {columns.map((c) => {
                  const sortable = canSort(c) && c.header;
                  const active = sortBy?.key === c.key;
                  return (
                    <th key={c.key} style={{ width: c.width, textAlign: c.numeric ? 'right' : 'left' }}
                      className={`${sortable ? 'sortable' : ''} ${active ? 'sorted' : ''}`}
                      onClick={() => toggleSort(c)} aria-sort={active ? (sortBy!.dir === 1 ? 'ascending' : 'descending') : undefined}>
                      {c.header}{sortable ? <span className="arrow">{active ? (sortBy!.dir === 1 ? '▲' : '▼') : '▲'}</span> : null}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {loading && !rows ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i}>
                    {columns.map((c) => (
                      <td key={c.key}>
                        <span style={{ display: 'block', height: 11, borderRadius: 3, background: 'var(--surface-2)', width: `${40 + ((i * 17 + c.key.length * 7) % 45)}%` }} />
                      </td>
                    ))}
                  </tr>
                ))
              ) : !rows?.length ? (
                <tr>
                  <td colSpan={columns.length} className="empty" style={{ padding: 0 }}>
                    <Empty title={emptyTitle ?? 'Nothing here yet'}>{emptyHint ?? 'Nothing matches the current filters.'}</Empty>
                  </td>
                </tr>
              ) : (sorted ?? rows).map((row, i) => (
                <tr key={rowKey(row, i)} data-tone={tone?.(row) ?? undefined}>
                  {columns.map((c) => (
                    <td key={c.key} data-label={c.header || undefined} className={c.numeric ? 'num' : undefined}>{c.render(row)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="list">
          {loading && !rows ? (
            // Skeleton cards rather than a spinner: the page keeps its shape,
            // so nothing jumps when the data lands.
            Array.from({ length: 4 }).map((_, i) => (
              <div className="order" key={i} style={{ opacity: .55 }}>
                <span style={{ display: 'block', height: 15, width: '38%', borderRadius: 5, background: 'var(--surface-2)' }} />
                <span style={{ display: 'block', height: 11, width: '62%', borderRadius: 4, background: 'var(--surface-2)' }} />
                <span style={{ display: 'block', height: 11, width: '48%', borderRadius: 4, background: 'var(--surface-2)' }} />
              </div>
            ))
          ) : !rows?.length ? (
            <Empty title={emptyTitle ?? 'Nothing here yet'}>{emptyHint ?? 'Nothing matches the current filters.'}</Empty>
          ) : (sorted ?? rows).map((row, i) => (
            <RowCard key={rowKey(row, i)} row={row} parts={parts} tone={tone?.(row)} />
          ))}
        </div>
      )}

      {meta ? (
        <Pager page={meta.page} perPage={meta.per_page} total={meta.total}
          onPage={(p) => update('page', String(p))} />
      ) : rows?.length ? (
        <div className="pager"><span className="mono">{rows.length} row{rows.length === 1 ? '' : 's'}</span></div>
      ) : null}
      {exportName && !unpaged ? (
        <ExportRangeDialog open={exportOpen} dateLabel={exportDateLabel} busy={exporting} error={exportError}
          onCancel={() => setExportOpen(false)} onExport={(d) => void exportAll(d)} />
      ) : null}
    </Page>
  );
}

/** Fetches once and renders. For detail views and dashboards. */
export function useResource<T>(endpoint: string | null, deps: unknown[] = []): {
  data: T | null; error: unknown; loading: boolean; reload: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(endpoint != null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    // A null endpoint means "not for this user": nothing is fetched and
    // nothing errors, so a screen can leave a section out cleanly.
    if (endpoint == null) { setData(null); setError(null); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    api<T>(endpoint)
      .then((d) => { if (!cancelled) { setData(d); setError(null); } })
      .catch((e) => { if (!cancelled) setError(e); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint, nonce, ...deps]);

  return { data, error, loading, reload: () => setNonce((n) => n + 1) };
}

/** Simple tab strip for detail pages. State lives in the URL so tabs are linkable. */
export function Tabs({ tabs, active, onChange }: {
  tabs: { key: string; label: string; badge?: number }[];
  active: string;
  onChange: (key: string) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={active === t.key}
          className={active === t.key ? 'on' : ''} onClick={() => onChange(t.key)}>
          {t.label}
          {t.badge != null && t.badge > 0 ? <span className="badge plain">{t.badge}</span> : null}
        </button>
      ))}
    </div>
  );
}
