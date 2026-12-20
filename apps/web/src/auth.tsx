import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, tokens, ApiError } from './api';
import { pushLogin, pushLogout } from './push';

export interface Me {
  user_id: string;
  type: 'ADMIN' | 'SELLER_USER' | 'CUSTOMER';
  roles: string[];
  seller_id: number | null;
  seller_status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED' | 'DISABLED' | null;
  seller_status_reason?: string | null;
  seller_name?: string | null;
  branch_ids: number[];
  permissions: string[];
  /** Staff only: authenticator set up, and passed by this login. */
  mfa?: { enabled: boolean; verified: boolean; required: boolean } | null;
}

interface AuthValue {
  me: Me | null;
  loading: boolean;
  login: (identifier: string, password: string, otp?: string) => Promise<Me>;
  /** Re-reads the profile — after the authenticator is set up. */
  reload: () => Promise<void>;
  logout: () => Promise<void>;
  can: (permission: string) => boolean;
}

const Ctx = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!tokens.access && !tokens.refresh) { setMe(null); setLoading(false); return; }
    try {
      const profile = await api<Me>('/v1/auth/me');
      setMe(profile);
      void pushLogin(profile.user_id);
    } catch {
      tokens.clear();
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  const reload = load;
  // When the API client discovers the session is dead (expired refresh,
  // password change, revoked elsewhere), the app must fall back to the login
  // screen instead of polling forever as a zombie.
  useEffect(() => {
    const onDead = () => { setMe(null); void pushLogout(); };
    // The server wants the authenticator step: re-read the profile so the
    // app shows the setup screen (or sends an old session back to sign in).
    const onMfa = () => { void load(); };
    window.addEventListener('leoex:unauthenticated', onDead);
    window.addEventListener('leoex:mfa', onMfa);
    return () => { window.removeEventListener('leoex:unauthenticated', onDead); window.removeEventListener('leoex:mfa', onMfa); };
  }, []);

  const login = useCallback(async (identifier: string, password: string, otp?: string) => {
    const res = await api<{ access_token: string; refresh_token: string }>('/v1/auth/login', {
      method: 'POST', body: { identifier, password, ...(otp ? { otp } : {}) },
    });
    tokens.set(res.access_token, res.refresh_token);
    const profile = await api<Me>('/v1/auth/me');
    setMe(profile);
    void pushLogin(profile.user_id);
    return profile;
  }, []);

  const logout = useCallback(async () => {
    const refresh = tokens.refresh;
    if (refresh) {
      try { await api('/v1/auth/logout', { method: 'POST', body: { refresh_token: refresh } }); }
      catch (e) { if (!(e instanceof ApiError)) throw e; }
    }
    tokens.clear();
    setMe(null);
    void pushLogout();
  }, []);

  /**
   * Permission check for rendering only. The server re-authorises every
   * request against the grant tables, so hiding a button is a courtesy, not a
   * control — a stale or tampered client gains nothing.
   */
  const can = useCallback(
    (permission: string) => Boolean(me?.permissions.includes(permission)),
    [me],
  );

  const value = useMemo(() => ({ me, loading, login, logout, can, reload }), [me, loading, login, logout, can, reload]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
