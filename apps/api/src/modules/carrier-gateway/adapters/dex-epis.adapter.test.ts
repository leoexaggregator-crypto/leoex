import { describe, expect, it } from 'vitest';
import { CarrierError, type CreateShipmentRequest } from '../adapter.contract.js';
import { DexEpisAdapter, EPIS_PATHS, FALLBACK_PARCEL_CM } from './dex-epis.adapter.js';
import { lazopSign, type LazopCallLog } from './lazop.adapter.js';

const ctx = { courierId: 2, environment: 'SANDBOX' as const, traceId: 't-1' };
const creds = { appKey: 'k', appSecret: 'secret', integrationCode: 'SELLER-9911', accessToken: 'tok' };

const shipment: CreateShipmentRequest = {
  trackingNumber: 'LEO-2026-000042', serviceCode: 'DEX-STD',
  weightGrams: 1500, lengthCm: 30, widthCm: 20, heightCm: 12, pieces: 1,
  codAmountMinor: 450_000n, declaredValueMinor: 400_000n, currency: 'LKR',
  sender: { name: 'Ceylon Threads', phone: '+94771234567', line1: '12 Galle Rd', line2: 'Unit 4', city: 'Colombo', district: 'Colombo 03', postalCode: '00300', countryIso2: 'LK' },
  recipient: { name: 'Nimal Perera', phone: '0719876543', line1: '5 Temple Rd', city: 'Kandy', district: 'Kandy', countryIso2: 'LK', latitude: 7.2906, longitude: 80.6337 },
  description: 'Sarees',
};

interface Call { url: string; body?: string; method: string }

/**
 * The API path, with the Daraz REST prefix taken off — every base URL ends in
 * `/rest`, and the EPIS path is what the signature is computed over.
 */
const apiPath = (url: string) => new URL(url).pathname.replace(/^.*\/rest/, '');

/** A DEX double: answers each EPIS path from a script, and records what was sent. */
function dex(script: Partial<Record<string, unknown>>) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: { method: string; body?: string; headers: Record<string, string>; signal: AbortSignal }) => {
    calls.push({ url, body: init.body, method: init.method });
    const body = script[apiPath(url)] ?? { success: true, data: {} };
    return { status: 200, text: async () => JSON.stringify(body) };
  };
  return { fetch, calls };
}

const params = (c: Call) => Object.fromEntries(new URLSearchParams(c.method === 'GET' ? new URL(c.url).search : (c.body ?? '')));
const build = (script: Partial<Record<string, unknown>>, endpoints: Parameters<typeof makeAdapter>[1] = []) => makeAdapter(script, endpoints);

/**
 * Who we are to DEX, as agreed at onboarding. Applied by default because a
 * booking cannot be built without it — the tests that care about it missing
 * build an adapter without one.
 */
const IDENTITY = { externalSellerId: 'SELLER-9911', partnerName: 'LEOEX', platformName: 'LEOEX', solutionCodes: [] as string[] };

function makeAdapter(script: Partial<Record<string, unknown>>, endpoints: { operation: string; baseUrl: string; path: string; method: string; timeoutMs: number }[] = []) {
  const logs: LazopCallLog[] = [];
  const { fetch, calls } = dex(script);
  const adapter = new DexEpisAdapter('daraz-express', endpoints, creds, {
    fetch, log: (l) => { logs.push(l); }, now: () => new Date(1_700_000_000_000),
  }).withIdentity(IDENTITY);
  return { adapter, calls, logs };
}

const CONSIGNED = {
  success: true, code: '0', retryable: false, traceId: 'tr-1',
  data: { packageCode: 'FU2420083700000019', trackingNumber: 'PFL-LK0008209597', minEta: 1701104399000, maxEta: 1701204399000 },
};

describe('DEX EPIS — booking a parcel', () => {
  it('consigns rather than merely creating, because only consignment issues a waybill', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    const result = await adapter.createShipment(shipment, 'idem', ctx);
    expect(apiPath(calls[0]!.url)).toBe('/logistics/epis/packages/consign');
    expect(result).toMatchObject({ awb: 'PFL-LK0008209597', state: 'BOOKED' });
  });

  it('sends our tracking number as the external order id, which is what makes a retry safe', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await adapter.createShipment(shipment, 'idem', ctx);
    expect(params(calls[0]!).externalOrderId).toBe('LEO-2026-000042');
  });

  it('signs the call over the EPIS path with every business parameter', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await adapter.createShipment(shipment, 'idem', ctx);
    const sent = params(calls[0]!);
    const { sign, ...rest } = sent;
    expect(sign).toBe(lazopSign('secret', EPIS_PATHS.CREATE_SHIPMENT, rest as Record<string, string>));
    expect(sent.app_key).toBe('k');
    expect(sent.sign_method).toBe('sha256');
    expect(sent.access_token).toBe('tok');
  });

  it('builds the nested package EPIS actually requires', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await adapter.createShipment(shipment, 'idem', ctx);
    const sent = params(calls[0]!);

    // Objects and arrays travel as JSON strings — the Open Platform form encoding.
    const items = JSON.parse(sent.items!);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ name: 'Sarees', quantity: 1, unitPrice: '4000.00', paidPrice: '4500.00' });

    expect(JSON.parse(sent.dimWeight!)).toEqual({ length: '30', width: '20', height: '12', weight: '1500' });
    expect(JSON.parse(sent.shipper!)).toMatchObject({ externalSellerId: 'SELLER-9911', platformName: 'LEOEX' });
    expect(sent.deliveryOption).toBe('standard');
    expect(sent.dangerousGood).toBe('false');
    expect(sent.packageType).toBe('Sales_order');
  });

  it('bills a COD parcel as COD and a prepaid one as NON-COD, insured either way', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await adapter.createShipment(shipment, 'idem', ctx);
    expect(JSON.parse(params(calls[0]!).payment!)).toEqual({
      totalAmount: '4500.00', insuranceAmount: '4000.00', currency: 'LKR', paymentType: 'COD',
    });

    const prepaid = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await prepaid.adapter.createShipment({ ...shipment, codAmountMinor: 0n }, 'idem', ctx);
    const payment = JSON.parse(params(prepaid.calls[0]!).payment!);
    expect(payment).toMatchObject({ paymentType: 'NON-COD', totalAmount: '0' });
    // Nothing is collected at the door, but the goods are still worth what
    // they are worth if the parcel is lost.
    expect(payment.insuranceAmount).toBe('4000.00');
  });

  it('sends Sri Lankan numbers in the local form a rider can dial', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await adapter.createShipment(shipment, 'idem', ctx);
    expect(JSON.parse(params(calls[0]!).origin!).phone).toBe('0771234567');
    expect(JSON.parse(params(calls[0]!).destination!).phone).toBe('0719876543');
  });

  it('folds the address lines into one detail line and carries the geolocation when we have it', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await adapter.createShipment(shipment, 'idem', ctx);
    const origin = JSON.parse(params(calls[0]!).origin!);
    expect(origin.address).toMatchObject({ city: 'Colombo', details: '12 Galle Rd, Unit 4, Colombo 03' });
    expect(origin.geoLocation).toBeUndefined();
    expect(JSON.parse(params(calls[0]!).destination!).geoLocation).toEqual({ latitude: '7.2906', longitude: '80.6337' });
  });

  it('declares a default box when the counter did not measure one, because EPIS refuses a package without dimensions', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await adapter.createShipment({ ...shipment, lengthCm: null, widthCm: null, heightCm: null }, 'idem', ctx);
    expect(JSON.parse(params(calls[0]!).dimWeight!)).toEqual({
      length: String(FALLBACK_PARCEL_CM.length), width: String(FALLBACK_PARCEL_CM.width),
      height: String(FALLBACK_PARCEL_CM.height), weight: '1500',
    });
  });

  it('asks for the parcel back rather than scrapped when nobody takes it', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await adapter.createShipment(shipment, 'idem', ctx);
    expect(JSON.parse(params(calls[0]!).options!).undeliverableOption).toBe('RETURN');
  });

  it('maps an economy service onto the economy delivery option', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await adapter.createShipment({ ...shipment, serviceCode: 'DEX-ECO' }, 'idem', ctx);
    expect(params(calls[0]!).deliveryOption).toBe('economy');
  });
});

describe('DEX EPIS — a refusal dressed as a 200', () => {
  const refused = {
    success: false, code: '0', retryable: false, traceId: 'tr-2',
    errorCode: 'BAD_REQUEST', errorMessage: 'Bad request',
    errors: [{ field: '$.items.name', errorMessage: 'name must not be blank' }],
  };

  it('is treated as a failure, not as a booking', async () => {
    const { adapter } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: refused });
    await expect(adapter.createShipment(shipment, 'idem', ctx)).rejects.toBeInstanceOf(CarrierError);
  });

  it('quotes the field EPIS objected to, because "bad request" alone is not actionable', async () => {
    const { adapter } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: refused });
    await expect(adapter.createShipment(shipment, 'idem', ctx))
      .rejects.toThrow(/\$\.items\.name name must not be blank/);
  });

  it('is logged as a failure, so the API log cannot claim a parcel was booked', async () => {
    const { adapter, logs } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: refused });
    await adapter.createShipment(shipment, 'idem', ctx).catch(() => undefined);
    expect(logs[0]).toMatchObject({ success: false, errorCode: 'VALIDATION' });
  });

  it('honours DEX’s own retryable flag over our guess', async () => {
    const { adapter } = build({
      [EPIS_PATHS.CREATE_SHIPMENT]: { ...refused, retryable: true, errorCode: 'SYSTEM_BUSY', errors: [] },
    });
    await expect(adapter.createShipment(shipment, 'idem', ctx)).rejects.toMatchObject({ retryable: true });

    const hard = build({ [EPIS_PATHS.CREATE_SHIPMENT]: { ...refused, retryable: false, errorCode: 'INTERNAL_ERROR', errors: [] } });
    // Our own classifier would call this retryable; DEX says it is not.
    await expect(hard.adapter.createShipment(shipment, 'idem', ctx)).rejects.toMatchObject({ retryable: false });
  });

  it('rejects a consignment that comes back without a waybill', async () => {
    const { adapter } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: { success: true, data: { packageCode: 'FU1' } } });
    await expect(adapter.createShipment(shipment, 'idem', ctx)).rejects.toThrow(/no tracking number/);
  });
});

const HISTORY = {
  success: true,
  data: {
    packageCode: 'FU2420083700000019', trackingNumber: 'PFL-LK0008209597', status: 'DELIVERED',
    timeline: [
      { status: 'PICKED_UP', processTime: 1_700_000_100_000, location: 'Colombo Hub', shippingProvider: 'lex-dexlk' },
      { status: 'DELIVERY_FAILED', processTime: 1_700_000_200_000, location: 'Kandy Hub', reasonCode: 'CUSTOMER_NOT_AVAILABLE' },
      { status: 'DELIVERED', processTime: 1_700_000_300_000, location: 'Kandy', driverName: 'Sunil', epod: 'https://cdn/epod.jpg' },
    ],
  },
};

describe('DEX EPIS — tracking', () => {
  it('reads the timeline by tracking number', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.TRACK]: HISTORY });
    const events = await adapter.fetchTracking('PFL-LK0008209597', ctx);
    expect(calls[0]!.method).toBe('GET');
    expect(params(calls[0]!)).toMatchObject({ trackingNumber: 'PFL-LK0008209597', includeTimeline: 'true' });
    expect(events.map((e) => e.rawCode)).toEqual(['PICKED_UP', 'DELIVERY_FAILED', 'DELIVERED']);
  });

  it('reads EPIS timestamps as the unix milliseconds they are', async () => {
    const { adapter } = build({ [EPIS_PATHS.TRACK]: HISTORY });
    const events = await adapter.fetchTracking('PFL-LK0008209597', ctx);
    expect(events[0]!.occurredAt.toISOString()).toBe(new Date(1_700_000_100_000).toISOString());
  });

  it('carries the failure reason into the event text, since that is what a seller asks about', async () => {
    const { adapter } = build({ [EPIS_PATHS.TRACK]: HISTORY });
    const events = await adapter.fetchTracking('PFL-LK0008209597', ctx);
    expect(events[1]!.rawText).toBe('DELIVERY_FAILED — CUSTOMER_NOT_AVAILABLE');
    expect(events[1]!.locationText).toBe('Kandy Hub');
  });

  it('keeps the proof of delivery in the payload rather than dropping it', async () => {
    const { adapter } = build({ [EPIS_PATHS.TRACK]: HISTORY });
    const events = await adapter.fetchTracking('PFL-LK0008209597', ctx);
    expect(events[2]!.payload).toMatchObject({ driverName: 'Sunil', epod: 'https://cdn/epod.jpg' });
  });

  it('still records the latest status when there is no timeline yet', async () => {
    const { adapter } = build({ [EPIS_PATHS.TRACK]: { success: true, data: { trackingNumber: 'PFL-1', status: 'READY_TO_SHIP' } } });
    const events = await adapter.fetchTracking('PFL-1', ctx);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ awb: 'PFL-1', rawCode: 'READY_TO_SHIP' });
  });

  it('parses a pushed event that is not the history envelope', async () => {
    const { adapter } = build({});
    const events = adapter.parseWebhook({}, { trackingNumber: 'PFL-9', status: 'OUT_FOR_DELIVERY', processTime: 1_700_000_400_000, location: 'Galle' });
    expect(events).toEqual([expect.objectContaining({ awb: 'PFL-9', rawCode: 'OUT_FOR_DELIVERY', locationText: 'Galle' })]);
  });
});

describe('DEX EPIS — after the booking', () => {
  it('resolves the package code from the tracking number, then cancels with it', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.TRACK]: HISTORY, [EPIS_PATHS.CANCEL]: { success: true } });
    await adapter.cancelShipment('PFL-LK0008209597', ctx);
    expect(apiPath(calls[0]!.url)).toBe(EPIS_PATHS.TRACK);
    expect(apiPath(calls[1]!.url)).toBe(EPIS_PATHS.CANCEL);
    expect(params(calls[1]!).packageCode).toBe('FU2420083700000019');
  });

  it('resolves the package code once and reuses it', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.TRACK]: HISTORY, [EPIS_PATHS.CANCEL]: { success: true }, [EPIS_PATHS.RETURN]: { success: true } });
    await adapter.cancelShipment('PFL-LK0008209597', ctx);
    await adapter.createReturn('PFL-LK0008209597', 'Recipient refused', ctx);
    expect(calls.filter((c) => apiPath(c.url) === EPIS_PATHS.TRACK)).toHaveLength(1);
  });

  it('books straight to the package code it was given, with no lookup at all', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED, [EPIS_PATHS.CANCEL]: { success: true } });
    await adapter.createShipment(shipment, 'idem', ctx);
    await adapter.cancelShipment('PFL-LK0008209597', ctx);
    expect(calls.map((c) => apiPath(c.url))).toEqual([EPIS_PATHS.CREATE_SHIPMENT, EPIS_PATHS.CANCEL]);
  });

  it('says so plainly when DEX has never heard of the parcel', async () => {
    const { adapter } = build({ [EPIS_PATHS.TRACK]: { success: true, data: {} } });
    await expect(adapter.cancelShipment('PFL-NOPE', ctx)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('returns to sender as a RETURN verdict on the reattempt call', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.TRACK]: HISTORY, [EPIS_PATHS.RETURN]: { success: true } });
    await adapter.createReturn('PFL-LK0008209597', 'Recipient refused', ctx);
    expect(params(calls[1]!)).toMatchObject({ feedbackType: 'RETURN', sellerNote: 'Recipient refused', packageCode: 'FU2420083700000019' });
  });

  it('retries a delivery as a REATTEMPT verdict on the same call', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.TRACK]: HISTORY, [EPIS_PATHS.RETURN]: { success: true } });
    await adapter.reattempt('PFL-LK0008209597', 'Buyer asked for tomorrow', new Date(1_700_100_000_000), ctx);
    expect(params(calls[1]!)).toMatchObject({ feedbackType: 'REATTEMPT', reAttemptDateTime: '1700100000000' });
  });

  it('marks each parcel ready to ship, which is what schedules the collection', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.PICKUP]: { success: true } });
    const result = await adapter.requestPickup({
      shipmentRefs: ['PFL-1', 'PFL-2'], windowFrom: new Date(1_700_000_000_000), windowTo: new Date(1_700_010_000_000),
      location: shipment.sender,
    }, ctx);
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => params(c).trackingNumber)).toEqual(['PFL-1', 'PFL-2']);
    expect(result.state).toBe('CONFIRMED');
  });

  it('fetches the label through the five-minute URL EPIS hands back', async () => {
    const calls: Call[] = [];
    const fetch = async (url: string, init: { method: string; body?: string; headers: Record<string, string>; signal: AbortSignal }) => {
      calls.push({ url, body: init.body, method: init.method });
      if (url.startsWith('https://cdn.daraz.lk/')) return { status: 200, text: async () => '%PDF-1.4 label' };
      if (apiPath(url) === EPIS_PATHS.TRACK) return { status: 200, text: async () => JSON.stringify(HISTORY) };
      return { status: 200, text: async () => JSON.stringify({ success: true, data: { url: 'https://cdn.daraz.lk/awb/FU1.pdf' } }) };
    };
    const adapter = new DexEpisAdapter('daraz-express', [], creds, { fetch, log: () => {} });
    const pdf = await adapter.fetchLabel('PFL-LK0008209597', 'pdf', ctx);
    expect(pdf?.toString('utf8')).toBe('%PDF-1.4 label');
    expect(params(calls[1]!).type).toBe('pdf');
    expect(calls[2]!.url).toBe('https://cdn.daraz.lk/awb/FU1.pdf');
  });

  it('asks for ZPL when the caller wants a thermal label', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.TRACK]: HISTORY, [EPIS_PATHS.LABEL]: { success: true, data: {} } });
    await adapter.fetchLabel('PFL-LK0008209597', 'zpl', ctx);
    expect(params(calls[1]!).type).toBe('zpl');
  });

  it('reports no COD, because EPIS never says what a rider collected', async () => {
    const { adapter } = build({});
    expect(await adapter.reportCod()).toBeNull();
  });
});

describe('DEX EPIS — configuration', () => {
  it('knows its own paths, so an operator configures a base URL and nothing else', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    await adapter.createShipment(shipment, 'idem', ctx);
    expect(calls[0]!.url).toBe(`https://api.daraz.lk/rest${EPIS_PATHS.CREATE_SHIPMENT}`);
  });

  it('inherits a configured base URL across every operation', async () => {
    const { adapter, calls } = makeAdapter({ [EPIS_PATHS.TRACK]: HISTORY }, [
      { operation: 'CREATE_SHIPMENT', baseUrl: 'https://api.daraz.com.bd/rest', path: EPIS_PATHS.CREATE_SHIPMENT, method: 'POST', timeoutMs: 9000 },
    ]);
    await adapter.fetchTracking('PFL-1', ctx);
    expect(calls[0]!.url.startsWith('https://api.daraz.com.bd/rest')).toBe(true);
  });

  it('advertises what EPIS actually does', () => {
    const { adapter } = build({});
    expect(adapter.capabilities()).toMatchObject({
      createShipment: true, tracking: true, label: true, cancel: true, returns: true, pickup: true,
      // Priced from our rate card; COD comes off the remittance file.
      rate: false, cod: false, idempotentCreate: true,
    });
  });
});

describe('DEX EPIS — who we are to DEX', () => {
  const identity = { externalSellerId: 'LEOEX', partnerName: 'LEOEX', platformName: 'LEOEX-LK', solutionCodes: ['DEX_STD'] };

  it('ships under the one shipper account and names the collection point', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    adapter.withIdentity(identity);
    await adapter.createShipment({ ...shipment, warehouseCode: 'LEOEX-B12', warehouseName: 'Magnum Xpress — Gampaha Branch' }, 'idem', ctx);
    expect(JSON.parse(params(calls[0]!).shipper!)).toEqual({
      externalSellerId: 'LEOEX',
      platformName: 'LEOEX-LK',
      externalWarehouseCode: 'LEOEX-B12',
      warehouseName: 'Magnum Xpress — Gampaha Branch',
    });
  });

  it('omits the warehouse rather than inventing one DEX has never heard of', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    adapter.withIdentity(identity);
    await adapter.createShipment(shipment, 'idem', ctx);
    const shipper = JSON.parse(params(calls[0]!).shipper!);
    expect(shipper.externalWarehouseCode).toBeUndefined();
    expect(shipper.warehouseName).toBeUndefined();
  });

  it('names the missing setting instead of shipping an empty seller id', async () => {
    const { fetch } = dex({ [EPIS_PATHS.CREATE_SHIPMENT]: CONSIGNED });
    const adapter = new DexEpisAdapter('daraz-express', [], creds, { fetch, log: () => {} });
    await expect(adapter.createShipment(shipment, 'idem', ctx)).rejects.toThrow(/carriers\.dex\.externalSellerId/);
  });

  it('registers a branch as a warehouse with the drop-shipping origin DEX asked for', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.WAREHOUSE]: { success: true, data: { convertedAddress: { id: 'LEX-ADDR-77', details: 'x' } } } });
    adapter.withIdentity(identity);
    const result = await adapter.upsertWarehouse({
      code: 'LEOEX-B12', name: 'Magnum Xpress — Gampaha Branch', type: 'NORMAL',
      contact: { name: 'Lalith Wickramage', phone: '0757933333', line1: '14 Station Rd', district: 'Gampaha', city: 'Gampaha', countryIso2: 'LK' },
    }, ctx);

    const sent = params(calls[0]!);
    expect(apiPath(calls[0]!.url)).toBe('/logistics/epis/customers/warehouses');
    expect(sent).toMatchObject({
      externalSellerId: 'LEOEX', platformName: 'LEOEX-LK',
      warehouseCode: 'LEOEX-B12', warehouseName: 'Magnum Xpress — Gampaha Branch',
      contactName: 'Lalith Wickramage', phone: '0757933333', type: 'NORMAL',
    });
    expect(JSON.parse(sent.dropshippingInfo!)).toEqual({ originPartnerName: 'LEOEX', originPlatformName: 'LEOEX-LK' });
    expect(JSON.parse(sent.address!)).toEqual({ details: '14 Station Rd, Gampaha, Gampaha' });
    expect(JSON.parse(sent.solutionCodes!)).toEqual(['DEX_STD']);

    // Their address id is the one value we cannot invent, so it is kept.
    expect(result.carrierAddressId).toBe('LEX-ADDR-77');
  });

  it('sends back the address id DEX resolved last time, and never one of our own', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.WAREHOUSE]: { success: true, data: {} } });
    adapter.withIdentity(identity);
    await adapter.upsertWarehouse({
      code: 'LEOEX-B12', name: 'w', type: 'NORMAL', carrierAddressId: 'LEX-ADDR-77',
      contact: { name: 'a', phone: '0757933333', line1: 'x', city: 'Gampaha', countryIso2: 'LK' },
    }, ctx);
    expect(JSON.parse(params(calls[0]!).address!)).toEqual({ details: 'x, Gampaha', id: 'LEX-ADDR-77' });
  });

  it('refuses to register a warehouse with no shipper account configured', async () => {
    const { fetch } = dex({ [EPIS_PATHS.WAREHOUSE]: { success: true, data: {} } });
    const adapter = new DexEpisAdapter('daraz-express', [], creds, { fetch, log: () => {} });
    await expect(adapter.upsertWarehouse({
      code: 'c', name: 'n', type: 'NORMAL',
      contact: { name: 'a', phone: '0771234567', line1: 'x', city: 'Colombo', countryIso2: 'LK' },
    }, ctx)).rejects.toThrow(/carriers\.dex\.externalSellerId/);
  });
});

describe('DEX EPIS — linking our customer account', () => {
  it('sends who we are and the bundle code to the relationship endpoint', async () => {
    const { adapter, calls } = build({ [EPIS_PATHS.ACCOUNT_LINK]: { success: true, code: '0', traceId: 'tr-link-1' } });
    const result = await adapter.linkAccount('  483920 ', ctx);
    expect(apiPath(calls[0]!.url)).toBe('/logistics/epis/customers/external_relationships_bundle');
    expect(calls[0]!.method).toBe('POST');
    expect(params(calls[0]!)).toMatchObject({ externalSellerId: 'SELLER-9911', platformName: 'LEOEX', otp: '483920' });
    expect(result).toMatchObject({ externalSellerId: 'SELLER-9911', platformName: 'LEOEX', traceId: 'tr-link-1' });
  });

  it('treats a refusal inside a 200 as a refusal, and keeps what DEX said', async () => {
    const { adapter } = build({ [EPIS_PATHS.ACCOUNT_LINK]: { success: false, code: '0', retryable: false, traceId: 'tr-link-2', errorCode: 'BAD_REQUEST', errorMessage: 'otp is invalid or expired' } });
    const err = await adapter.linkAccount('000000', ctx).catch((e) => e);
    expect(err).toBeInstanceOf(CarrierError);
    expect(err.message).toMatch(/invalid or expired/);
    expect(err.retryable).toBe(false);
    expect(err.raw).toMatchObject({ traceId: 'tr-link-2' });
  });

  it('never writes the bundle code to the call log', async () => {
    const { adapter, logs } = build({ [EPIS_PATHS.ACCOUNT_LINK]: { success: true } });
    await adapter.linkAccount('483920', ctx);
    expect(JSON.stringify(logs)).not.toContain('483920');
  });

  it('refuses before calling anyone when there is no code or no shipper account', async () => {
    const { adapter, calls } = build({});
    await expect(adapter.linkAccount('   ', ctx)).rejects.toThrow(/bundle code/);
    const { fetch } = dex({});
    const bare = new DexEpisAdapter('daraz-express', [], creds, { fetch, log: () => {} });
    await expect(bare.linkAccount('483920', ctx)).rejects.toThrow(/carriers\.dex\.externalSellerId/);
    expect(calls).toHaveLength(0);
  });
});

describe('DEX EPIS — a pushed message', () => {
  const PUSH = {
    seller_id: '100056775', message_type: 14,
    data: {
      trade_order_id: '57244869716603', buyer_id: '1001916603',
      fulfillment_package_id: 'FP018711048499663',
      status: 'DELIVERED', status_update_time: 1627440482,
    },
    timestamp: 1627441249, site: 'daraz_lk',
  };

  it('finds the parcel under `data`, where the Message Service puts it', () => {
    const { adapter } = build({});
    const events = adapter.parseWebhook({}, PUSH);
    expect(events).toEqual([expect.objectContaining({ awb: 'FP018711048499663', rawCode: 'DELIVERED' })]);
  });

  it('reads a seconds timestamp as seconds, not as 1970', () => {
    const { adapter } = build({});
    const [event] = adapter.parseWebhook({}, PUSH);
    // 1627440482 seconds → 2021-07-28. Read as milliseconds it would be 1970.
    expect(event!.occurredAt.toISOString()).toBe('2021-07-28T02:48:02.000Z');
  });

  it('still reads the millisecond timestamps EPIS itself uses', () => {
    const { adapter } = build({});
    const [event] = adapter.parseWebhook({}, { trackingNumber: 'PFL-9', status: 'IN_TRANSIT', processTime: 1_700_000_400_000 });
    expect(event!.occurredAt.toISOString()).toBe(new Date(1_700_000_400_000).toISOString());
  });

  it('keeps the whole push as the payload, so the order and buyer ids survive', () => {
    const { adapter } = build({});
    const [event] = adapter.parseWebhook({}, PUSH);
    expect(event!.payload).toMatchObject({ seller_id: '100056775', data: { trade_order_id: '57244869716603' } });
  });

  it('ignores a push with no status rather than inventing an event', () => {
    const { adapter } = build({});
    expect(adapter.parseWebhook({}, { seller_id: '1', data: { trade_order_id: '2' } })).toEqual([]);
  });
});

describe('DEX EPIS — a refusal explains itself', () => {
  const refused = { type: 'ISP', code: 'UNAUTHORIZED_ACCESS', message: "You don't have permission to execute this request", request_id: '0baf027617908412710285449' };

  it('tracking refused by DEX names the path, the owner and the request_id — in the error and the log', async () => {
    const { adapter, logs } = build({ [EPIS_PATHS.TRACK]: refused });
    const err = await adapter.fetchTracking('LK-DM-DEX-032132731', ctx).catch((e) => e);
    expect(err).toBeInstanceOf(CarrierError);
    expect(err.code).toBe('AUTH_FAILED');
    expect(err.message).toMatch(/You don't have permission.*\[ISP UNAUTHORIZED_ACCESS\].*Who acts: DEX.*packages\/history.*0baf027617908412710285449/);
    expect(logs[0].errorMessage).toContain('Who acts: DEX');
  });
});
