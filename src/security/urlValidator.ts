import { isIP } from 'node:net';
import dns from 'node:dns';
import { ValidationError, UnsafeUrlError } from '../errors';

/**
 * Zero-trust SSRF validation: http/https only, no embedded credentials, and
 * the host must not be (or DNS-resolve to) a private/loopback/reserved IP.
 * Every A/AAAA record is checked, so mixed public+private answers are rejected.
 * Residual risk: DNS rebinding (TOCTOU) — acceptable here since this service
 * only redirects; the user's browser makes the final request.
 */

interface DnsResolver {
  lookup(hostname: string, options: { all: true; verbatim?: boolean }): Promise<Array<{ address: string; family: number }>>;
}

const DEFAULT_RESOLVER: DnsResolver = dns.promises;

const DNS_TIMEOUT_MS = 5_000;

/** IPv4 CIDR blocks that must never be reachable via a shortened URL. */
const BLOCKED_IPV4_RANGES: Array<[network: string, prefix: number]> = [
  ['0.0.0.0', 8],        // "this network" / unspecified
  ['10.0.0.0', 8],       // RFC 1918 private
  ['100.64.0.0', 10],    // RFC 6598 carrier-grade NAT
  ['127.0.0.0', 8],      // loopback
  ['169.254.0.0', 16],   // link-local (incl. cloud metadata 169.254.169.254)
  ['172.16.0.0', 12],    // RFC 1918 private
  ['192.0.0.0', 24],     // IETF protocol assignments
  ['192.0.2.0', 24],     // TEST-NET-1
  ['192.168.0.0', 16],   // RFC 1918 private
  ['198.18.0.0', 15],    // benchmarking
  ['198.51.100.0', 24],  // TEST-NET-2
  ['203.0.113.0', 24],   // TEST-NET-3
  ['224.0.0.0', 4],      // multicast
  ['240.0.0.0', 4],      // reserved (incl. broadcast 255.255.255.255)
];

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

function isBlockedIPv4(ip: string): boolean {
  const addr = ipv4ToInt(ip);
  return BLOCKED_IPV4_RANGES.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return (addr & mask) >>> 0 === (ipv4ToInt(network) & mask) >>> 0;
  });
}

/** Expands an IPv6 address into its 8 hextets, handling `::` compression. */
function expandIPv6(ip: string): number[] | null {
  let s = ip.split('%')[0]!; // strip zone index

  // Rewrite an embedded IPv4 tail (::ffff:127.0.0.1) as two hextets.
  if (s.includes('.')) {
    const lastColon = s.lastIndexOf(':');
    const v4 = s.slice(lastColon + 1);
    if (isIP(v4) !== 4) return null;
    const n = ipv4ToInt(v4);
    s = `${s.slice(0, lastColon + 1)}${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`;
  }

  const halves = s.split('::');
  if (halves.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (part === '') return [];
    const out: number[] = [];
    for (const g of part.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };

  const head = parseGroups(halves[0]!);
  const tail = halves.length === 2 ? parseGroups(halves[1]!) : [];
  if (head === null || tail === null) return null;

  if (halves.length === 1) {
    return head.length === 8 ? head : null;
  }
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  return [...head, ...new Array(missing).fill(0), ...tail];
}

function isBlockedIPv6(ip: string): boolean {
  const groups = expandIPv6(ip);
  if (!groups) return true; // unparseable → fail closed

  const g0 = groups[0]!;
  const g1 = groups[1]!;
  const g5 = groups[5]!;

  const isZero = (from: number, to: number) => groups.slice(from, to).every((g) => g === 0);
  const embeddedV4 = () =>
    `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`;

  // :: (unspecified) and ::1 (loopback)
  if (isZero(0, 7) && (groups[7] === 0 || groups[7] === 1)) return true;
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) — defer to IPv4 rules
  if (isZero(0, 5) && (g5 === 0xffff || g5 === 0)) return isBlockedIPv4(embeddedV4());
  // fc00::/7 unique local addresses
  if ((g0 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfe80) return true;
  // ff00::/8 multicast
  if ((g0 & 0xff00) === 0xff00) return true;
  // 64:ff9b::/96 NAT64 — the embedded IPv4 decides
  if (g0 === 0x0064 && g1 === 0xff9b && isZero(2, 6)) return isBlockedIPv4(embeddedV4());
  // 2001:db8::/32 documentation
  if (g0 === 0x2001 && g1 === 0x0db8) return true;
  return false;
}

/** Returns true if the given literal IP (v4 or v6) is in a blocked range. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isBlockedIPv4(address);
  if (family === 6) return isBlockedIPv6(address);
  return true; // not an IP at all → fail closed
}

function isBlockedHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost');
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

export interface ValidateOptions {
  /** Injectable DNS resolver for tests. */
  resolver?: DnsResolver;
}

/** Throws ValidationError (400) or UnsafeUrlError (422); returns the normalized URL. */
export async function validateLongUrl(rawUrl: string, options: ValidateOptions = {}): Promise<string> {
  const resolver = options.resolver ?? DEFAULT_RESOLVER;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ValidationError('Invalid URL syntax.');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError(`Scheme ${JSON.stringify(url.protocol)} is not allowed; only http and https are accepted.`);
  }

  if (url.username || url.password) {
    throw new UnsafeUrlError('URLs with embedded credentials are not allowed.');
  }

  if (!url.hostname) {
    throw new ValidationError('URL must include a hostname.');
  }

  if (isBlockedHostname(url.hostname)) {
    throw new UnsafeUrlError('URLs targeting localhost are not allowed.');
  }

  // Literal-IP fast path; `new URL` normalizes decimal/hex/octal hosts to
  // dotted-quad form, so obfuscated literals are covered too.
  const bareHost = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(bareHost)) {
    if (isBlockedAddress(bareHost)) {
      throw new UnsafeUrlError('URL resolves to a private, loopback, or reserved IP address.');
    }
    return url.toString();
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await withTimeout(
      resolver.lookup(bareHost, { all: true, verbatim: true }),
      DNS_TIMEOUT_MS,
      'DNS resolution',
    );
  } catch {
    throw new UnsafeUrlError('Hostname could not be resolved.');
  }

  if (records.length === 0) {
    throw new UnsafeUrlError('Hostname did not resolve to any address.');
  }

  for (const { address } of records) {
    if (isBlockedAddress(address)) {
      throw new UnsafeUrlError('URL resolves to a private, loopback, or reserved IP address.');
    }
  }

  return url.toString();
}
