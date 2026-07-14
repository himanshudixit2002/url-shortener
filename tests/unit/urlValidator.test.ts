import { describe, it, expect } from 'vitest';
import { validateLongUrl, isBlockedAddress } from '../../src/security/urlValidator';
import { ValidationError, UnsafeUrlError } from '../../src/errors';

function fakeResolver(table: Record<string, string[]>) {
  return {
    async lookup(hostname: string) {
      const addrs = table[hostname];
      if (!addrs) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
      return addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    },
  };
}

const publicDns = fakeResolver({ 'example.com': ['93.184.216.34'] });

describe('isBlockedAddress', () => {
  it('blocks IPv4 loopback, private, link-local, CGNAT and reserved ranges', () => {
    const blocked = [
      '127.0.0.1', '127.255.255.255',
      '10.0.0.1', '10.255.255.255',
      '172.16.0.1', '172.31.255.254',
      '192.168.0.1', '192.168.255.255',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '255.255.255.255',
      '224.0.0.1',
      '192.0.2.1',
    ];
    for (const ip of blocked) {
      expect(isBlockedAddress(ip), `${ip} should be blocked`).toBe(true);
    }
  });

  it('allows public IPv4 addresses', () => {
    const allowed = ['93.184.216.34', '8.8.8.8', '1.1.1.1', '172.32.0.1', '11.0.0.1', '100.128.0.1'];
    for (const ip of allowed) {
      expect(isBlockedAddress(ip), `${ip} should be allowed`).toBe(false);
    }
  });

  it('blocks IPv6 loopback, unspecified, ULA, link-local and mapped-private addresses', () => {
    const blocked = [
      '::1',
      '::',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.5',
      '::ffff:192.168.1.1',
      '64:ff9b::127.0.0.1',
      '2001:db8::1',
    ];
    for (const ip of blocked) {
      expect(isBlockedAddress(ip), `${ip} should be blocked`).toBe(true);
    }
  });

  it('allows public IPv6 addresses', () => {
    const allowed = ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8'];
    for (const ip of allowed) {
      expect(isBlockedAddress(ip), `${ip} should be allowed`).toBe(false);
    }
  });
});

describe('validateLongUrl', () => {
  it('accepts a well-formed public URL', async () => {
    const url = await validateLongUrl('https://example.com/some/path?q=1', { resolver: publicDns });
    expect(url).toBe('https://example.com/some/path?q=1');
  });

  it('rejects malformed URLs with ValidationError', async () => {
    await expect(validateLongUrl('not a url', { resolver: publicDns })).rejects.toBeInstanceOf(ValidationError);
    await expect(validateLongUrl('http://', { resolver: publicDns })).rejects.toBeInstanceOf(ValidationError);
  });

  it('rejects non-http(s) schemes', async () => {
    for (const bad of ['file:///etc/passwd', 'ftp://example.com/x', 'javascript:alert(1)', 'gopher://example.com']) {
      await expect(validateLongUrl(bad, { resolver: publicDns })).rejects.toBeInstanceOf(UnsafeUrlError);
    }
  });

  it('rejects URLs with embedded credentials', async () => {
    await expect(validateLongUrl('https://user:pass@example.com/', { resolver: publicDns }))
      .rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('rejects localhost by name without consulting DNS', async () => {
    await expect(validateLongUrl('http://localhost/admin', { resolver: publicDns }))
      .rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(validateLongUrl('http://foo.localhost/', { resolver: publicDns }))
      .rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('rejects literal private/loopback IPs without consulting DNS', async () => {
    const targets = [
      'http://127.0.0.1/',
      'http://127.0.0.1:8080/admin',
      'http://10.1.2.3/',
      'http://192.168.1.1/router',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://[fd00::1]/',
    ];
    for (const t of targets) {
      await expect(validateLongUrl(t, { resolver: publicDns }), t).rejects.toBeInstanceOf(UnsafeUrlError);
    }
  });

  it('rejects obfuscated loopback literals normalized by the URL parser', async () => {
    for (const t of ['http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/']) {
      await expect(validateLongUrl(t, { resolver: publicDns }), t).rejects.toBeInstanceOf(UnsafeUrlError);
    }
  });

  it('rejects hostnames whose DNS resolves to a private address', async () => {
    const resolver = fakeResolver({ 'internal.example.com': ['10.0.0.7'] });
    await expect(validateLongUrl('https://internal.example.com/x', { resolver }))
      .rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('rejects hostnames where ANY record in a mixed DNS answer is private', async () => {
    const resolver = fakeResolver({ 'evil.example.com': ['93.184.216.34', '169.254.169.254'] });
    await expect(validateLongUrl('https://evil.example.com/', { resolver }))
      .rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('rejects hostnames resolving to IPv6 loopback via mapped addresses', async () => {
    const resolver = fakeResolver({ 'sneaky.example.com': ['::ffff:127.0.0.1'] });
    await expect(validateLongUrl('https://sneaky.example.com/', { resolver }))
      .rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('rejects unresolvable hostnames', async () => {
    await expect(validateLongUrl('https://does-not-exist.example.invalid/', { resolver: publicDns }))
      .rejects.toBeInstanceOf(UnsafeUrlError);
  });
});
