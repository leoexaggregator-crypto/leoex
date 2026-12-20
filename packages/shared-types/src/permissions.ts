/**
 * Permissions are `resource.action` strings. They are data in the database, but
 * the canonical list lives here so that route guards are compile-time checked
 * and a typo becomes a build failure rather than an open endpoint.
 */
export const PERMISSIONS = [
  // Orders & shipments
  'order.create', 'order.read', 'order.update', 'order.cancel',
  // A seller asks; the platform decides. Held by every seller role, including
  // branch staff who may not cancel outright.
  'order.cancel_request',
  'shipment.read', 'shipment.status.update', 'shipment.assign_awb', 'shipment.rebook',
  /**
   * Moving many parcels at once.
   *
   * Restricted, and deliberately not the same key as the single update. One
   * parcel forced to DELIVERED is a correction; two hundred of them release
   * COD into settlement in one click and are almost impossible to unpick.
   */
  'shipment.status.bulk_update',
  'label.print', 'pickup.manage',

  // Partners
  'seller.read', 'seller.create', 'seller.update', 'seller.approve', 'seller.suspend',
  'seller.impersonate', 'branch.manage', 'staff.manage', 'recipient.read', 'recipient.block',

  // Customers — the senders who hand parcels over (see the Customer model)
  'customer.read', 'customer.write',

  // Carrier network
  'courier.read', 'courier.manage',
  'courier_credential.read', 'courier_credential.write',
  'courier.test_connection', 'courier.api_log.read', 'status_mapping.manage',
  // What we owe the delivery company and what we have paid it. Separate from
  // seller settlement because it is a different counterparty, a different
  // desk, and a different kind of mistake.
  'carrier_settlement.read', 'carrier_settlement.pay',

  // Commercial
  'pricing.view', 'pricing_rule.write', 'pricing_plan.manage', 'pricing.simulate',

  // Money
  //
  // `finance.view` is the money-screen key. It exists because `report.view`
  // was doing two jobs: an operations lead needs delivery reports, and giving
  // them that used to hand over the platform's revenue, margin and every
  // seller's balance as well. Reports and books are now separate keys.
  'finance.view',
  'cod.read', 'cod.reconcile', 'settlement.read', 'settlement.run',
  'settlement.approve', 'adjustment.create', 'adjustment.approve', 'wallet.manage',

  // Returns
  'return.read', 'return.manage', 'return.waive_fee',

  // Platform
  'geo.manage', 'notification_template.manage', 'report.view', 'report.export',
  'audit_log.read', 'system_setting.manage', 'security_setting.manage',
  'admin.manage', 'permission.grant', 'ticket.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Permissions that may only ever belong to a Super Admin.
 *
 * This list is checked in code BEFORE the role/grant tables are consulted, so a
 * bad UI action, a bad migration, or a directly edited database row still
 * cannot escalate a Limited Admin into a Super Admin.
 */
export const RESTRICTED_PERMISSIONS: readonly Permission[] = [
  'shipment.status.bulk_update',
  'courier_credential.read',
  'courier_credential.write',
  'pricing_plan.manage',
  'system_setting.manage',
  'security_setting.manage',
  'admin.manage',
  'permission.grant',
  'settlement.approve',
  'seller.impersonate',
];

export function isRestricted(permission: Permission): boolean {
  return RESTRICTED_PERMISSIONS.includes(permission);
}

/** The data boundary a role grant applies over. */
export const SCOPE_TYPES = ['GLOBAL', 'COUNTRY', 'SELLER', 'BRANCH', 'SELF'] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

export const SYSTEM_ROLES = {
  SUPER_ADMIN: 'super_admin',
  LIMITED_ADMIN: 'limited_admin',
  /** Platform operations staff — the LEOEX desk. Runs parcels, holds no money or pricing power. */
  LEOEX_STAFF: 'leoex_staff',
  /** The books. Reads every money screen, runs seller payouts, pays the delivery companies. */
  FINANCE_OFFICER: 'finance_officer',
  /**
   * Runs the whole finance desk: the books, both payout runs, collections from
   * merchants (slips, cash, reminders), credit and debit notes, and suspending
   * or reopening a merchant over payment. Releasing a merchant payout stays
   * with the Super Admin.
   */
  FINANCE_MANAGER: 'finance_manager',
  /** The cash desk. Reconciles what the delivery companies remit; cannot pay anyone. */
  CASH_OFFICER: 'cash_officer',
  /** The delivery-company desk. Owns carriers, their rates, their health and their P&L. */
  NETWORK_MANAGER: 'network_manager',
  /** Answers sellers and recipients. Sees parcels, never money. */
  SUPPORT_AGENT: 'support_agent',
  SELLER_OWNER: 'seller_owner',
  BRANCH_MANAGER: 'branch_manager',
  SELLER_STAFF: 'seller_staff',
  CUSTOMER: 'customer',
} as const;

export type SystemRole = (typeof SYSTEM_ROLES)[keyof typeof SYSTEM_ROLES];

/** Default grants seeded at install. Super Admin receives every permission. */
export const DEFAULT_ROLE_PERMISSIONS: Readonly<Record<SystemRole, readonly Permission[]>> = {
  super_admin: PERMISSIONS,

  limited_admin: [
    'order.create', 'order.read', 'order.update', 'order.cancel',
    'order.cancel_request',
    'shipment.read', 'shipment.status.update', 'shipment.assign_awb',
    'label.print', 'pickup.manage',
    'seller.read', 'seller.create', 'seller.update', 'seller.approve',
    'branch.manage', 'staff.manage', 'recipient.read',
    'customer.read', 'customer.write',
    'courier.read', 'status_mapping.manage',
    'pricing.view', 'pricing.simulate',
    // The whole finance desk (owner, 2026-10-04): the admin collects from
    // merchants, books cash and slips, writes credit/debit notes, reconciles
    // COD and may suspend a merchant over payment. Releasing a merchant payout
    // (`settlement.approve`) is still Super Admin only — it is restricted.
    'finance.view', 'cod.read', 'cod.reconcile', 'settlement.read', 'settlement.run',
    'adjustment.create', 'adjustment.approve',
    'carrier_settlement.read', 'carrier_settlement.pay',
    'seller.suspend',
    'return.read', 'return.manage', 'return.waive_fee',
    'report.view', 'report.export', 'audit_log.read', 'ticket.manage',
  ],

  /**
   * The operations desk. Everything needed to move a parcel and answer a
   * seller — record a carrier waybill, push a status, decide a cancellation
   * request, work the manual queue — and nothing that touches money, pricing,
   * carrier credentials or other admins.
   */
  leoex_staff: [
    'order.read', 'order.update', 'order.cancel',
    'shipment.read', 'shipment.status.update', 'shipment.assign_awb',
    'label.print', 'pickup.manage',
    'seller.read', 'branch.manage', 'recipient.read',
    'customer.read', 'customer.write',
    'courier.read',
    'pricing.view',
    'return.read', 'return.manage',
    'report.view', 'ticket.manage',
  ],

  /**
   * The books desk.
   *
   * Every money screen, both payout runs — sellers and delivery companies —
   * and the adjustments that correct them. Deliberately *not* here:
   * `settlement.approve` and `adjustment.approve`, which are Super Admin only.
   * The person who prepares a payment must not be the person who releases it,
   * and that separation is what makes the approval field mean anything.
   */
  finance_officer: [
    'order.read', 'shipment.read',
    'seller.read', 'recipient.read', 'customer.read',
    'courier.read',
    'pricing.view', 'pricing.simulate',
    'finance.view',
    'cod.read', 'cod.reconcile',
    'settlement.read', 'settlement.run',
    'carrier_settlement.read', 'carrier_settlement.pay',
    'adjustment.create',
    'return.read', 'return.waive_fee',
    'report.view', 'report.export', 'audit_log.read',
  ],

  /**
   * The finance manager: everything the books desk has, plus the collecting
   * half — approving payment slips, recording cash, credit and debit notes,
   * payment reminders, and suspending or reopening a merchant over payment.
   * Not `settlement.approve`: the money that leaves the company to a merchant
   * is still released by the Super Admin, so one login cannot both prepare and
   * release a payout.
   */
  finance_manager: [
    'order.read', 'shipment.read',
    'seller.read', 'seller.suspend', 'recipient.read', 'customer.read',
    'courier.read',
    'pricing.view', 'pricing.simulate',
    'finance.view',
    'cod.read', 'cod.reconcile',
    'settlement.read', 'settlement.run',
    'carrier_settlement.read', 'carrier_settlement.pay',
    'adjustment.create', 'adjustment.approve',
    'return.read', 'return.waive_fee',
    'report.view', 'report.export', 'audit_log.read', 'ticket.manage',
  ],

  /**
   * The cash desk — the person who opens the delivery company's remittance
   * file and matches it parcel by parcel. They need to see the money and
   * decide a disputed COD row; they must not be able to pay anybody, because
   * the whole control on remittance fraud is that the desk that says "this
   * came in" is not the desk that says "send this out".
   */
  cash_officer: [
    'order.read', 'shipment.read', 'seller.read', 'recipient.read',
    'courier.read',
    'finance.view',
    'cod.read', 'cod.reconcile',
    'settlement.read',
    'carrier_settlement.read',
    'return.read',
    'report.view', 'ticket.manage',
  ],

  /**
   * The delivery-company desk: who we hand parcels to, on what rates, at what
   * quality, and what that partner actually earns us. Holds
   * `carrier_settlement.read` so the per-carrier P&L is visible — you cannot
   * negotiate a rate card without it — but not `finance.view`, which is the
   * whole company's books rather than this partner's.
   */
  network_manager: [
    'order.read', 'shipment.read', 'shipment.rebook', 'shipment.status.update',
    'seller.read', 'recipient.read',
    'courier.read', 'courier.manage', 'courier.test_connection',
    'courier.api_log.read', 'status_mapping.manage',
    'carrier_settlement.read',
    'pricing.view', 'pricing.simulate', 'pricing_rule.write',
    'return.read', 'return.manage',
    'report.view', 'report.export',
  ],

  /**
   * The support desk. Everything needed to answer "where is my parcel" and
   * act on the answer, and no money at all — not even `report.view`, which
   * carries delivery volumes per seller.
   */
  support_agent: [
    'order.read', 'order.cancel_request',
    'shipment.read', 'label.print',
    'seller.read', 'recipient.read', 'customer.read', 'customer.write',
    'courier.read',
    'return.read',
    'ticket.manage',
  ],

  seller_owner: [
    'order.create', 'order.read', 'order.update', 'order.cancel', 'order.cancel_request',
    'customer.read', 'customer.write',
    'shipment.read', 'label.print', 'pickup.manage',
    'branch.manage', 'staff.manage',
    'pricing.view', 'cod.read', 'settlement.read', 'wallet.manage',
    'return.read', 'return.manage',
    'report.view', 'report.export',
  ],

  branch_manager: [
    'order.create', 'order.read', 'order.update', 'order.cancel', 'order.cancel_request',
    'customer.read', 'customer.write',
    'shipment.read', 'label.print', 'pickup.manage', 'staff.manage',
    'pricing.view', 'cod.read', 'return.read', 'return.manage', 'report.view',
  ],

  seller_staff: [
    'order.create', 'order.read', 'order.cancel_request',
    'shipment.read', 'label.print', 'pickup.manage',
    'customer.read', 'customer.write',
  ],

  customer: [],
};

/** The scope each system role is bound to when granted. */
export const ROLE_SCOPE: Readonly<Record<SystemRole, ScopeType>> = {
  super_admin: 'GLOBAL',
  limited_admin: 'GLOBAL',
  leoex_staff: 'GLOBAL',
  finance_officer: 'GLOBAL',
  finance_manager: 'GLOBAL',
  cash_officer: 'GLOBAL',
  network_manager: 'GLOBAL',
  support_agent: 'GLOBAL',
  seller_owner: 'SELLER',
  branch_manager: 'BRANCH',
  seller_staff: 'BRANCH',
  customer: 'SELF',
};
