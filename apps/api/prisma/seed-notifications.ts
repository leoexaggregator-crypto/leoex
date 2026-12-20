/**
 * SMS gateway settings and message templates.
 *
 *   npx tsx apps/api/prisma/seed-notifications.ts [--token <fitsms-token>] [--sender LeoEx] [--endpoint <url>]
 *                                                 [--onesignal-app <app-id>] [--onesignal-key <rest-api-key>]
 *
 * Idempotent: settings are created if missing (the token is only written
 * when passed), templates are created only where no template exists for the
 * event + channel so edits made on /admin/templates survive re-runs.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const COMMON = ['company', 'tracking_number', 'track_url', 'recipient_name', 'customer_name', 'seller_name', 'courier', 'cod_amount', 'status'];
const TEMPLATES: { event: string; body: string; variables: string[] }[] = [
  { event: 'order.created', variables: COMMON, body: '{{company}}: Your order from {{seller_name}} has been booked. Tracking {{tracking_number}} — {{track_url}}' },
  { event: 'shipment.picked_up', variables: COMMON, body: '{{company}}: {{tracking_number}} has been picked up and is on its way. Track: {{track_url}}' },
  { event: 'shipment.out_for_delivery', variables: COMMON, body: '{{company}}: {{tracking_number}} is out for delivery today. Amount to pay: {{cod_amount}}. Track: {{track_url}}' },
  { event: 'shipment.delivery_attempted', variables: COMMON, body: '{{company}}: We could not deliver {{tracking_number}} today. We will try again — please keep your phone reachable. {{track_url}}' },
  { event: 'shipment.delivered', variables: COMMON, body: '{{company}}: {{tracking_number}} has been delivered. Thank you for shopping with {{seller_name}}.' },
  { event: 'shipment.failed', variables: COMMON, body: '{{company}}: Delivery of {{tracking_number}} to {{recipient_name}} failed and the parcel is being returned. Details: {{track_url}}' },
  { event: 'seller.approved', variables: ['company', 'seller_name', 'owner_name', 'reason', 'login_url'], body: '{{company}}: {{seller_name}} is approved! Sign in at {{login_url}} to book deliveries and request pickups.' },
  { event: 'seller.rejected', variables: ['company', 'seller_name', 'owner_name', 'reason', 'login_url'], body: '{{company}}: We could not approve {{seller_name}}: {{reason}}. Update your details at {{login_url}} and contact support to be reviewed again.' },
  { event: 'seller.suspended', variables: ['company', 'seller_name', 'owner_name', 'reason', 'login_url'], body: '{{company}}: {{seller_name}} has been suspended: {{reason}}. Existing deliveries continue. Contact support to resolve this.' },
];

const PUSH_TEMPLATES: { event: string; subject: string; body: string; variables: string[] }[] = [
  { event: 'order.created', subject: 'New booking', body: '{{tracking_number}} to {{recipient_name}} is booked with {{courier}}.', variables: COMMON },
  { event: 'shipment.picked_up', subject: 'Picked up', body: '{{tracking_number}} ({{recipient_name}}) was collected by {{courier}}.', variables: COMMON },
  { event: 'shipment.out_for_delivery', subject: 'Out for delivery', body: '{{tracking_number}} is out for delivery to {{recipient_name}}. COD {{cod_amount}}.', variables: COMMON },
  { event: 'shipment.delivery_attempted', subject: 'Delivery attempted', body: 'Could not deliver {{tracking_number}} to {{recipient_name}}. The courier will retry.', variables: COMMON },
  { event: 'shipment.delivered', subject: 'Delivered', body: '{{tracking_number}} delivered to {{recipient_name}}. COD {{cod_amount}} collected.', variables: COMMON },
  { event: 'shipment.failed', subject: 'Delivery failed', body: '{{tracking_number}} to {{recipient_name}} failed and is returning. Decide what to do in Returns.', variables: COMMON },
  { event: 'return.initiated', subject: 'Return started', body: '{{tracking_number}} is coming back from {{recipient_name}}.', variables: COMMON },
  { event: 'seller.approved', subject: 'You are approved', body: '{{seller_name}} can now book deliveries. Welcome aboard!', variables: ['company', 'seller_name', 'owner_name', 'reason', 'login_url'] },
  { event: 'seller.rejected', subject: 'Application not approved', body: '{{reason}}', variables: ['company', 'seller_name', 'owner_name', 'reason', 'login_url'] },
  { event: 'seller.suspended', subject: 'Account suspended', body: '{{reason}}', variables: ['company', 'seller_name', 'owner_name', 'reason', 'login_url'] },
];

const RULES: { event: string; audience: string; throttle?: number; channel?: 'SMS' | 'PUSH' }[] = [
  { event: 'order.created', audience: 'SELLER', channel: 'PUSH' },
  { event: 'shipment.failed', audience: 'SELLER', channel: 'PUSH' },
  { event: 'seller.approved', audience: 'SELLER', channel: 'PUSH' },
  { event: 'seller.rejected', audience: 'SELLER', channel: 'PUSH' },
  { event: 'seller.suspended', audience: 'SELLER', channel: 'PUSH' },
  { event: 'seller.rejected', audience: 'SELLER' },
  { event: 'seller.suspended', audience: 'SELLER' },
  { event: 'shipment.failed', audience: 'SELLER' },
];

async function main() {
  const token = arg('token');
  const osApp = arg('onesignal-app');
  const osKey = arg('onesignal-key');
  const settings: { key: string; value: unknown; valueType: string; isSecret?: boolean; description: string }[] = [
    { key: 'push.enabled', value: 'true', valueType: 'boolean', description: 'Send push notifications to the seller app and browser' },
    { key: 'push.provider', value: 'onesignal', valueType: 'string', description: 'Push provider' },
    { key: 'push.appId', value: osApp ?? '', valueType: 'string', description: 'OneSignal App ID (public; used by the apps to subscribe)' },
    { key: 'push.apiKey', value: osKey ?? '', valueType: 'string', isSecret: true, description: 'OneSignal REST API key (Settings → Keys & IDs). Never shown once saved.' },
    { key: 'sms.enabled', value: 'true', valueType: 'boolean', description: 'Send SMS to customers and sellers through the gateway' },
    { key: 'sms.senderId', value: arg('sender') ?? 'LeoEx', valueType: 'string', description: 'Approved sender ID shown on the phone (fitsms.lk)' },
    { key: 'sms.endpoint', value: arg('endpoint') ?? 'https://app.fitsms.lk/api/v4/sms/send', valueType: 'string', description: 'Send endpoint — fitsms.lk /api/v4/sms/send (POST, Bearer) or text.lk /api/http/sms/send (GET, api_token) / /api/v3/sms/send (POST, Bearer)' },
    { key: 'sms.apiToken', value: token ?? '', valueType: 'string', isSecret: true, description: 'SMS gateway API token (fitsms.lk). Never shown once saved.' },
  ];
  for (const s of settings) {
    const existing = await prisma.systemSetting.findUnique({ where: { companyId_key: { companyId: 1, key: s.key } } });
    if (!existing) {
      await prisma.systemSetting.create({ data: { companyId: 1, key: s.key, value: s.value as never, valueType: s.valueType, isSecret: s.isSecret ?? false, description: s.description } });
    } else if (s.key === 'sms.apiToken' && token) {
      await prisma.systemSetting.update({ where: { id: existing.id }, data: { value: token as never, description: s.description } });
    } else if ((s.key === 'push.appId' && osApp) || (s.key === 'push.apiKey' && osKey)) {
      await prisma.systemSetting.update({ where: { id: existing.id }, data: { value: s.value as never } });
    } else if ((s.key === 'sms.senderId' && arg('sender')) || (s.key === 'sms.endpoint' && arg('endpoint'))) {
      await prisma.systemSetting.update({ where: { id: existing.id }, data: { value: s.value as never, description: s.description } });
    } else if (existing.description !== s.description) {
      // The wording on /admin/settings tells operations which gateway a value
      // belongs to, so it follows the provider even when the value does not.
      await prisma.systemSetting.update({ where: { id: existing.id }, data: { description: s.description } });
    }
  }

  let created = 0;
  for (const t of TEMPLATES) {
    const exists = await prisma.notificationTemplate.findFirst({ where: { companyId: 1, event: t.event, channel: 'SMS' } });
    if (exists) continue;
    await prisma.notificationTemplate.create({ data: { companyId: 1, event: t.event, channel: 'SMS', locale: 'en', body: t.body, variables: t.variables, version: 1, isActive: true } });
    created++;
  }
  for (const t of PUSH_TEMPLATES) {
    const exists = await prisma.notificationTemplate.findFirst({ where: { companyId: 1, event: t.event, channel: 'PUSH' } });
    if (exists) continue;
    await prisma.notificationTemplate.create({ data: { companyId: 1, event: t.event, channel: 'PUSH', locale: 'en', subject: t.subject, body: t.body, variables: t.variables, version: 1, isActive: true } });
    created++;
  }
  for (const r of RULES) {
    const channel = r.channel ?? 'SMS';
    await prisma.notificationRule.upsert({
      where: { companyId_event_audience_channel: { companyId: 1, event: r.event, audience: r.audience, channel } },
      update: {},
      create: { companyId: 1, event: r.event, audience: r.audience, channel, isEnabled: true, throttleSeconds: r.throttle ?? 0, respectQuietHours: false },
    });
  }
  console.log(`SMS settings ready (token ${token ? 'stored' : 'unchanged'}); push app ${osApp ? 'stored' : 'unchanged'}, key ${osKey ? 'stored' : 'unchanged'}; ${created} templates added.`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
