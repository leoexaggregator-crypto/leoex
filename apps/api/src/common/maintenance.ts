import type { PrismaService } from './prisma.service.js';

/**
 * Maintenance mode.
 *
 * One switch (`maintenance.enabled`) takes the whole platform — website,
 * seller portal, both mobile apps — behind a "we'll be back soon" page.
 * Platform staff (ADMIN-type principals: super admin, admin, staff roles)
 * keep working so the maintenance itself can be done and the switch turned
 * back off; sellers, customers and anonymous callers get 503 MAINTENANCE.
 *
 * The state is read from system settings with a short cache so the check
 * costs nothing per request, and the cache is dropped the moment an admin
 * saves the setting so turning it off releases everyone immediately.
 */
export interface MaintenanceState {
  readonly enabled: boolean;
  readonly message: string;
  /**
   * Which page the website shows while the switch is on (`maintenance.page`):
   * `maintenance` = "We'll be back soon" (planned work), `down` = "Server down"
   * with the broken-down lorry (something broke). The lock-out is the same.
   */
  readonly page: MaintenancePageKind;
}

export type MaintenancePageKind = 'maintenance' | 'down';

export const DEFAULT_MAINTENANCE_MESSAGE = 'LEOEX is down for scheduled maintenance. We will be back soon — thank you for your patience.';
export const DEFAULT_DOWN_MESSAGE = 'Our server is down right now and our team is already fixing it. Parcels on the road keep moving — please try again in a little while.';

const CACHE_MS = 10_000;
let cached: { state: MaintenanceState; at: number } | null = null;

export async function readMaintenance(prisma: PrismaService): Promise<MaintenanceState> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.state;
  const rows = await prisma.systemSetting.findMany({ where: { companyId: 1, key: { in: ['maintenance.enabled', 'maintenance.message', 'maintenance.page'] } } });
  const enabled = rows.find((r) => r.key === 'maintenance.enabled')?.value === true;
  const page: MaintenancePageKind = rows.find((r) => r.key === 'maintenance.page')?.value === 'down' ? 'down' : 'maintenance';
  const raw = rows.find((r) => r.key === 'maintenance.message')?.value;
  // The seeded text says "scheduled maintenance", which is wrong on the server
  // down page, so it counts as "no message typed" and each page uses its own.
  const typed = typeof raw === 'string' && raw.trim() && raw.trim() !== DEFAULT_MAINTENANCE_MESSAGE ? raw.trim() : '';
  const message = typed || (page === 'down' ? DEFAULT_DOWN_MESSAGE : DEFAULT_MAINTENANCE_MESSAGE);
  const state = { enabled, message, page };
  cached = { state, at: Date.now() };
  return state;
}

/** Called after a `maintenance.*` setting is saved so the change is instant. */
export function bustMaintenanceCache(): void {
  cached = null;
}

/**
 * Routes that stay open while maintenance is on, for everyone. They are what
 * the maintenance pages themselves need: the status the apps and website poll,
 * sign-in so staff can get in (the login itself refuses non-staff), session
 * refresh/logout so nobody is stuck with a dead token, health checks, and the
 * courier webhooks — status updates arriving mid-maintenance must not be lost.
 */
const OPEN_PATHS: readonly RegExp[] = [
  /^\/v1\/public\/(app-config|maintenance)$/,
  /^\/v1\/auth\/(login|refresh|logout|me)$/,
  /^\/health$/,
  /^\/hooks\//,
  // The WhatsApp bridge, for the same reason as the carrier webhooks: the
  // service reaches this app to answer a customer asking where their parcel is,
  // and its reachability probe treats a 503 as this app being broken.
  /^\/v1\/integrations\/whatsapp(\/|$)/,
];

/** Pure decision: may this request proceed while maintenance is on? */
export function maintenanceAllows(path: string, principalType: 'ADMIN' | 'SELLER_USER' | 'CUSTOMER' | null | undefined): boolean {
  if (principalType === 'ADMIN') return true;
  const clean = path.split('?')[0]!.replace(/\/+$/, '') || '/';
  return OPEN_PATHS.some((re) => re.test(clean));
}
