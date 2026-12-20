/**
 * Seller account status → what the portal may still do.
 *
 * Pure so it can be tested without Nest. A seller that is not APPROVED keeps
 * read access to everything (their history does not vanish because they were
 * suspended) and keeps the handful of write endpoints that let them fix the
 * thing blocking approval — documents, bank details, profile, support. Every
 * other write is refused with a message that says what to do next.
 */
export type SellerStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED' | 'DISABLED';

/** Writes a non-approved seller may still perform, matched on the path after /v1/seller/. */
export const ONBOARDING_WRITE_PATHS: readonly RegExp[] = [
  /^documents(\/|$)/,
  /^bank-accounts(\/|$)/,
  /^profile$/,
  /^password$/,
  /^tickets(\/|$)/,
  /^notifications\/read$/,
  /^branches(\/|$)/,
  /^staff(\/|$)/,
  /^devices(\/|$)/,
  // A suspended shop must still be able to pay what it owes — often that
  // debt is the reason it was suspended.
  /^topups(\/|$)/,
];

export interface AccessDecision {
  readonly allowed: boolean;
  readonly message: string;
}

const MESSAGES: Record<Exclude<SellerStatus, 'APPROVED'>, string> = {
  PENDING: 'Your account is waiting for approval. You can complete your profile and upload documents, but not book deliveries yet.',
  REJECTED: 'Your application was not approved. Update your details or contact support to have it reviewed again.',
  SUSPENDED: 'Your account is suspended. Existing shipments continue; new bookings are paused until support lifts the suspension.',
  DISABLED: 'This account has been closed.',
};

export function sellerAccess(status: string, method: string, path: string): AccessDecision {
  if (status === 'APPROVED') return { allowed: true, message: '' };
  const verb = method.toUpperCase();
  if (verb === 'GET' || verb === 'HEAD' || verb === 'OPTIONS') return { allowed: true, message: '' };

  const rel = path.replace(/^\/?v1\/seller\/?/, '').replace(/\/+$/, '');
  if (status === 'DISABLED') return { allowed: false, message: MESSAGES.DISABLED };
  if (ONBOARDING_WRITE_PATHS.some((re) => re.test(rel))) return { allowed: true, message: '' };

  const message = MESSAGES[status as Exclude<SellerStatus, 'APPROVED'>] ?? MESSAGES.DISABLED;
  return { allowed: false, message };
}
