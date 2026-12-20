# AVC Dispatch

Multi-carrier delivery aggregation and reseller platform.

The platform sits between merchants who need parcels moved and the courier
companies that move them. It does not own vehicles or riders. What it owns is
the commercial and informational surface of the delivery: the tracking identity,
the quoted price, the money flow, the notifications and the support
relationship.

Full architecture: [`docs/architecture/blueprint.md`](docs/architecture/blueprint.md)

---

## The four commitments everything follows from

1. **Our tracking number is the master identifier.** `AVC-2026-000458` is issued
   before any carrier call, is immutable, and is the only reference shown to
   sellers, customers, labels, QR codes, SMS and support. Carrier AWBs are
   linked foreign references.
2. **Every carrier is a plugin behind one interface.** API carriers and manual
   carriers implement the identical contract. Adding a courier means one adapter
   class and a row of config.
3. **Business rules live in data, not code.** Rates, margins, fees, zones,
   settlement cycles, notification copy and status mappings are configurable
   rows. A pricing change is a database write plus an audit entry, never a
   deployment.
4. **Money is a ledger, not a column.** Every charge, collection, fee and payout
   is an immutable double-entry record in integer minor units. Balances are
   derived.

---

## What is built

| Module | Location | Tests |
| --- | --- | --- |
| Money value type | `packages/money` | 32 |
| Domain vocabulary, permissions | `packages/shared-types` | — |
| Database schema (66 models, 36 enums) | `apps/api/prisma/schema.prisma` | validated |
| Tracking number engine, status mapper, state machine | `apps/api/src/modules/tracking` | 36 |
| Pricing & margin engine | `apps/api/src/modules/pricing` | 34 |
| Carrier gateway, manual adapter, breaker, field maps | `apps/api/src/modules/carrier-gateway` | 29 |
| Authorization (RBAC + scopes + redaction) | `apps/api/src/modules/identity` | 32 |
| Password hashing & OTP | `apps/api/src/modules/identity` | 24 |
| Double-entry ledger | `apps/api/src/modules/ledger` | 29 |
| Settlement builder & COD reconciliation | `apps/api/src/modules/settlement` | 26 |
| Code 128 barcode, label & manifest rendering | `apps/api/src/modules/labels` | 33 |
| Notification templates & dispatch rules | `apps/api/src/modules/notifications` | 42 |
| Webhook signature verification | `apps/api/src/modules/webhooks` | ↑ |
| Idempotency & scope-to-query translation | `apps/api/src/common` | 27 |
| HTTP layer (NestJS module graph) | `apps/api/src` | 13 |

**357 tests, all passing.** The engines are pure functions over injected data —
no database, no clock, no config lookups — which is what makes them exhaustively
testable and makes the rate simulator's output identical to a real quote. The
module-graph test boots the real NestJS application with the database replaced,
so a missing provider or circular import fails in CI rather than on first
deploy.

---

## Getting started

```bash
npm install
docker compose -f infra/docker/docker-compose.yml up -d
cp .env.example apps/api/.env

npm run db:generate                       # generate the Prisma client
npm run db:migrate                        # create the schema
psql "$DATABASE_URL" -f apps/api/prisma/sql/001_tracking_number_immutability.sql
npm run db:seed                           # reference data + a working rate card

npm test                                  # 357 tests
npx tsc -p tsconfig.json                  # typecheck
```

The SQL file is not optional. It installs the guarantees the ORM cannot make:
tracking-number immutability, append-only ledger and audit tables, frozen charge
lines, the sequence allocator, and the partial indexes Prisma cannot express.

### What the seed gives you

- 51 permissions (9 of them on the hard deny list) and the 6 system roles
- Sri Lanka: 25 districts, 92 cities, 4 delivery zones, 6 weight slabs
- 3 pricing plans with platform margin and COD fee defaults
- **One manual courier with a complete 24-rule rate card** — the platform is
  operable on day one with no carrier integration at all, which is the real
  launch position

---

## Repository layout

```
apps/api/            NestJS backend — modular monolith, split along module seams later
  prisma/            schema, seed, and the SQL guarantees
  src/modules/
    tracking/        number engine, status mapper, state machine
    pricing/         specificity resolution, margin and fee computation
    carrier-gateway/ adapter contract, manual adapter, circuit breaker, field maps
    identity/        RBAC, scopes, field redaction
    ledger/          double-entry posting recipes
packages/money/      integer minor units — no floating-point API exists
packages/shared-types/  statuses, transitions, permissions, enums
infra/docker/        local Postgres, Redis, MinIO, Mailpit
```

Two conventions carry disproportionate weight:

- **Carrier code exists only under `carrier-gateway/adapters/`.** A lint rule
  forbids importing carrier SDKs anywhere else. This is what keeps the "add a
  courier without touching the core" promise honest.
- **Every monetary calculation goes through `packages/money`,** which has no
  floating-point API at all — so the type system prevents the most expensive
  class of bug in this domain.

---

## Design notes worth knowing before you edit

**The tracking number is issued before the carrier call.** If a carrier is down,
the shipment still exists, the seller still has a number and a label, and the
booking retries in the background. Nothing customer-facing depends on carrier
availability at the moment of creation.

**Unmapped carrier statuses are a workflow, not an error.** An unrecognised
status never breaks ingestion: the raw event is stored, the shipment status is
left alone, and the event lands in an admin inbox for one-click mapping that is
then applied retroactively.

**Quotes are frozen; rate cards are versioned.** The winning quote is copied into
immutable `charge_lines` at confirmation. A rate card edited tomorrow cannot
change what a shipment created today costs.

**Out-of-order webhooks are harmless by construction.** Every status carries a
monotonic rank, and the current status is derived as the highest rank seen. A
late `IN_TRANSIT` cannot move a delivered parcel backwards.

**The deny list is checked before the grant table.** Nine permissions are
reserved for Super Admin in code. A corrupted grant row, a bad migration or a
mistaken UI action still cannot escalate a Limited Admin.

**Settlement eligibility is `remitted and reconciled`, never `delivered`.** This
is the control that stops the platform paying out money it has not received —
the risk most likely to end the business.

---

## HTTP layer

`POST /v1/seller/quotes` prices every eligible carrier and returns the reason
each excluded carrier did not qualify. `POST /v1/seller/orders` creates the
order, customer, address, tracking number, shipment and frozen charge lines in
one transaction — either all of it exists or none of it does.
`GET /v1/public/track/:trackingNumber` serves the reduced anonymous payload.
`POST /hooks/courier/:slug` verifies the signature, stores the raw event and
returns 202 without doing any processing on the request thread.

Four global interceptors run in a specific order, and the module test asserts
it: **trace** (so every later layer and log line shares an id), **maintenance**
(blocks writes without taking reads down), **idempotency** (a duplicate never
reaches business logic), **serialise** (BigInt money survives to the response —
without this, every response containing an amount throws).

## Not yet built

Queue processors (booking, tracking poll, notification dispatch, settlement
runs), the PDF renderer that converts the label HTML via headless Chromium, the
admin SPA, and both mobile apps. Every engine they depend on is done and tested.

## Two bugs the tests caught, worth knowing about

**scrypt at N=2¹⁵, r=8 exceeds Node's default 32 MiB `maxmem`** — by a margin so
small it looks fine on inspection. Every login would have thrown. `maxmem` is
now passed explicitly; see the comment in `password.ts`.

**`DHL123456789` parsed as a valid tracking number** — prefix `DHL`, year
`1234`. A carrier AWB pasted into global search would have been misrouted. The
parser now gates on a plausible issue year and never infers a check digit from
the run-together form, which is genuinely ambiguous.
