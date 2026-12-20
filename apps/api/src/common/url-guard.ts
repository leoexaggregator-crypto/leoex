import { isIP } from 'node:net';

/**
 * Outbound URL guard — the SSRF boundary for every URL that comes from
 * configuration or from a carrier response (endpoint base URLs, label
 * download links, callback targets).
 *
 * An admin-editable base URL is a request forgery primitive: point it at
 * 169.254.169.254 or the database host and the API will happily sign a
 * request to it. So every outbound target must be https, must not carry
 * credentials, must not resolve *syntactically* to a private or loopback
 * address, and must use a normal TLS port unless it is a known carrier host.
 *
 * DNS resolution is deliberately not done here: it is racy (rebinding) and
 * slow. Network egress rules remain the second layer.
 */

/** Carrier hosts we integrate with; these may use non-standard ports. */
export const CARRIER_HOSTS: readonly string[] = [
  'api.daraz.lk',
  'logistics.dex.lk',
  'oms-logistics.dex.lk',
  'api.lazada.com',
];

const ALLOWED_PORTS = new Set(['', '443', '8443']);

export class UnsafeUrlError extends Error {
  readonly code = 'UNSAFE_URL';
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

function ipv4Octets(host: string): number[] | null {
  if (isIP(host) !== 4) return null;
  return host.split('.').map(Number);
}

/** Loopback, link-local, RFC1918, CGNAT, multicast, reserved, unspecified. */
export function isPrivateIpv4(host: string): boolean {
  const o = ipv4Octets(host);
  if (!o) return false;
  const [a, b] = o as [number, number, number, number];
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0)          // 192.0.0.0/24 (IETF) and 192.0.2.0/24 (TEST-NET-1)
    || (a === 198 && (b === 18 || b === 19)) // 198.18.0.0/15 benchmarking
    || a >= 224;
}

/** WHATWG parsing may rewrite an embedded v4 tail as two hex groups (`::ffff:7f00:1`); accept both spellings. */
function embeddedIpv4(tail: string): string | null {
  if (isIP(tail) === 4) return tail;
  const groups = tail.split(':');
  if (groups.length !== 2 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const hi = parseInt(groups[0]!, 16); const lo = parseInt(groups[1]!, 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** Unspecified, loopback, ULA (fc00::/7), link-local (fe80::/10), v4-mapped/NAT64 of a private v4. */
export function isPrivateIpv6(host: string): boolean {
  if (isIP(host) !== 6) return false;
  const h = host.toLowerCase();
  if (h === '::' || h === '::1') return true;
  const first = h.split(':')[0] ?? '';
  const lead = parseInt(first || '0', 16);
  if (first && ((lead & 0xfe00) === 0xfc00 || (lead & 0xffc0) === 0xfe80 || (lead & 0xffc0) === 0xfec0)) return true;
  // 6to4 (2002:V4V4::/16) and Teredo (2001:0::/32) carry a v4 address inside; judge it.
  const groups = h.split(':');
  if (first === '2002' && groups.length >= 3) {
    const g1 = parseInt(groups[1] || '0', 16); const g2 = parseInt(groups[2] || '0', 16);
    return isPrivateIpv4(`${g1 >> 8}.${g1 & 255}.${g2 >> 8}.${g2 & 255}`);
  }
  if (first === '2001' && (groups[1] ?? '') === '0') return true;
  // ::ffff:a.b.c.d (mapped) and 64:ff9b::a.b.c.d (NAT64): judge the embedded v4.
  const tail = /^(?:::ffff|64:ff9b:):(.+)$/.exec(h)?.[1];
  if (tail) return isPrivateIpv4(embeddedIpv4(tail) ?? '');
  return false;
}

function isInternalName(host: string): boolean {
  return host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.home.arpa')
    || host.endsWith('.lan')
    || host.endsWith('.corp')
    || host.endsWith('.intranet');
}

/**
 * Parses and validates a URL for outbound use; returns the parsed URL or
 * throws `UnsafeUrlError` with a message an operator can act on.
 */
export function assertSafeOutboundUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new UnsafeUrlError(`Not a valid absolute URL: "${input}"`);
  }
  if (url.protocol !== 'https:') throw new UnsafeUrlError(`Only https URLs are allowed (got ${url.protocol.replace(':', '')})`);
  if (url.username || url.password) throw new UnsafeUrlError('URL must not embed credentials');

  // WHATWG parsing already normalises 0x7f000001 / 2130706433 / 127.1 into
  // dotted quads, so the checks below see the canonical form.
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) throw new UnsafeUrlError('URL has no host');
  if (isInternalName(host)) throw new UnsafeUrlError(`Host "${host}" is an internal name`);
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) throw new UnsafeUrlError(`Host "${host}" is a private, loopback or link-local address`);

  const known = CARRIER_HOSTS.includes(host);
  // A single-label host ("db", "intranet") only resolves on a private network.
  if (!known && !host.includes('.') && isIP(host) === 0) throw new UnsafeUrlError(`Host "${host}" is not a public hostname`);
  if (!known && !ALLOWED_PORTS.has(url.port)) throw new UnsafeUrlError(`Port ${url.port} is not allowed for host "${host}" (443 or 8443 only)`);
  return url;
}
