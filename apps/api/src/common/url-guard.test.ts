import { describe, expect, it } from 'vitest';
import { CARRIER_HOSTS, UnsafeUrlError, assertSafeOutboundUrl, isPrivateIpv4, isPrivateIpv6 } from './url-guard.js';

describe('outbound URL guard', () => {
  it('accepts a normal carrier endpoint', () => {
    expect(assertSafeOutboundUrl('https://api.daraz.lk/rest/logistics/order/create').hostname).toBe('api.daraz.lk');
    expect(assertSafeOutboundUrl('https://cdn.example.com/label.pdf?x=1').pathname).toBe('/label.pdf');
  });

  it('refuses anything that is not https', () => {
    for (const u of ['http://api.daraz.lk/rest', 'ftp://api.daraz.lk/x', 'file:///etc/passwd', 'gopher://x.y/']) {
      expect(() => assertSafeOutboundUrl(u)).toThrow(UnsafeUrlError);
    }
  });

  it('refuses garbage and relative URLs', () => {
    expect(() => assertSafeOutboundUrl('/rest/order')).toThrow(/valid absolute URL/);
    expect(() => assertSafeOutboundUrl('not a url')).toThrow(UnsafeUrlError);
  });

  it('refuses embedded credentials', () => {
    expect(() => assertSafeOutboundUrl('https://user:pw@api.daraz.lk/')).toThrow(/credentials/);
    expect(() => assertSafeOutboundUrl('https://user@api.daraz.lk/')).toThrow(/credentials/);
  });

  it('refuses loopback, link-local, RFC1918, CGNAT and multicast v4 literals in every spelling', () => {
    for (const u of [
      'https://127.0.0.1/', 'https://127.1/', 'https://0x7f000001/', 'https://2130706433/',
      'https://10.0.0.5/', 'https://172.16.0.1/', 'https://172.31.255.254/', 'https://192.168.1.1/',
      'https://169.254.169.254/latest/meta-data/', 'https://100.64.0.1/', 'https://0.0.0.0/', 'https://224.0.0.1/',
    ]) {
      expect(() => assertSafeOutboundUrl(u), u).toThrow(/private, loopback or link-local/);
    }
    expect(isPrivateIpv4('172.32.0.1')).toBe(false);
    expect(isPrivateIpv4('8.8.8.8')).toBe(false);
  });

  it('refuses loopback, ULA, link-local and mapped-private v6 literals', () => {
    for (const u of ['https://[::1]/', 'https://[::]/', 'https://[fc00::1]/', 'https://[fd12:3456::1]/', 'https://[fe80::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[::ffff:c0a8:1]/', 'https://[64:ff9b::10.0.0.1]/']) {
      expect(() => assertSafeOutboundUrl(u), u).toThrow(UnsafeUrlError);
    }
    expect(isPrivateIpv6('2606:4700::1111')).toBe(false);
    expect(isPrivateIpv6('::ffff:8.8.8.8')).toBe(false);
    expect(assertSafeOutboundUrl('https://[2606:4700::1111]/').hostname).toBe('[2606:4700::1111]');
  });

  it('refuses internal hostnames and single-label hosts', () => {
    for (const u of ['https://localhost/', 'https://LOCALHOST:443/', 'https://db.local/', 'https://vault.internal/', 'https://api.localhost/', 'https://intranet/', 'https://printer.home.arpa/']) {
      expect(() => assertSafeOutboundUrl(u), u).toThrow(UnsafeUrlError);
    }
  });

  it('allows only 443 and 8443 on hosts the admin configured, any port on known carrier hosts', () => {
    expect(assertSafeOutboundUrl('https://gateway.example.com:8443/api').port).toBe('8443');
    expect(() => assertSafeOutboundUrl('https://gateway.example.com:8080/api')).toThrow(/Port 8080/);
    expect(() => assertSafeOutboundUrl('https://gateway.example.com:5432/')).toThrow(/Port 5432/);
    expect(CARRIER_HOSTS).toContain('api.daraz.lk');
    expect(assertSafeOutboundUrl('https://api.daraz.lk:9443/rest').port).toBe('9443');
  });

  it('still applies the address rules to a carrier host spelled as an IP', () => {
    expect(() => assertSafeOutboundUrl('https://10.1.2.3:9443/rest')).toThrow(UnsafeUrlError);
  });
});
