import { lazy, StrictMode, Suspense, useEffect, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useParams } from 'react-router-dom';
import type { ReactNode } from 'react';

import './styles.css';
// The professional theme. Loaded
// after styles.css because it only redefines tokens and restyles primitives —
// no page component knows it exists.
import './pro.css';
import './ops.css';
import './marketing.css';
import { AuthProvider, useAuth } from './auth';
import { Shell, type NavItem, type TabItem } from './components/Shell';
import { Icon } from './components/icons';
import { Spinner } from './components/ui';
import { ToastProvider } from './components/Toast';
import { MaintenanceGate, MaintenanceProvider } from './maintenance';

const Track = lazy(fresh(() => import('./pages/Track')));
const Login = lazy(fresh(() => import('./pages/Login')));
const ForgotPassword = lazy(fresh(() => import('./pages/ForgotPassword')));


/**
 * Pages load on demand. One bundle used to carry all ~60 pages, so the
 * public home page and parcel tracking downloaded the whole admin panel.
 * Each page is now its own file, fetched the first time it is opened.
 */

/**
 * After a deploy, a tab that is already open still knows the old file names;
 * those files are gone, so opening a page would fail. Reload once to pick up
 * the new version instead of showing an error (the flag stops a reload loop).
 */
function fresh<M>(load: () => Promise<M>): () => Promise<M> {
  return () => load().then((m) => { try { sessionStorage.removeItem('leoex:chunk-reload'); } catch { /* private mode */ } return m; }, (err: unknown) => {
    let reloaded = false;
    try { reloaded = sessionStorage.getItem('leoex:chunk-reload') === '1'; sessionStorage.setItem('leoex:chunk-reload', '1'); } catch { /* private mode */ }
    if (!reloaded) { window.location.reload(); return new Promise<M>(() => undefined); }
    throw err;
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lazyNamed<M extends Record<string, any>, K extends keyof M>(load: () => Promise<M>, name: K) {
  const get = fresh(load);
  return lazy(async () => ({ default: (await get())[name] as ComponentType<unknown> })) as unknown as M[K];
}
import PublicLayout from './components/PublicLayout';
const Home = lazy(fresh(() => import('./pages/site/Home')));
const Register = lazy(fresh(() => import('./pages/site/Register')));
const DarazCallback = lazy(fresh(() => import('./pages/site/DarazCallback')));
const About = lazyNamed(() => import('./pages/site/Content'), 'About');
const ForSellers = lazyNamed(() => import('./pages/site/Content'), 'ForSellers');
const HowItWorks = lazyNamed(() => import('./pages/site/Content'), 'HowItWorks');
const InternationalDelivery = lazyNamed(() => import('./pages/site/Content'), 'InternationalDelivery');
const LocalDelivery = lazyNamed(() => import('./pages/site/Content'), 'LocalDelivery');
const Pricing = lazyNamed(() => import('./pages/site/Content'), 'Pricing');
const Services = lazyNamed(() => import('./pages/site/Content'), 'Services');
const Contact = lazyNamed(() => import('./pages/site/Support'), 'Contact');
const DeleteAccount = lazyNamed(() => import('./pages/site/Support'), 'DeleteAccount');
const Faq = lazyNamed(() => import('./pages/site/Support'), 'Faq');
const Privacy = lazyNamed(() => import('./pages/site/Support'), 'Privacy');
const Terms = lazyNamed(() => import('./pages/site/Support'), 'Terms');

const SellerOnboarding = lazy(fresh(() => import('./pages/seller/Onboarding')));
const BulkImport = lazy(fresh(() => import('./pages/seller/BulkImport')));
const ZoneMap = lazyNamed(() => import('./pages/admin/ZoneMap'), 'ZoneMap');
const RateMatrix = lazyNamed(() => import('./pages/admin/RateMatrix'), 'RateMatrix');
const InternationalRates = lazyNamed(() => import('./pages/admin/InternationalRates'), 'InternationalRates');
const PricingSimulator = lazyNamed(() => import('./pages/admin/PricingSimulator'), 'PricingSimulator');
const PriceBuild = lazyNamed(() => import('./pages/admin/PriceBuild'), 'PriceBuild');
const PushBroadcast = lazyNamed(() => import('./pages/admin/PushBroadcast'), 'PushBroadcast');
const AppBanner = lazyNamed(() => import('./pages/admin/AppBanner'), 'AppBanner');
const SellerSms = lazyNamed(() => import('./pages/admin/SellerSms'), 'SellerSms');
const AdminNewOrder = lazy(fresh(() => import('./pages/admin/NewOrder')));
const Cod = lazyNamed(() => import('./pages/admin/CodOps'), 'Cod');

const AdminDashboard = lazy(fresh(() => import('./pages/admin/Dashboard')));
const AdminSellers = lazy(fresh(() => import('./pages/admin/Sellers')));
const AdminShipments = lazy(fresh(() => import('./pages/admin/Shipments')));
const AdminShipmentDetail = lazy(fresh(() => import('./pages/admin/ShipmentDetail')));
const ManualQueue = lazy(fresh(() => import('./pages/admin/ManualQueue')));
const Waybills = lazy(fresh(() => import('./pages/admin/Waybills')));
const PendingOrders = lazy(fresh(() => import('./pages/admin/PendingOrders')));
const OrderAlerts = lazy(fresh(() => import('./pages/admin/OrderAlerts')));
const Cancellations = lazy(fresh(() => import('./pages/admin/Cancellations')));
const AdminSettings = lazy(fresh(() => import('./pages/admin/Settings')));
const AdminAudit = lazy(fresh(() => import('./pages/admin/Audit')));
const DeliveryMap = lazyNamed(() => import('./pages/admin/DeliveryMap'), 'DeliveryMap');
const SellerAgreement = lazyNamed(() => import('./pages/admin/SellerAgreement'), 'SellerAgreement');
const Branches = lazyNamed(() => import('./pages/admin/Operations'), 'Branches');
const FailedDeliveries = lazyNamed(() => import('./pages/admin/Operations'), 'FailedDeliveries');
const LiveOperations = lazyNamed(() => import('./pages/admin/Operations'), 'LiveOperations');
const Pickups = lazyNamed(() => import('./pages/admin/Operations'), 'Pickups');
const SellerApplications = lazyNamed(() => import('./pages/admin/Operations'), 'SellerApplications');
const SellerStaff = lazyNamed(() => import('./pages/admin/Operations'), 'SellerStaff');
const TrackingEvents = lazyNamed(() => import('./pages/admin/Operations'), 'TrackingEvents');
const ApiLogs = lazyNamed(() => import('./pages/admin/Network'), 'ApiLogs');
const CarrierDetail = lazyNamed(() => import('./pages/admin/Network'), 'CarrierDetail');
const CarrierHealth = lazyNamed(() => import('./pages/admin/Network'), 'CarrierHealth');
const CarrierReadiness = lazyNamed(() => import('./pages/admin/Network'), 'CarrierReadiness');
const Carriers = lazyNamed(() => import('./pages/admin/Network'), 'Carriers');
const CarrierServices = lazyNamed(() => import('./pages/admin/Network'), 'CarrierServices');
const StatusMapping = lazyNamed(() => import('./pages/admin/Network'), 'StatusMapping');
const Webhooks = lazyNamed(() => import('./pages/admin/Network'), 'Webhooks');
const ProfitPage = lazyNamed(() => import('./pages/admin/Finance'), 'ProfitPage');
const Refunds = lazyNamed(() => import('./pages/admin/Finance'), 'Refunds');
const RevenuePage = lazyNamed(() => import('./pages/admin/Finance'), 'RevenuePage');
const Transactions = lazyNamed(() => import('./pages/admin/Finance'), 'Transactions');
const CarrierPayments = lazyNamed(() => import('./pages/admin/CarrierMoney'), 'CarrierPayments');
const CarrierProfit = lazyNamed(() => import('./pages/admin/CarrierMoney'), 'CarrierProfit');
const CarrierSettlements = lazyNamed(() => import('./pages/admin/CarrierMoney'), 'CarrierSettlements');
const CarrierStatement = lazyNamed(() => import('./pages/admin/CarrierMoney'), 'CarrierStatement');
const PayoutRun = lazyNamed(() => import('./pages/admin/SellerMoney'), 'PayoutRun');
const SellerMoney = lazyNamed(() => import('./pages/admin/SellerMoney'), 'SellerMoney');
const Receivables = lazyNamed(() => import('./pages/admin/Receivables'), 'Receivables');
const FinanceDesk = lazyNamed(() => import('./pages/admin/FinanceDesk'), 'FinanceDesk');
const SellerPayoutDetail = lazyNamed(() => import('./pages/admin/SellerMoney'), 'SellerPayoutDetail');
const SellerPayments = lazyNamed(() => import('./pages/admin/SellerPayments'), 'SellerPayments');
const SellerEarnings = lazyNamed(() => import('./pages/admin/SellerEarnings'), 'SellerEarnings');
const FinanceOverview = lazyNamed(() => import('./pages/admin/FinanceOverview'), 'FinanceOverview');
const SellerStatements = lazyNamed(() => import('./pages/admin/FinanceOverview'), 'SellerStatements');
const FinanceGuide = lazyNamed(() => import('./pages/admin/FinanceGuide'), 'FinanceGuide');
const AdminGuide = lazyNamed(() => import('./pages/admin/AdminGuide'), 'AdminGuide');
const BalanceCheck = lazyNamed(() => import('./pages/admin/BalanceCheck'), 'BalanceCheck');
const CarrierAnalytics = lazyNamed(() => import('./pages/admin/Analytics'), 'CarrierAnalytics');
const DeliveryPerformance = lazyNamed(() => import('./pages/admin/Analytics'), 'DeliveryPerformance');
const SellerAnalytics = lazyNamed(() => import('./pages/admin/Analytics'), 'SellerAnalytics');
const ShipmentAnalytics = lazyNamed(() => import('./pages/admin/Analytics'), 'ShipmentAnalytics');
const FinanceReport = lazyNamed(() => import('./pages/admin/FinanceReport'), 'FinanceReport');
const AdminUsers = lazyNamed(() => import('./pages/admin/System'), 'AdminUsers');
const NotificationCenter = lazyNamed(() => import('./pages/admin/System'), 'NotificationCenter');
const NotificationTemplates = lazyNamed(() => import('./pages/admin/System'), 'NotificationTemplates');
const Recipients = lazyNamed(() => import('./pages/admin/System'), 'Recipients');
const RecipientDetail = lazyNamed(() => import('./pages/admin/System'), 'RecipientDetail');
const RolesPermissions = lazyNamed(() => import('./pages/admin/System'), 'RolesPermissions');
const SecurityCenter = lazyNamed(() => import('./pages/admin/System'), 'SecurityCenter');
const UserAccess = lazyNamed(() => import('./pages/admin/System'), 'UserAccess');
const CustomerDetail = lazyNamed(() => import('./pages/admin/Customers'), 'CustomerDetail');
const Customers = lazyNamed(() => import('./pages/admin/Customers'), 'Customers');
const SellerCustomerDetail = lazyNamed(() => import('./pages/seller/Customers'), 'CustomerDetail');
const SellerCustomers = lazyNamed(() => import('./pages/seller/Customers'), 'Customers');
const SupportTickets = lazyNamed(() => import('./pages/admin/Tickets'), 'SupportTickets');
const TicketDetail = lazyNamed(() => import('./pages/admin/Tickets'), 'TicketDetail');
const CodFees = lazyNamed(() => import('./pages/admin/PricingAdmin'), 'CodFees');
const InsuranceFees = lazyNamed(() => import('./pages/admin/PricingAdmin'), 'InsuranceFees');
const PickupFees = lazyNamed(() => import('./pages/admin/PricingAdmin'), 'PickupFees');
const PlatformMargins = lazyNamed(() => import('./pages/admin/PricingAdmin'), 'PlatformMargins');
const PricingPlans = lazyNamed(() => import('./pages/admin/PricingAdmin'), 'PricingPlans');
const ReturnFees = lazyNamed(() => import('./pages/admin/PricingAdmin'), 'ReturnFees');
const SellerMargins = lazyNamed(() => import('./pages/admin/PricingAdmin'), 'SellerMargins');
const CourierRates = lazyNamed(() => import('./pages/admin/RatesAdmin'), 'CourierRates');
const RateCards = lazyNamed(() => import('./pages/admin/RatesAdmin'), 'RateCards');
const Cities = lazyNamed(() => import('./pages/admin/GeoAdmin'), 'Cities');
const Countries = lazyNamed(() => import('./pages/admin/GeoAdmin'), 'Countries');
const WeightSlabs = lazyNamed(() => import('./pages/admin/GeoAdmin'), 'WeightSlabs');
const Zones = lazyNamed(() => import('./pages/admin/GeoAdmin'), 'Zones');
const SellerDetail = lazyNamed(() => import('./pages/admin/SellerDetail'), 'SellerDetail');
const MfaSetup = lazyNamed(() => import('./pages/MfaSetup'), 'MfaSetup');
const MfaSignInAgain = lazyNamed(() => import('./pages/MfaSetup'), 'MfaSignInAgain');
const AdjustmentsPage = lazyNamed(() => import('./pages/admin/MoneyOps'), 'Adjustments');
const ReturnsPage = lazyNamed(() => import('./pages/admin/MoneyOps'), 'Returns');
const SettlementsPage = lazyNamed(() => import('./pages/admin/MoneyOps'), 'SellerSettlements');

/**
 * Sends an old portal URL to the same screen in the app.
 *
 * The app at /app is not a React route, so this is a location change rather
 * than a `<Navigate>`. Every screen the portal and the app both had is
 * redirected: leaving two working copies of "my shipments" on one domain is
 * the confusion this whole change exists to remove, and a seller's bookmark
 * should not be what decides which one they get.
 */
function ToApp({ hash }: { hash: string }) {
  const params = useParams();
  const target = hash.replace(/:(\w+)/g, (_, k: string) => encodeURIComponent(params[k] ?? ''));
  useEffect(() => { window.location.replace(`/app/#/${target}`); }, [target]);
  return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}><Spinner /></div>;
}

const SELLER_NAV: NavItem[] = [
  // The seller's own surface is the app bundle at /app — same screens as the
  // Android app. This portal is what is left over: the wide-table jobs that
  // are genuinely better on a keyboard. Leading with the way back matters,
  // because a seller only ever arrives here from a link inside the app.
  { to: '/app/#/home', label: '← Back to the app', external: true },
  { group: 'Desktop tools', to: '/seller/bulk', label: 'Bulk booking', permission: 'order.create' },
  { group: 'Desktop tools', to: '/seller/customers', label: 'Customers', permission: 'customer.read' },
  { group: 'Desktop tools', to: '/seller/onboarding', label: 'Account status' },
];

/** Phone-only bottom tabs. The sidebar (behind "More") still lists everything. */
const ADMIN_TABS: TabItem[] = [
  { to: '/admin', label: 'Home', icon: Icon.home, match: '/admin' },
  { to: '/admin/shipments', label: 'Parcels', icon: Icon.package, permission: 'shipment.read' },
  { to: '/admin/manual', label: 'Work', icon: Icon.truck, permission: 'shipment.read' },
  { to: '/admin/finance', label: 'Money', icon: Icon.coins, permission: 'finance.view' },
];

const ADMIN_NAV: NavItem[] = [
  // Grouped by the job, daily work first and technical pages last, in the
  // words courier offices use (merchant, parcel, courier). Titles and page
  // descriptions for each address live in components/help.tsx.
  //
  // `permission` is the *job* the page is for, not the loosest permission its
  // API happens to accept: the server lets `report.view` read cities, zones and
  // system settings, but an operator role holding report.view for the
  // dashboard must not see a Settings menu because of it. Shell also refuses
  // the route itself when the permission is missing, so a typed URL gets
  // "no access" rather than a page of 403s.

  { group: 'Home', to: '/admin', label: 'Dashboard' },
  { group: 'Home', to: '/admin/guide', label: 'Admin guide' },
  { group: 'Home', to: '/admin/live', label: 'Live map', permission: 'shipment.read' },
  { group: 'Home', to: '/staff/#/home', label: 'Staff console (app view)', external: true },

  { group: 'Parcels', to: '/admin/alerts', label: 'Order alerts', permission: 'shipment.read' },
  { group: 'Parcels', to: '/admin/shipments', label: 'All parcels', permission: 'shipment.read' },
  { group: 'Parcels', to: '/admin/pending-orders', label: 'Needs a price', permission: 'order.read' },
  { group: 'Parcels', to: '/admin/manual', label: 'Book by hand', permission: 'shipment.read' },
  { group: 'Parcels', to: '/admin/waybills', label: 'Courier waybills', permission: 'shipment.read' },
  { group: 'Parcels', to: '/admin/pickups', label: 'Pickups', permission: 'pickup.manage' },
  { group: 'Parcels', to: '/admin/failed', label: 'Failed deliveries', permission: 'shipment.read' },
  { group: 'Parcels', to: '/admin/returns', label: 'Returns', permission: 'return.read' },
  { group: 'Parcels', to: '/admin/cancellations', label: 'Cancellation requests', permission: 'order.read' },

  { group: 'Merchants', to: '/admin/sellers', label: 'All merchants', permission: 'seller.read' },
  { group: 'Merchants', to: '/admin/seller-applications', label: 'New applications', permission: 'seller.read' },
  { group: 'Merchants', to: '/admin/branches', label: 'Branches', permission: 'branch.manage' },
  { group: 'Merchants', to: '/admin/seller-staff', label: 'Merchant staff', permission: 'staff.manage' },
  { group: 'Merchants', to: '/admin/seller-agreement', label: 'Agreement', permission: 'seller.read' },
  { group: 'Merchants', to: '/admin/delivery-map', label: 'Merchant map', permission: 'seller.read' },

  { group: 'Finance', to: '/admin/finance-desk', label: 'Finance desk', permission: 'finance.view' },
  { group: 'Finance', to: '/admin/finance', label: 'Overview', permission: 'finance.view' },
  { group: 'Finance', to: '/admin/finance-guide', label: 'Finance guide', permission: 'finance.view' },
  { group: 'Finance', to: '/admin/profit', label: 'Profit over time', permission: 'finance.view' },
  { group: 'Finance', to: '/admin/cod', label: 'COD', permission: 'cod.read' },

  { group: 'Merchant payments', to: '/admin/seller-statements', label: 'Merchant statements', permission: 'finance.view' },
  { group: 'Merchant payments', to: '/admin/seller-money', label: 'Merchant balances', permission: 'finance.view' },
  { group: 'Merchant payments', to: '/admin/overdue', label: 'Overdue payments', permission: 'finance.view' },
  { group: 'Merchant payments', to: '/admin/seller-earnings', label: 'Merchant earnings', permission: 'finance.view' },
  { group: 'Merchant payments', to: '/admin/seller-payments', label: 'Top-ups (slips)', permission: 'finance.view' },
  { group: 'Merchant payments', to: '/admin/payout-run', label: 'Pay merchants', permission: 'settlement.read' },
  { group: 'Merchant payments', to: '/admin/settlements', label: 'Payout history', permission: 'settlement.read' },

  { group: 'Courier payments', to: '/admin/carrier-profit', label: 'Profit by courier', permission: 'carrier_settlement.read' },
  { group: 'Courier payments', to: '/admin/carrier-settlements', label: 'Courier payable', permission: 'carrier_settlement.read' },
  { group: 'Courier payments', to: '/admin/carrier-payments', label: 'Payments to couriers', permission: 'carrier_settlement.read' },

  { group: 'Books', to: '/admin/transactions', label: 'Ledger', permission: 'finance.view' },
  { group: 'Books', to: '/admin/adjustments', label: 'Credit / debit notes', permission: 'finance.view' },
  { group: 'Books', to: '/admin/refunds', label: 'Reversals', permission: 'finance.view' },
  { group: 'Books', to: '/admin/balance', label: 'Reconciliation', permission: 'finance.view' },

  { group: 'Couriers', to: '/admin/carriers', label: 'All couriers', permission: 'courier.read' },
  { group: 'Couriers', to: '/admin/carrier-services', label: 'Services', permission: 'courier.read' },
  { group: 'Couriers', to: '/admin/carrier-readiness', label: 'Setup check', permission: 'courier.read' },
  { group: 'Couriers', to: '/admin/carrier-health', label: 'Courier health', permission: 'courier.read' },

  { group: 'Pricing', to: '/admin/pricing', label: 'Pricing plans', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/rate-matrix', label: 'Rate matrix', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/rate-cards', label: 'Rate cards', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/rates', label: 'Courier rates', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/international-rates', label: 'International rates', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/pricing/explain', label: 'How a price is built', permission: 'pricing.simulate' },
  { group: 'Pricing', to: '/admin/platform-margins', label: 'LEOEX margins', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/seller-margins', label: 'Merchant commission', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/cod-fees', label: 'COD handling fees', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/return-fees', label: 'Return charges', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/pickup-fees', label: 'Pickup fees', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/insurance-fees', label: 'Insurance fees', permission: 'pricing.view' },
  { group: 'Pricing', to: '/admin/weight-slabs', label: 'Weight bands', permission: 'pricing.view' },

  { group: 'People', to: '/admin/customers', label: 'Customers (senders)', permission: 'customer.read' },
  { group: 'People', to: '/admin/recipients', label: 'Recipients', permission: 'recipient.read' },
  { group: 'People', to: '/admin/tickets', label: 'Support tickets', permission: 'ticket.manage' },

  { group: 'Reports', to: '/admin/analytics/shipments', label: 'Parcels', permission: 'report.view' },
  { group: 'Reports', to: '/admin/analytics/finance', label: 'Finance', permission: 'finance.view' },
  { group: 'Reports', to: '/admin/performance', label: 'Delivery performance', permission: 'report.view' },
  { group: 'Reports', to: '/admin/analytics/sellers', label: 'Merchants', permission: 'report.view' },
  { group: 'Reports', to: '/admin/analytics/carriers', label: 'Couriers', permission: 'report.view' },

  { group: 'Settings', to: '/admin/users', label: 'Admin users', permission: 'admin.manage' },
  { group: 'Settings', to: '/admin/roles', label: 'Roles & permissions', permission: 'admin.manage' },
  { group: 'Settings', to: '/admin/app-banner', label: 'App banner', permission: 'admin.manage' },
  { group: 'Settings', to: '/admin/push', label: 'Send a notification', permission: 'admin.manage' },
  { group: 'Settings', to: '/admin/seller-sms', label: 'SMS to merchants', permission: 'admin.manage' },
  { group: 'Settings', to: '/admin/notifications', label: 'Message log', permission: 'notification_template.manage' },
  { group: 'Settings', to: '/admin/templates', label: 'Message templates', permission: 'notification_template.manage' },
  { group: 'Settings', to: '/admin/cities', label: 'Cities & towns', permission: 'geo.manage' },
  { group: 'Settings', to: '/admin/zones', label: 'Zones', permission: 'geo.manage' },
  { group: 'Settings', to: '/admin/zone-map', label: 'Zone map', permission: 'geo.manage' },
  { group: 'Settings', to: '/admin/countries', label: 'Countries', permission: 'geo.manage' },
  { group: 'Settings', to: '/admin/settings', label: 'System settings', permission: 'system_setting.manage' },
  { group: 'Settings', to: '/admin/security', label: 'Security', permission: 'audit_log.read' },
  { group: 'Settings', to: '/admin/audit', label: 'Activity log', permission: 'audit_log.read' },

  { group: 'Technical', to: '/admin/tracking-events', label: 'Tracking history', permission: 'shipment.read' },
  { group: 'Technical', to: '/admin/status-mapping', label: 'Status mapping', permission: 'status_mapping.manage' },
  { group: 'Technical', to: '/admin/webhooks', label: 'Courier webhooks', permission: 'courier.read' },
  { group: 'Technical', to: '/admin/api-logs', label: 'Courier API log', permission: 'courier.api_log.read' },
];

/**
 * Route guard.
 *
 * Purely a routing convenience — every endpoint re-authorises server side, so
 * a user who forces their way to /admin sees a shell full of 403s rather than
 * anyone else's data.
 */
function Require({ type, children }: { type: 'ADMIN' | 'SELLER_USER'; children: ReactNode }) {
  const { me, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}><Spinner /></div>;
  }
  if (!me) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  if (me.type !== type) return <Navigate to={me.type === 'ADMIN' ? '/admin' : '/seller'} replace />;
  // Staff second step. The API refuses every admin call without it; this
  // only routes to the right screen.
  if (me.type === 'ADMIN' && me.mfa && me.mfa.required && !me.mfa.enabled) return <MfaSetup />;
  if (me.type === 'ADMIN' && me.mfa && me.mfa.enabled && !me.mfa.verified) return <MfaSignInAgain />;
  return <>{children}</>;
}

/**
 * Seller status gate. A seller that is not approved lands on the onboarding
 * screen for anything that would need an approved account. Routing only —
 * the API refuses the same actions regardless of what the UI shows.
 */
const OPEN_WHEN_NOT_APPROVED = ['/seller/onboarding', '/seller/profile', '/seller/support', '/seller/notifications', '/seller/rates', '/seller/branches', '/seller/staff'];

function SellerGate() {
  const { me } = useAuth();
  const location = useLocation();
  const status = me?.seller_status ?? 'APPROVED';
  const open = OPEN_WHEN_NOT_APPROVED.some((p) => location.pathname === p || location.pathname.startsWith(`${p}/`));
  if (status !== 'APPROVED' && !open) return <Navigate to="/seller/onboarding" replace />;
  return <Outlet />;
}

function App() {
  return (
    <Routes>
      {/* Public marketing site. Tracking keeps its own full-bleed layout so
          the parcel result is the whole screen, not a section of a page. */}
      <Route element={<PublicLayout />}>
        <Route path="/" element={<Home />} />
        <Route path="/how-it-works" element={<HowItWorks />} />
        <Route path="/services" element={<Services />} />
        <Route path="/local-delivery" element={<LocalDelivery />} />
        <Route path="/international-delivery" element={<InternationalDelivery />} />
        <Route path="/for-sellers" element={<ForSellers />} />
        <Route path="/pricing" element={<Pricing />} />
        <Route path="/about" element={<About />} />
        <Route path="/contact" element={<Contact />} />
        <Route path="/faq" element={<Faq />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/privacy-policy" element={<Privacy />} />
        <Route path="/privacy" element={<Navigate to="/privacy-policy" replace />} />
        <Route path="/delete-account" element={<DeleteAccount />} />
        {/* Registered as the app callback on the Daraz console; the path is
            fixed there, so it cannot move. */}
        <Route path="/callback" element={<DarazCallback />} />
        <Route path="/become-a-seller" element={<Register />} />
        <Route path="/register" element={<Navigate to="/become-a-seller" replace />} />
      </Route>

      <Route path="/track" element={<Track />} />
      <Route path="/track/:trackingNumber" element={<Track />} />
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />

      <Route path="/seller" element={<Require type="SELLER_USER"><Shell items={SELLER_NAV} title="Seller desktop" /></Require>}>
        <Route element={<SellerGate />}>
        {/* Kept here: the wide-table and file-upload jobs the app does not do. */}
        <Route path="bulk" element={<BulkImport />} />
        <Route path="customers" element={<SellerCustomers />} />
        <Route path="customers/:id" element={<SellerCustomerDetail />} />
        <Route path="onboarding" element={<SellerOnboarding />} />

        {/* Everything else is the app's job now. */}
        <Route index element={<ToApp hash="home" />} />
        <Route path="rates" element={<ToApp hash="rates" />} />
        <Route path="new" element={<ToApp hash="new" />} />
        <Route path="shipments" element={<ToApp hash="orders" />} />
        <Route path="shipments/:trackingNumber" element={<ToApp hash="shipments/:trackingNumber" />} />
        <Route path="pickups" element={<ToApp hash="pickups" />} />
        <Route path="returns" element={<ToApp hash="returns" />} />
        <Route path="cod" element={<ToApp hash="cod" />} />
        <Route path="settlements" element={<ToApp hash="settlements" />} />
        <Route path="settlements/:id" element={<ToApp hash="settlements/:id" />} />
        <Route path="branches" element={<ToApp hash="branches" />} />
        <Route path="staff" element={<ToApp hash="staff" />} />
        <Route path="profile" element={<ToApp hash="account" />} />
        <Route path="support" element={<ToApp hash="support" />} />
        <Route path="support/:id" element={<ToApp hash="support" />} />
        <Route path="notifications" element={<ToApp hash="notifications" />} />
        </Route>
      </Route>

      <Route path="/admin" element={
        <Require type="ADMIN">
          <Shell surface="admin" items={ADMIN_NAV} tabs={ADMIN_TABS} title="Admin" searchEndpoint="/v1/admin/search" notificationsHref="/admin/notifications" />
        </Require>
      }>
        <Route index element={<AdminDashboard />} />
        <Route path="live" element={<LiveOperations />} />

        <Route path="shipments" element={<AdminShipments />} />
        <Route path="shipments/new" element={<AdminNewOrder />} />
        <Route path="shipments/:trackingNumber" element={<AdminShipmentDetail />} />
        <Route path="pending-orders" element={<PendingOrders />} />
        <Route path="alerts" element={<OrderAlerts />} />
        <Route path="manual" element={<ManualQueue />} />
        <Route path="waybills" element={<Waybills />} />
        <Route path="cancellations" element={<Cancellations />} />
        <Route path="pickups" element={<Pickups />} />
        <Route path="tracking-events" element={<TrackingEvents />} />
        <Route path="failed" element={<FailedDeliveries />} />
        <Route path="returns" element={<ReturnsPage />} />

        <Route path="sellers" element={<AdminSellers />} />
        <Route path="sellers/:id" element={<SellerDetail />} />
        <Route path="zone-map" element={<ZoneMap />} />
        <Route path="rate-matrix" element={<RateMatrix />} />
        <Route path="international-rates" element={<InternationalRates />} />
        <Route path="pricing-simulator" element={<PricingSimulator />} />
        <Route path="pricing/explain" element={<PriceBuild />} />
        <Route path="push" element={<PushBroadcast />} />
        <Route path="app-banner" element={<AppBanner />} />
        <Route path="seller-sms" element={<SellerSms />} />
        <Route path="seller-applications" element={<SellerApplications />} />
        <Route path="branches" element={<Branches />} />
        <Route path="delivery-map" element={<DeliveryMap />} />
        <Route path="seller-agreement" element={<SellerAgreement />} />
        <Route path="seller-staff" element={<SellerStaff />} />

        <Route path="carriers" element={<Carriers />} />
        <Route path="carriers/:id" element={<CarrierDetail />} />
        <Route path="carrier-services" element={<CarrierServices />} />
        <Route path="carrier-health" element={<CarrierHealth />} />
        <Route path="carrier-readiness" element={<CarrierReadiness />} />
        <Route path="webhooks" element={<Webhooks />} />
        <Route path="status-mapping" element={<StatusMapping />} />
        <Route path="api-logs" element={<ApiLogs />} />

        <Route path="finance" element={<FinanceOverview />} />
        <Route path="finance-guide" element={<FinanceGuide />} />
        <Route path="guide" element={<AdminGuide />} />
        <Route path="seller-statements" element={<SellerStatements />} />
        <Route path="revenue" element={<RevenuePage />} />
        <Route path="profit" element={<ProfitPage />} />
        <Route path="cod" element={<Cod />} />
        <Route path="seller-money" element={<SellerMoney />} />
        <Route path="overdue" element={<Receivables />} />
        <Route path="finance-desk" element={<FinanceDesk />} />
        <Route path="seller-payments" element={<SellerPayments />} />
        <Route path="seller-earnings" element={<SellerEarnings />} />
        <Route path="payout-run" element={<PayoutRun />} />
        <Route path="payout-run/:sellerId" element={<SellerPayoutDetail />} />
        <Route path="settlements" element={<SettlementsPage />} />
        <Route path="carrier-settlements" element={<CarrierSettlements />} />
        <Route path="carrier-profit" element={<CarrierProfit />} />
        <Route path="carrier-payments" element={<CarrierPayments />} />
        <Route path="carrier-money/:id" element={<CarrierStatement />} />
        <Route path="transactions" element={<Transactions />} />
        <Route path="refunds" element={<Refunds />} />
        <Route path="adjustments" element={<AdjustmentsPage />} />
        <Route path="balance" element={<BalanceCheck />} />

        <Route path="pricing" element={<PricingPlans />} />
        <Route path="rates" element={<CourierRates />} />
        <Route path="rate-cards" element={<RateCards />} />
        <Route path="pickup-fees" element={<PickupFees />} />
        <Route path="insurance-fees" element={<InsuranceFees />} />
        <Route path="platform-margins" element={<PlatformMargins />} />
        <Route path="seller-margins" element={<SellerMargins />} />
        <Route path="cod-fees" element={<CodFees />} />
        <Route path="return-fees" element={<ReturnFees />} />
        <Route path="weight-slabs" element={<WeightSlabs />} />

        <Route path="customers" element={<Customers />} />
        <Route path="customers/:id" element={<CustomerDetail />} />
        <Route path="recipients" element={<Recipients />} />
        <Route path="recipients/:id" element={<RecipientDetail />} />
        <Route path="tickets" element={<SupportTickets />} />
        <Route path="tickets/:id" element={<TicketDetail />} />

        <Route path="analytics/shipments" element={<ShipmentAnalytics />} />
        <Route path="analytics/finance" element={<FinanceReport />} />
        <Route path="performance" element={<DeliveryPerformance />} />
        <Route path="analytics/sellers" element={<SellerAnalytics />} />
        <Route path="analytics/carriers" element={<CarrierAnalytics />} />

        <Route path="users" element={<AdminUsers />} />
        <Route path="users/:id/access" element={<UserAccess />} />
        <Route path="roles" element={<RolesPermissions />} />
        <Route path="notifications" element={<NotificationCenter />} />
        <Route path="templates" element={<NotificationTemplates />} />
        <Route path="countries" element={<Countries />} />
        <Route path="cities" element={<Cities />} />
        <Route path="zones" element={<Zones />} />
        <Route path="settings" element={<AdminSettings />} />
        <Route path="security" element={<SecurityCenter />} />
        <Route path="audit" element={<AdminAudit />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <MaintenanceProvider>
          <ToastProvider>
            <MaintenanceGate>
              <Suspense fallback={<div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}><Spinner /></div>}>
                <App />
              </Suspense>
            </MaintenanceGate>
          </ToastProvider>
        </MaintenanceProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
