/**
 * What a Daraz / DEX refusal means, and who has to act on it.
 *
 * Daraz answers with a `type` and a `code`. The type says *which layer*
 * refused: `ISV` is the Open Platform gateway (signature, app permissions,
 * call limits) and never reaches DEX; `ISP` is DEX's own logistics service,
 * which saw the request and refused it on a business rule. The same code can
 * mean different things on each layer, so both are matched.
 *
 * Every answer seen on app 505866 so far is listed here, in the order they
 * appeared — the history of a refusal is the best clue to the next one.
 */
export type DexErrorOwner = 'LEOEX' | 'DEX' | 'NONE';

export interface DexErrorExplanation {
  /** `ISV InsufficientPermission`, `ISP UNAUTHORIZED_ACCESS`, … */
  readonly key: string;
  /** What it means, in one sentence. */
  readonly meaning: string;
  /** Who has to fix it. */
  readonly owner: DexErrorOwner;
  /** What to do or ask for. */
  readonly action: string;
}

interface Rule {
  readonly type?: 'ISV' | 'ISP';
  readonly code: RegExp;
  readonly meaning: string;
  readonly owner: DexErrorOwner;
  readonly action: string | ((operation: string) => string);
}

/** Operation → the EPIS path DEX support will recognise. */
const PATH_OF: Record<string, string> = {
  CREATE_SHIPMENT: '/logistics/epis/packages/consign',
  TRACK: '/logistics/epis/packages/history',
  PICKUP: '/logistics/epis/packages/rts',
  LABEL: '/logistics/epis/packages/awb',
  CANCEL: '/logistics/epis/packages/cancel',
  RETURN: '/logistics/epis/packages/reattempt',
  WAREHOUSE: '/logistics/epis/customers/warehouses',
  ACCOUNT_LINK: '/logistics/epis/customers/external_relationships_bundle',
};

const RULES: readonly Rule[] = [
  // ── Gateway (ISV): never reached DEX ─────────────────────────────────────
  {
    type: 'ISV', code: /^InsufficientPermission$/i, owner: 'DEX',
    meaning: 'The Daraz Open Platform app does not hold the API permission group for this path.',
    action: 'Daraz must grant the Logistics (EPIS) API group to app 505866.',
  },
  {
    type: 'ISV', code: /^(IncompleteSignature|InvalidSignature)$/i, owner: 'LEOEX',
    meaning: 'Daraz could not verify the request signature.',
    action: 'Check the stored app secret for this environment.',
  },
  {
    type: 'ISV', code: /^(InvalidAppKey|AppkeyNotExists|InvalidApiPath)$/i, owner: 'LEOEX',
    meaning: 'The app key or API path is not recognised by the gateway.',
    action: 'Check the stored app key and the carrier base URL (https://api.daraz.lk/rest).',
  },
  {
    type: 'ISV', code: /^(MissingParameter|InvalidParameter)$/i, owner: 'LEOEX',
    meaning: 'A system or business parameter is missing or malformed.',
    action: 'Fix the request; the message names the parameter.',
  },
  {
    type: 'ISV', code: /(CallLimit|Throttl|Frequency)/i, owner: 'NONE',
    meaning: 'Daraz is rate-limiting this app.',
    action: 'Wait; the poller backs off on its own.',
  },
  // ── DEX logistics service (ISP): DEX saw it and said no ─────────────────
  {
    type: 'ISP', code: /^PARTNER_NOT_FOUND$/i, owner: 'DEX',
    meaning: 'DEX has no logistics partner registered under this app key.',
    action: 'DEX must create the EPIS partner record for app 505866 (tenant DARAZ_LK).',
  },
  {
    type: 'ISP', code: /^UNAUTHORIZED_ACCESS$/i, owner: 'DEX',
    meaning: 'DEX knows the partner, but this API is not authorised for it (DEX’s log shows partnerId/sellerId empty — the partner is not bound to shipper LEOEX001).',
    action: (op) => `DEX must authorise ${PATH_OF[op] ?? op} for partner 505866 and bind it to externalSellerId LEOEX001 / platformName LEOEXLK / CRM L1000002TR. Quote the request_id.`,
  },
  {
    type: 'ISP', code: /^(SELLER_NOT_FOUND|SHIPPER_NOT_FOUND|CUSTOMER_NOT_FOUND)$/i, owner: 'DEX',
    meaning: 'DEX has no shipper account for our externalSellerId.',
    action: 'DEX must register LEOEX001 under platform LEOEXLK, or LEOEX must run the account link with the OMS integration code.',
  },
  {
    type: 'ISP', code: /^(WAREHOUSE_NOT_FOUND|INVALID_WAREHOUSE)/i, owner: 'DEX',
    meaning: 'DEX does not know the collection point named in externalWarehouseCode.',
    action: 'DEX must load the LEOEX-B collection points, or register them through the warehouses API (needs solutionCodes).',
  },
  {
    type: 'ISP', code: /^(PACKAGE_NOT_FOUND|NOT_FOUND)$/i, owner: 'NONE',
    meaning: 'DEX has no package with this tracking number.',
    action: 'Check the AWB on the parcel — a hand-typed one will never resolve.',
  },
  {
    code: /^(BAD_REQUEST|VALIDATION|INVALID_)/i, owner: 'LEOEX',
    meaning: 'DEX rejected a field in the request.',
    action: 'Fix the field the message names (usually the address, phone or weight).',
  },
  {
    code: /^(SYSTEM_BUSY|INTERNAL_ERROR|SYSTEM_ERROR|ServiceUnavailable)$/i, owner: 'DEX',
    meaning: 'DEX’s service failed internally.',
    action: 'Retry later; if it persists, send the request_id to Daraz Partner Seller Support.',
  },
];

/**
 * Match a Daraz answer against the known refusals. Returns null for an answer
 * that is not a refusal at all. An unknown code still comes back explained by
 * its layer, so nothing is ever shown without an owner.
 */
export function explainDexError(body: unknown, operation = ''): DexErrorExplanation | null {
  if (body == null || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const rawType = String(b.type ?? '').toUpperCase();
  const type = rawType === 'ISV' || rawType === 'ISP' ? rawType : undefined;
  const code = String(b.errorCode ?? (b.code !== '0' ? b.code : '') ?? '').trim();
  if (!code) return null;
  const key = type ? `${type} ${code}` : code;
  const rule = RULES.find((r) => r.code.test(code) && (!r.type || !type || r.type === type));
  if (rule) {
    return { key, meaning: rule.meaning, owner: rule.owner, action: typeof rule.action === 'function' ? rule.action(operation) : rule.action };
  }
  if (type === 'ISV') {
    return { key, meaning: 'The Daraz gateway refused the call before it reached DEX.', owner: 'LEOEX', action: 'Check app key, secret and permissions in the Daraz app console.' };
  }
  return { key, meaning: 'DEX refused the call on a business rule we have not seen before.', owner: 'DEX', action: 'Send the request_id to Daraz Partner Seller Support.' };
}

/** One line for logs, booking errors and the admin screen. */
export function describeDexError(body: unknown, operation = ''): string | null {
  const e = explainDexError(body, operation);
  if (!e) return null;
  const b = body as Record<string, unknown>;
  const ref = b.request_id ?? b.traceId ?? b._trace_id_;
  return `[${e.key}] ${e.meaning} Who acts: ${e.owner === 'NONE' ? 'nobody' : e.owner} — ${e.action}${ref ? ` (request_id ${String(ref)})` : ''}`;
}
