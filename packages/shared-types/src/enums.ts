export const SELLER_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED', 'DISABLED'] as const;
export type SellerStatus = (typeof SELLER_STATUSES)[number];

export const INTEGRATION_TYPES = ['API', 'MANUAL'] as const;
export type IntegrationType = (typeof INTEGRATION_TYPES)[number];

export const CARRIER_OPERATIONS = [
  'RATE', 'CREATE_SHIPMENT', 'PICKUP', 'CANCEL', 'TRACK', 'LABEL', 'COD', 'RETURN',
] as const;
export type CarrierOperation = (typeof CARRIER_OPERATIONS)[number];

export const SELECTION_STRATEGIES = [
  'MANUAL', 'CHEAPEST', 'FASTEST', 'RECOMMENDED', 'PRIORITY',
] as const;
export type SelectionStrategy = (typeof SELECTION_STRATEGIES)[number];

/** Charge line types. Sign convention is carried by `payer`/`payee`, not the amount. */
export const CHARGE_TYPES = [
  'COURIER_COST', 'FUEL_SURCHARGE', 'REMOTE_AREA_FEE', 'OVERSIZE_FEE',
  'PLATFORM_MARGIN', 'SELLER_MARGIN',
  'COD_FEE', 'PICKUP_FEE', 'INSURANCE_FEE', 'PACKAGING_FEE',
  'RETURN_FEE', 'REATTEMPT_FEE', 'TAX', 'DISCOUNT',
  /** What the carrier bills us to bring a refused parcel back — a cost no customer line covers. */
  'COURIER_RETURN_COST',
] as const;
export type ChargeType = (typeof CHARGE_TYPES)[number];

export const PARTIES = ['CUSTOMER', 'SELLER', 'PLATFORM', 'COURIER'] as const;
export type Party = (typeof PARTIES)[number];

export const MARGIN_MODES = ['FLAT', 'PERCENT', 'HYBRID', 'SLAB'] as const;
export type MarginMode = (typeof MARGIN_MODES)[number];

export const FEE_TYPES = [
  'COD', 'RETURN', 'PICKUP', 'INSURANCE', 'PACKAGING', 'FUEL', 'REATTEMPT',
] as const;
export type FeeType = (typeof FEE_TYPES)[number];

export const COD_STATUSES = [
  'PENDING', 'COLLECTED', 'IN_REMITTANCE', 'REMITTED', 'SETTLED',
  'FAILED', 'RETURNED', 'DISPUTED', 'WRITTEN_OFF',
] as const;
export type CodStatus = (typeof COD_STATUSES)[number];

export const SETTLEMENT_STATUSES = [
  'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PROCESSING', 'PAID', 'FAILED', 'ADJUSTED',
] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];

export const SETTLEMENT_CYCLES = [
  'DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'ON_DEMAND', 'THRESHOLD',
] as const;
export type SettlementCycle = (typeof SETTLEMENT_CYCLES)[number];

export const RETURN_ORIGINS = [
  'FAILED_DELIVERY', 'CUSTOMER_REQUEST', 'SELLER_RECALL', 'CARRIER_INITIATED',
] as const;
export type ReturnOrigin = (typeof RETURN_ORIGINS)[number];

export const RETURN_STATUSES = [
  'REQUESTED', 'ACCEPTED', 'RETURNING', 'RECEIVED', 'REJECTED', 'CANCELLED',
] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const COD_MODES = ['COD_INCLUSIVE', 'SELLER_PAID'] as const;
export type CodMode = (typeof COD_MODES)[number];

export const EXTERNAL_REF_TYPES = ['AWB', 'RETURN', 'PICKUP_REF'] as const;
export type ExternalRefType = (typeof EXTERNAL_REF_TYPES)[number];

export const NOTIFICATION_CHANNELS = ['PUSH', 'SMS', 'EMAIL', 'IN_APP', 'WHATSAPP'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const LEDGER_ACCOUNTS = [
  'CARRIER_COD_RECEIVABLE', 'PLATFORM_CASH', 'SELLER_PAYABLE', 'CARRIER_PAYABLE',
  'PLATFORM_REVENUE', 'SELLER_WALLET', 'COD_VARIANCE',
] as const;
export type LedgerAccountCode = (typeof LEDGER_ACCOUNTS)[number];

export const USER_TYPES = ['ADMIN', 'SELLER_USER', 'CUSTOMER'] as const;
export type UserType = (typeof USER_TYPES)[number];
