import { describe, expect, it } from 'vitest';
import { sendPush, sendPushTo, type PushFetch } from './push.js';

const capture = (status: number, body: unknown) => {
  const calls: { url: string; init: { method: string; headers: Record<string, string>; body?: string } }[] = [];
  const fetch: PushFetch = async (url, init) => { calls.push({ url, init }); return { status, text: async () => JSON.stringify(body) }; };
  return { fetch, calls };
};
const config = { appId: 'cd95a153-b771-43fe-9a14-e761a175b8bb', apiKey: 'os_v2_app_secret' };

describe('sendPush (OneSignal)', () => {
  it('targets external ids with the app id and reads the notification id back', async () => {
    const { fetch, calls } = capture(200, { id: 'n-1', recipients: 2 });
    const r = await sendPush(config, ['12', '12', '15'], { title: 'Delivered', body: 'LEO-1 delivered', data: { tn: 'LEO-1' } }, fetch);
    expect(r).toMatchObject({ ok: true, providerRef: 'n-1', recipients: 2 });
    const sent = JSON.parse(calls[0]!.init.body!);
    expect(sent.app_id).toBe(config.appId);
    expect(sent.include_aliases.external_id).toEqual(['12', '15']);
    expect(sent.contents.en).toBe('LEO-1 delivered');
    expect(calls[0]!.init.headers.Authorization).toBe('Key os_v2_app_secret');
  });

  it('can address raw subscription ids for devices that never linked a user', async () => {
    const { fetch, calls } = capture(200, { id: 'n-3', recipients: 1 });
    const r = await sendPushTo(config, { subscriptionIds: ['sub-a', 'sub-a', 'sub-b'] }, { title: 't', body: 'b' }, fetch);
    expect(r.ok).toBe(true);
    const sent = JSON.parse(calls[0]!.init.body!);
    expect(sent.include_subscription_ids).toEqual(['sub-a', 'sub-b']);
    expect(sent.include_aliases).toBeUndefined();
  });

  it('attaches a picture for Android, web and iOS when an image URL is given', async () => {
    const { fetch, calls } = capture(200, { id: 'n-4' });
    await sendPush(config, ['1'], { title: 't', body: 'b', imageUrl: 'https://leoex.lk/v1/public/media/9' }, fetch);
    const sent = JSON.parse(calls[0]!.init.body!);
    expect(sent.big_picture).toBe('https://leoex.lk/v1/public/media/9');
    expect(sent.chrome_web_image).toBe('https://leoex.lk/v1/public/media/9');
    expect(sent.ios_attachments.picture).toBe('https://leoex.lk/v1/public/media/9');
    expect(sent.data.image).toBe('https://leoex.lk/v1/public/media/9');
  });

  it('uses Basic auth for a legacy REST key', async () => {
    const { fetch, calls } = capture(200, { id: 'n-2' });
    await sendPush({ ...config, apiKey: 'legacy' }, ['1'], { title: 't', body: 'b' }, fetch);
    expect(calls[0]!.init.headers.Authorization).toBe('Basic legacy');
  });

  it('treats "no subscribed devices" as a reported failure, not a crash', async () => {
    const { fetch } = capture(200, { id: '', errors: ['All included players are not subscribed'] });
    const r = await sendPush(config, ['1'], { title: 't', body: 'b' }, fetch);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not subscribed/);
    const none = await sendPush(config, [], { title: 't', body: 'b' }, fetch);
    expect(none.error).toBe('No recipients');
    const unconfigured = await sendPush({ appId: '', apiKey: '' }, ['1'], { title: 't', body: 'b' }, fetch);
    expect(unconfigured.ok).toBe(false);
  });
});
