/**
 * API client.
 *
 * Two things this handles that a bare fetch wrapper does not: it refreshes an
 * expired access token once and retries transparently (so a 15-minute token
 * never interrupts someone mid-form), and it surfaces the server's machine
 * readable `code` so screens can react to a specific failure rather than
 * pattern-matching a message string.
 */

const ACCESS_KEY = 'leoex.access';
const REFRESH_KEY = 'leoex.refresh';

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
  trace_id?: string;
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: ApiErrorBody) {
    super(body.message);
    this.name = 'ApiError';
  }
  get code(): string { return this.body.code; }
}

/**
 * The seller app bundle served at /app keeps its session under its own keys,
 * JSON-encoded, because those keys also exist inside the installed APK and
 * renaming them would sign every seller out on upgrade. Same origin, same
 * session: this side mirrors into them so a seller signs in once and both
 * surfaces are open, whichever they started on.
 */
const APP_ACCESS_KEY = 'leoex.seller.access';
const APP_REFRESH_KEY = 'leoex.seller.refresh';

function mirror(key: string, value: string | null): void {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* private mode — the portal still works, the app asks again */ }
}

/** Reads a token the app bundle wrote, so a seller who signed in there is not asked again here. */
function fromApp(key: string): string | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return null;
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value : null;
  } catch { return null; }
}

export const tokens = {
  get access(): string | null { return localStorage.getItem(ACCESS_KEY) ?? fromApp(APP_ACCESS_KEY); },
  get refresh(): string | null { return localStorage.getItem(REFRESH_KEY) ?? fromApp(APP_REFRESH_KEY); },
  set(access: string, refresh: string): void {
    localStorage.setItem(ACCESS_KEY, access);
    localStorage.setItem(REFRESH_KEY, refresh);
    mirror(APP_ACCESS_KEY, access);
    mirror(APP_REFRESH_KEY, refresh);
  },
  clear(): void {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
    mirror(APP_ACCESS_KEY, null);
    mirror(APP_REFRESH_KEY, null);
    // The app caches the profile and the picked branch alongside its session;
    // leaving them behind would greet the next person with the last one's shop.
    for (const k of ['leoex.seller.me', 'leoex.seller.profile', 'leoex.seller.branches', 'leoex.seller.branch', 'leoex.seller.draft']) {
      try { localStorage.removeItem(k); } catch { /* ignore */ }
    }
  },
};

let refreshing: Promise<boolean> | null = null;

async function tryRefresh(): Promise<boolean> {
  // Collapse concurrent refreshes: several requests failing at once must not
  // each rotate the refresh token, or the reuse detector revokes the session.
  if (refreshing) return refreshing;
  const token = tokens.refresh;
  if (!token) return false;

  refreshing = (async () => {
    try {
      // Another tab may have refreshed while this one queued: use its result.
      if (tokens.refresh && tokens.refresh !== token && tokens.access) return true;
      const res = await fetch('/v1/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: token }),
      });
      if (res.status === 401 || res.status === 403) {
        // Only a definite "this session is dead" clears the tokens — and only
        // if another tab has not already rotated them while we were waiting.
        if (tokens.refresh === token) { tokens.clear(); window.dispatchEvent(new Event('leoex:unauthenticated')); }
        return tokens.refresh != null;
      }
      if (!res.ok) return false; // throttled, maintenance, server trouble: keep the session
      const data = await res.json();
      tokens.set(data.access_token, data.refresh_token);
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Returns text rather than JSON — used for the printable label. */
  raw?: boolean;
  /** Returns a Blob — used for document previews streamed through the API. */
  blob?: boolean;
}

export async function api<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const send = async (): Promise<Response> => {
    const headers: Record<string, string> = { ...options.headers };
    // FormData sets its own multipart boundary; forcing a content type breaks it.
    const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
    if (options.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
    const access = tokens.access;
    if (access) headers.Authorization = `Bearer ${access}`;
    return fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : isForm ? (options.body as FormData) : JSON.stringify(options.body),
    });
  };

  let res = await send();

  if (res.status === 401 && tokens.refresh) {
    if (await tryRefresh()) res = await send();
  }

  if (!res.ok) {
    let body: ApiErrorBody = { code: 'NETWORK', message: res.statusText || 'Request failed' };
    try {
      const parsed = await res.json();
      if (parsed?.error) body = parsed.error;
    } catch { /* non-JSON error page */ }
    // A 401 on a request that carried a token means our session is gone; a
    // 401 with no token (a wrong password on the login form) is the caller's
    // own error and must not wipe an existing session.
    if (res.status === 401 && tokens.access) { tokens.clear(); window.dispatchEvent(new Event('leoex:unauthenticated')); }
    // The maintenance page re-checks the switch as soon as anything is refused by it.
    if (res.status === 503 && body.code === 'MAINTENANCE') window.dispatchEvent(new Event('leoex:maintenance'));
    if (res.status === 403 && (body.code === 'MFA_REQUIRED' || body.code === 'MFA_ENROLMENT_REQUIRED')) window.dispatchEvent(new Event('leoex:mfa'));
    throw new ApiError(res.status, body);
  }

  if (options.blob) return (await res.blob()) as unknown as T;
  if (options.raw) return (await res.text()) as unknown as T;
  if (res.status === 204) return undefined as unknown as T;
  return res.json() as Promise<T>;
}

/** A new idempotency key per submit attempt, generated at the moment of intent. */
export function newIdempotencyKey(): string {
  return `web-${crypto.randomUUID()}`;
}

// ─── formatting ────────────────────────────────────────────────────────────

/**
 * Money arrives as an integer minor-unit string and is formatted here.
 * It is never parsed into a JS number: 9007199254740993 cents is a real
 * possible total and Number would silently round it.
 */
export function money(minor: string | number | null | undefined, symbol = 'Rs.'): string {
  if (minor === null || minor === undefined) return '—';
  const raw = String(minor);
  const negative = raw.startsWith('-');
  const digits = (negative ? raw.slice(1) : raw).padStart(3, '0');
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${symbol} ${whole}.${digits.slice(-2)}`;
}

export function grams(g: number | null | undefined): string {
  if (g == null) return '—';
  return g >= 1000 ? `${(g / 1000).toFixed(2)} kg` : `${g} g`;
}

export interface Dims { l: number | null; w: number | null; h: number | null }

/**
 * Couriers bill the greater of actual and volumetric weight (L×W×H ÷ 5000 kg,
 * which in grams is ÷ 5). Shown, never applied — the quoted price is the
 * price; this is only so a bulky box is recognised before it leaves.
 *
 * Zero when a side is missing: there is no volume to compute from two sides,
 * and a guessed third one would be a number someone could be billed on.
 */
export function volumetricGrams(d: Dims | null | undefined): number {
  if (!d || !(Number(d.l) > 0 && Number(d.w) > 0 && Number(d.h) > 0)) return 0;
  return Math.round((Number(d.l) * Number(d.w) * Number(d.h)) / 5);
}

/**
 * `15 × 10 × 5 cm`, or `— × 20 × 20 cm` when a side was never entered. The
 * gap is shown rather than swallowed: a missing side is a booking-form problem
 * on someone's phone, and it stays invisible if the panel prints nothing.
 */
export function dimsText(d: Dims | null | undefined, sep = ' × '): string {
  if (!d) return '';
  return [d.l, d.w, d.h].map((x) => (x == null ? '—' : String(x))).join(sep) + ' cm';
}

export function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

export function day(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Maps a shipment status onto a badge tone. Colour is never the only signal. */
/** The stripe down a phone card's edge, from a status: the badge palette in the card's vocabulary. */
export function statusStripe(status: string): 'ok' | 'warn' | 'err' | 'info' | undefined {
  return ({ go: 'ok', warn: 'warn', bad: 'err', info: 'info', '': undefined } as const)[statusTone(status)];
}

export function statusTone(status: string): 'go' | 'warn' | 'bad' | 'info' | '' {
  if (['DELIVERED'].includes(status)) return 'go';
  if (['OUT_FOR_DELIVERY', 'IN_TRANSIT', 'PICKED_UP', 'AT_HUB', 'PROCESSING'].includes(status)) return 'info';
  if (['DELIVERY_ATTEMPTED', 'RETURN_REQUESTED', 'RETURNING'].includes(status)) return 'warn';
  if (['FAILED', 'CANCELLED', 'RETURNED'].includes(status)) return 'bad';
  return '';
}
