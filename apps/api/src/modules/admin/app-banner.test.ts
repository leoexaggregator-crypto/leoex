import { describe, expect, it } from 'vitest';
import { bannerLink, bannerProblem, publicBanner, type BannerConfig } from './app-banner.js';

describe('the banner picture', () => {
  it('accepts the design size and its larger and slightly-off copies', () => {
    expect(bannerProblem({ width: 1200, height: 500 }, 300_000)).toBeNull();
    expect(bannerProblem({ width: 2400, height: 1000 }, 900_000)).toBeNull();
    expect(bannerProblem({ width: 1200, height: 520 }, 300_000)).toBeNull();
  });

  it('refuses the wrong shape, and says the size it should be', () => {
    expect(bannerProblem({ width: 1080, height: 1080 }, 300_000)).toContain('1200 × 500 px');
    expect(bannerProblem({ width: 1920, height: 1080 }, 300_000)).toContain('wrong shape');
  });

  it('refuses a picture too small or too heavy for a phone', () => {
    expect(bannerProblem({ width: 600, height: 250 }, 80_000)).toContain('too small');
    expect(bannerProblem({ width: 1200, height: 500 }, 3_000_000)).toContain('under 1.5 MB');
    expect(bannerProblem(null, 10)).toContain('not a readable');
  });
});

describe('the banner link', () => {
  it('only goes to our own site or WhatsApp', () => {
    expect(bannerLink('https://leoex.lk/become-a-seller')).toBe('https://leoex.lk/become-a-seller');
    expect(bannerLink('https://wa.me/94787275335')).toBe('https://wa.me/94787275335');
    expect(bannerLink('https://evil.example/leoex.lk')).toBeNull();
    expect(bannerLink('http://leoex.lk/')).toBeNull();
    expect(bannerLink('javascript:alert(1)')).toBeNull();
    expect(bannerLink('')).toBeNull();
  });
});

describe('what an app is given', () => {
  const on: BannerConfig = { enabled: true, fileId: '41', audience: 'all', link: null, alt: '', width: 1200, height: 500, updatedAt: null };

  it('shows the banner to the audience it was set for', () => {
    expect(publicBanner(on, 'seller')).toMatchObject({ image_url: 'https://leoex.lk/v1/public/media/41', width: 1200, height: 500 });
    expect(publicBanner({ ...on, audience: 'customer' }, 'seller')).toBeNull();
    expect(publicBanner({ ...on, audience: 'customer' }, 'customer')).not.toBeNull();
  });

  it('shows nothing when it is off or has no picture', () => {
    expect(publicBanner({ ...on, enabled: false }, 'seller')).toBeNull();
    expect(publicBanner({ ...on, fileId: null }, 'seller')).toBeNull();
  });
});
