import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appStoreUrl, compareVersions, iosConfig, newestPublished } from './public.controller.js';

describe('compareVersions', () => {
  it('orders numerically per segment, not as strings', () => {
    expect(compareVersions('1.4.0', '1.10.0')).toBe(-1);
    expect(compareVersions('1.10.0', '1.4.0')).toBe(1);
    expect(compareVersions('1.4', '1.4.0')).toBe(0);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
  });
});

describe('newestPublished', () => {
  it('picks the highest versioned APK for the app and ignores the alias and other apps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dl-'));
    for (const f of ['leoex-customer-1.4.0.apk', 'leoex-customer-1.10.0.apk', 'leoex-customer-1.9.0.apk', 'leoex-customer.apk', 'leoex-seller-3.0.0.apk']) writeFileSync(join(dir, f), '');
    expect(newestPublished('customer', dir)).toBe('1.10.0');
    expect(newestPublished('seller', dir)).toBe('3.0.0');
  });
  it('is null when the folder is missing or empty', () => {
    expect(newestPublished('customer', '/nonexistent/dir')).toBeNull();
    expect(newestPublished('customer', mkdtempSync(join(tmpdir(), 'dl-')))).toBeNull();
  });
});

describe('app-config for an iPhone', () => {
  const settings = (rows: Record<string, string>) => (k: string) => rows[k] ?? '';
  const ask = (rows: Record<string, string>, installed = '3.4.0') => iosConfig({ app: 'customer', installed, maintenance: { enabled: false }, get: settings(rows) });
  const store = 'https://apps.apple.com/lk/app/leoex/id1234567890';

  it('is never told to update before the iOS settings exist', () => {
    // Android being forced to 3.9.0 says nothing about the App Store.
    const r = ask({ latest_version: '3.9.0', update_required: 'true', update_url: 'https://leoex.lk/downloads/leoex-customer-3.9.0.apk' });
    expect(r).toMatchObject({ must_update: false, update_available: false, latest_version: null, update_url: '', ios_update_url: '' });
  });

  it('is never sent to an APK', () => {
    const r = ask({ ios_latest_version: '3.9.0', ios_update_required: 'true', ios_update_url: 'https://leoex.lk/downloads/leoex-customer-3.9.0.apk' });
    expect(r.ios_update_url).toBe('');
    // Behind, and required — but with nowhere to send the person, a wall would be a dead end.
    expect(r.must_update).toBe(false);
  });

  it('is blocked when behind, required, and there is a link to the App Store', () => {
    const r = ask({ ios_latest_version: '3.9.0', ios_update_required: 'true', ios_update_url: store });
    expect(r).toMatchObject({ must_update: true, update_available: true, latest_version: '3.9.0', ios_update_url: store, update_url: store });
  });

  it('is left alone when already on the newest', () => {
    expect(ask({ ios_latest_version: '3.4.0', ios_update_required: 'true', ios_update_url: store }).must_update).toBe(false);
  });

  it('still hears about maintenance', () => {
    const r = iosConfig({ app: 'customer', installed: '3.4.0', maintenance: { enabled: true, message: 'Back at 6' }, get: settings({}) });
    expect(r.maintenance).toEqual({ enabled: true, message: 'Back at 6' });
  });
});

describe('appStoreUrl', () => {
  it('accepts the App Store and TestFlight over https, and nothing else', () => {
    expect(appStoreUrl('https://apps.apple.com/app/id1234567890')).toBe('https://apps.apple.com/app/id1234567890');
    expect(appStoreUrl('https://testflight.apple.com/join/AbCdEf')).toBe('https://testflight.apple.com/join/AbCdEf');
    expect(appStoreUrl('http://apps.apple.com/app/id1')).toBe('');
    expect(appStoreUrl('https://apps.apple.com.evil.example/app/id1')).toBe('');
    expect(appStoreUrl('https://leoex.lk/downloads/leoex-customer.apk')).toBe('');
    expect(appStoreUrl('')).toBe('');
  });
});

describe('where the LeoEx app is updated from', () => {
  it('is the Google Play listing for lk.leoex', async () => {
    const { PLAY_LISTING } = await import('./public.controller.js');
    const url = new URL(PLAY_LISTING);
    expect(url.hostname).toBe('play.google.com');
    expect(url.pathname).toBe('/store/apps/details');
    expect(url.searchParams.get('id')).toBe('lk.leoex');
  });
});

