import { api } from './api';

/**
 * Push subscription glue.
 *
 * On the public site the OneSignal web SDK runs in the browser; inside the
 * Android shells the native SDK does, and the web app only tells it who is
 * signed in through the `Android` bridge. Either way the subscription is
 * keyed by our user id (OneSignal "external id"), which is what the server
 * targets — it never needs to know device tokens.
 */
declare global {
  interface Window {
    OneSignalDeferred?: ((os: OneSignalLike) => void | Promise<void>)[];
    Android?: { pushLogin?: (userId: string) => void; pushLogout?: () => void; printHtml?: (html: string, job: string) => void };
  }
}
interface OneSignalLike {
  init(opts: { appId: string; allowLocalhostAsSecureOrigin?: boolean; serviceWorkerPath?: string; serviceWorkerParam?: { scope: string } }): Promise<void>;
  login(externalId: string): Promise<void>;
  logout(): Promise<void>;
  Notifications: { requestPermission(): Promise<void>; permission: boolean };
}

const inAndroidShell = () => typeof window !== 'undefined' && window.location.hostname === 'appassets.androidplatform.net';
let initialised: Promise<boolean> | null = null;

/** Loads the SDK once, only on the real site. Resolves false when push is off or unavailable. */
export function initPush(): Promise<boolean> {
  if (initialised) return initialised;
  initialised = (async () => {
    if (inAndroidShell() || typeof window === 'undefined' || !('serviceWorker' in navigator)) return false;
    try {
      const cfg = await api<{ provider: string; app_id: string | null; enabled: boolean }>('/v1/public/push-config');
      if (!cfg.enabled || !cfg.app_id || cfg.provider !== 'onesignal') return false;
      window.OneSignalDeferred = window.OneSignalDeferred || [];
      const script = document.createElement('script');
      script.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
      script.defer = true;
      document.head.appendChild(script);
      const appId = cfg.app_id;
      await new Promise<void>((resolve) => {
        window.OneSignalDeferred!.push(async (os) => {
          try { // Scoped to /push/ so the CDN-driven worker cannot intercept /v1 API calls.
          await os.init({ appId, serviceWorkerPath: 'push/OneSignalSDKWorker.js', serviceWorkerParam: { scope: '/push/' } }); } catch { /* blocked or unsupported */ }
          resolve();
        });
      });
      return true;
    } catch { return false; }
  })();
  return initialised;
}

export async function pushLogin(userId: string): Promise<void> {
  if (inAndroidShell()) { try { window.Android?.pushLogin?.(userId); } catch { /* old shell */ } return; }
  if (!(await initPush())) return;
  window.OneSignalDeferred?.push(async (os) => {
    try { await os.login(userId); await os.Notifications.requestPermission(); } catch { /* user said no */ }
  });
}

export async function pushLogout(): Promise<void> {
  if (inAndroidShell()) { try { window.Android?.pushLogout?.(); } catch { /* old shell */ } return; }
  if (!(await initPush())) return;
  window.OneSignalDeferred?.push(async (os) => { try { await os.logout(); } catch { /* not subscribed */ } });
}
