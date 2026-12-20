/**
 * Readable names for the codes the API sends (statuses, methods, types).
 *
 * The admin screens used to print the raw code, lower-cased — "netted off
 * cod", "in remittance", "pending approval", "half open" — which reads like a
 * database, not a courier office. Every badge and filter now goes through
 * here, in the words the finance guide uses (see FinanceHelp.tsx).
 *
 * A code that is not listed falls back to "Sentence case", so a new status
 * still reads acceptably before anyone names it.
 */
const NAMES: Record<string, string> = {
  // General
  PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled', FAILED: 'Failed',
  ACTIVE: 'Active', SUSPENDED: 'Suspended', DISABLED: 'Disabled', DRAFT: 'Draft', REQUESTED: 'Requested',
  COMPLETED: 'Completed', SCHEDULED: 'Scheduled', WITHDRAWN: 'Withdrawn', IN_PROGRESS: 'In progress', DONE: 'Done',
  OPEN: 'Open', CLOSED: 'Closed', RESOLVED: 'Resolved', WAITING_ON_USER: 'Waiting for reply',
  // COD
  COLLECTED: 'Collected by rider', IN_REMITTANCE: 'Courier sending', REMITTED: 'Received from courier',
  SETTLED: 'Paid to merchant', DISPUTED: 'Disputed', WRITTEN_OFF: 'Written off', RETURNED: 'Returned',
  COD_INCLUSIVE: 'Recipient pays delivery in COD', SELLER_PAID: 'Merchant pays delivery',
  IMPORTED: 'Imported', RECONCILING: 'Being matched', RECONCILED: 'Matched',
  // Payouts
  PENDING_APPROVAL: 'Waiting for approval', PROCESSING: 'Being paid', PAID: 'Paid', ADJUSTED: 'Corrected',
  DAILY: 'Daily', WEEKLY: 'Weekly', BIWEEKLY: 'Every 2 weeks', MONTHLY: 'Monthly', ON_DEMAND: 'On request',
  THRESHOLD: 'When balance reaches a limit',
  CREDIT: 'Credit note', DEBIT: 'Debit note',
  BANK_TRANSFER: 'Bank transfer', BANK_DEPOSIT: 'Bank deposit', CASH: 'Cash', CHEQUE: 'Cheque', ONLINE: 'Online',
  RIDER: 'Given to rider', NETTED_OFF_COD: 'Deducted from COD', WRITE_OFF: 'Written off',
  SELLER_REMITTANCE: 'Cash paid in',
  // Who
  SENDER: 'Sender (counter)', RECIPIENT: 'Recipient', CUSTOMER: 'Customer', SELLER: 'Merchant',
  PLATFORM: 'LEOEX', COURIER: 'Courier', ADMIN: 'Admin', SELLER_USER: 'Merchant staff',
  // Charges
  COURIER_COST: 'Courier cost', FUEL_SURCHARGE: 'Fuel surcharge', REMOTE_AREA_FEE: 'Remote area fee',
  OVERSIZE_FEE: 'Oversize fee', PLATFORM_MARGIN: 'LEOEX margin', SELLER_MARGIN: 'Merchant commission',
  COD_FEE: 'COD handling fee', PICKUP_FEE: 'Pickup fee', INSURANCE_FEE: 'Insurance fee', PACKAGING_FEE: 'Packaging fee',
  RETURN_FEE: 'Return charge', REATTEMPT_FEE: 'Re-delivery fee', TAX: 'Tax', DISCOUNT: 'Discount',
  COURIER_RETURN_COST: 'Return cost (courier)',
  COD: 'COD', RETURN: 'Return', PICKUP: 'Pickup', INSURANCE: 'Insurance', PACKAGING: 'Packaging',
  FUEL: 'Fuel', REATTEMPT: 'Re-delivery',
  // Ledger transaction types
  SHIPMENT: 'Delivery', COD_TRANSACTION: 'COD collected', COD_REMITTANCE: 'COD remittance',
  SETTLEMENT: 'Merchant payout', CARRIER_PAYMENT: 'Courier payment',
  ASSET: 'Asset', LIABILITY: 'Liability', INCOME: 'Income', EXPENSE: 'Expense',
  // Pricing
  FLAT: 'Fixed amount', PERCENT: 'Percentage', HYBRID: 'Fixed + percentage', SLAB: 'By weight',
  PUBLISHED: 'Live', ARCHIVED: 'Archived', DOMESTIC: 'Local', INTERNATIONAL: 'International',
  CHEAPEST: 'Cheapest', FASTEST: 'Fastest', RECOMMENDED: 'Recommended', PRIORITY: 'By priority', MANUAL: 'Manual',
  GLOBAL: 'Everywhere', COUNTRY: 'One country', BRANCH: 'One branch', SELF: 'Own only',
  // Couriers and bookings
  API: 'Automatic (API)', SANDBOX: 'Test mode', PRODUCTION: 'Live',
  NOT_REQUIRED: 'Not needed', BOOKED: 'Booked with courier',
  WEBHOOK: 'Courier update', POLL: 'Courier check', SYSTEM: 'System',
  FAILED_DELIVERY: 'Delivery failed', CUSTOMER_REQUEST: 'Recipient asked', SELLER_RECALL: 'Merchant recalled',
  CARRIER_INITIATED: 'Courier sent back', ACCEPTED: 'Accepted', RECEIVED: 'Received back', RETURNING: 'On the way back',
  // Messages
  PUSH: 'App notification', SMS: 'SMS', EMAIL: 'Email', IN_APP: 'In the app', WHATSAPP: 'WhatsApp',
  QUEUED: 'Waiting to send', SENT: 'Sent', DELIVERED: 'Delivered', READ: 'Read', SKIPPED: 'Skipped',
  // Tickets
  LOW: 'Low', NORMAL: 'Normal', HIGH: 'High', URGENT: 'Urgent',
  DELIVERY_ISSUE: 'Delivery problem', COURIER_ISSUE: 'Courier problem', PAYMENT_ISSUE: 'Payment problem',
  COD_ISSUE: 'COD problem', SELLER_ISSUE: 'Merchant problem', TECHNICAL_ISSUE: 'Technical problem', OTHER: 'Other',
};

/** Codes whose meaning depends on where they appear. */
const IN: Record<string, Record<string, string>> = {
  // A courier's automatic pause after repeated errors ("circuit breaker").
  breaker: { CLOSED: 'Working', OPEN: 'Paused after errors', HALF_OPEN: 'Trying again' },
  integration: { MANUAL: 'Booked by staff', API: 'Automatic (API)' },
};

export function human(code: unknown, kind?: keyof typeof IN): string {
  const c = String(code ?? '');
  if (!c) return '—';
  const hit = (kind && IN[kind]?.[c]) ?? NAMES[c];
  if (hit) return hit;
  const words = c.replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
