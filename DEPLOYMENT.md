# leoex.lk — deployment

Live on this host. Everything below reflects what is actually running.

## What the site is

| URL | What it is | Auth |
| --- | --- | --- |
| `/` and `/track/:number` | Public parcel tracking | none |
| `/login` | Sign in for sellers and staff | — |
| `/seller/*` | Seller portal — book, track, print labels, COD | seller account |
| `/admin/*` | Admin panel — operations, sellers, carriers, settings, audit | staff account |
| `/v1/*` | REST API | JWT |
| `/hooks/courier/:slug` | Carrier webhook intake | per-carrier signature |

One React bundle serves all three areas; role decides what renders. The server
re-authorises every request regardless, so the UI is a convenience and never a
control.

## Layout

| Thing | Where |
| --- | --- |
| Application | `/www/wwwroot/leoex.lk` |
| Document root (nginx) | `/www/wwwroot/leoex.lk/public` — **only** this is servable |
| Web source | `apps/web` (Vite + React, builds into `public/`) |
| API source | `apps/api` (NestJS) |
| Environment | `apps/api/.env` (0600, owned by `www`) |
| Secrets copy | `/root/.leoex/secrets.env` (0600, root only) |
| Logs | `logs/api.log`, `logs/api-error.log` (rotated daily, 30 days) |
| systemd unit | `/etc/systemd/system/leoex-api.service` |
| nginx routing | `/www/server/panel/vhost/nginx/extension/leoex.lk/leoex-api.conf` |
| vhost backup | `/root/.leoex/leoex.lk.conf.bak` |

Routing lives in aaPanel's **extension** include, so editing the site in the
panel will not drop it. The one change to the panel's own vhost is the document
root, now `public/`.

## Services

```
systemctl status leoex-api      # API, runs as www on 127.0.0.1:3000
systemctl status postgresql
systemctl status redis-server
```

`redis-server` needed `/etc/systemd/system/redis-server.service.d/override.conf`.
Ubuntu's unit sets `NoExecPaths=/`, which on this host stops the loader mapping
`libjemalloc.so.2` and redis exits 127. Only that directive is relaxed.

## Common operations

```bash
cd /www/wwwroot/leoex.lk

npm test                # 373 tests
npm run build           # packages + API + web
npm run build:web       # web only — fastest loop for UI changes
systemctl restart leoex-api

npm -w @avc/api run create:admin -- <email> "<name>"
npx tsx apps/api/prisma/create-seller.ts "<business>" "<owner>" <email> <phone> [city]

journalctl -u leoex-api -f
tail -f logs/api-error.log
```

A web-only change needs `npm run build:web` and nothing else — nginx serves the
new bundle immediately. An API change needs `npm run build && systemctl restart
leoex-api`.

**Deploy from `/root/avc-platform` (the source of truth):**

```
rsync -a --exclude node_modules --exclude dist --exclude .git --exclude .env --exclude /public \
  --filter='P .well-known' --filter='P .user.ini' --filter='P .htaccess' \
  --filter='P storage' --filter='P logs' /root/avc-platform/ /www/wwwroot/leoex.lk/
cd /www/wwwroot/leoex.lk && npm run build && systemctl restart leoex-api
# then prune public/assets to the files index.html references
```

No `--delete` flag of any kind, and `public` is excluded because the web bundle
is built on the live root, never copied.

## Zone pricing and seller approval (added 2026-08-29)

Curfox-style operations on top of the existing rate engine.

| Feature | Where |
| --- | --- |
| City → zone map (cities carry `zoneId`; quote resolves it first, carrier-zone code is the fallback) | `/admin/zone-map`, `GET /v1/admin/geo/zone-map`, `POST geo/zones/:id/cities`, `POST geo/zones/:id/districts`, `POST geo/zone-map/unassign` |
| Rate matrix — zone × weight grid per rate card | `/admin/rate-matrix`, `GET/PUT /v1/admin/pricing/rate-cards/:id/matrix` |
| Pricing simulator UI | `/admin/pricing-simulator` (uses `POST /v1/admin/pricing/simulate`) |
| Seller approval with plan choice + in-app notice to seller logins | Approve buttons on `/admin/sellers` and `/admin/sellers/:id`; `POST /v1/admin/sellers/:id/status { status, reason?, planId? }` |
| Seller status gate — PENDING/REJECTED/SUSPENDED keep read access + onboarding writes only | `SellerSurfaceGuard` → `common/seller-access.ts`; `/v1/auth/me` returns `seller_status` |
| Seller onboarding page: checklist, document upload (BR / NIC / bank proof) | `/seller/onboarding`, `GET /v1/seller/onboarding`, `GET/POST /v1/seller/documents`, `GET /v1/seller/documents/:id/file`; admin views at `GET /v1/admin/sellers/:id/documents/:docId/file` |
| Seller rate card view (customer price per zone × slab, COD and return fee) | `/seller/rates`, `GET /v1/seller/rates` |
| Bulk CSV booking | `/seller/bulk` (client-side; quotes and books through the normal endpoints) |
| Return fee from the RETURN fee rule on accept, written as a `RETURN_FEE` charge line (reversed on waive) | `POST /v1/admin/returns/:id/decision` |

Document files are written under `storage/documents/` (never served by nginx;
streamed through the API). Override the location with `STORAGE_DIR` in
`apps/api/.env`. Migration: `20260829150000_city_zone_mapping` — adds
`cities.zoneId` and backfills it from the carrier-zone mapping.

## Domestic tariff — DEX cost vs. LEOEX sell price (added 2026-08-30)

The owner's price list, loaded by `apps/api/prisma/seed-dex-rates.ts` (idempotent):

| Region (zone) | Cities | DEX cost 1 kg | +kg | **We sell 1 kg** | **+kg** |
| --- | --- | --- | --- | --- | --- |
| `CMB` Colombo 1–15 (postcodes 00100–01599) | 48 | 300 | 60 | 480 | 150 |
| `GCMB` Greater Colombo (rest of Colombo district) | 116 | 325 | 60 | 480 | 150 |
| `GAM` Gampaha district | 128 | 350 | 60 | 480 | 150 |
| `OUT` Outstation (every other district, Kalutara included) | 1,525 | 375 | 60 | 520 | 150 |
| `NE` North & East (Jaffna, Kilinochchi, Mannar, Vavuniya, Mullaitivu, Batticaloa, Ampara, Trincomalee) | 336 | 400 | 60 | 580 | 150 |

Return (customer refuses): seller is charged **Rs. 300** (global `RETURN` fee
rule, FLAT), DEX charges us **Rs. 265** (`fee_rules.courierCostMinor`, booked as
a `COURIER_COST` "Courier return charge" line when a return is accepted, so the
profit report sees fee − cost).

How it is modelled (migration `20260830160000_sell_price_included_grams_fee_courier_cost`):

- The four seeded zones were re-cut in place (ids 1–4 → CMB, GCMB, GAM, OUT) and
  `NE` (id 5) added; every city's `zoneId` was re-assigned by the rule above.
- Weight slabs are now 0–500 g, 500 g–1 kg, then **one per kg to 10 kg**, then
  10–30 kg. `pricing_rules.includedGrams` says how much weight the base covers;
  per-kg applies beyond it (the 10–30 kg cells carry the 10 kg base +
  `includedGrams = 10000`, so 12 kg = base + 2 × per-kg). The rate-matrix PUT
  sets `includedGrams` automatically for any slab wider than the per-unit step.
- **Sell price per cell**: `pricing_rules.sellBaseMinor` / `sellPerUnitMinor`.
  When set, the engine books `PLATFORM_MARGIN = sell − courier cost` for that
  cell and ignores the plan's margin rules (`pricing-engine.ts` step 2; clamped
  at zero with a trace warning if sell < cost). Cells without a sell price keep
  the old cost + margin-rule behaviour. Tests: `pricing.test.ts` → "price-list cells".
- `/admin/rate-matrix` shows three rows per zone — Cost, **Sell**, Margin — and
  two per-extra-kg inputs. `/admin/return-fees` has a "Carrier charges us" column.
- **Revenue share (added the same day):** `pricing_plans.spreadSellerShareBp`
  (migration `20260830170000_plan_spread_seller_share`) — the seller's share of
  (sell − courier cost) on price-list cells; **5000 = 50 %** on every plan (set by
  the tariff seed and the default plans in `seed.ts`). The engine books
  `PLATFORM_MARGIN` = spread × (1 − share) and a `SELLER_MARGIN` line
  (payee SELLER, "Seller share of margin (50%)") for the seller's part, so it
  settles to the seller exactly like their own uplift; the seller's own margin
  rule, if any, is added on top (still capped by `maxSellerMarginMinor`; the
  share is not). Customer price is unchanged (the sell price). Edit per plan on
  `/admin/pricing` → "Seller share of margin (%)". Tests: "revenue share on
  price-list cells". Example: Colombo 1–15 800 g → cost 300, sell 480, spread
  180 → platform 90, seller 90.
- Rate cards: `Daraz Express (DEX) — 2026 tariff` (#5) and
  `LEOEX Express — 2026 tariff` (#4, same numbers as DEX — the manual carrier
  had placeholder prices; edit on the matrix if it should differ). Both are
  `planId = null` (every plan) and PUBLISHED; the old plan-pinned card #1 and its
  24 rules were archived/retired so specificity cannot make them win.

## Money audit — everything balances (2026-08-30)

Full pass over quotes → charge lines → ledger → settlements → COD → reports.
What was found and fixed (all deployed, tests in `ledger.test.ts`,
`settlement.test.ts`, `pricing.test.ts`):

| Gap | Fix |
| --- | --- |
| `codMode` was never applied: a COD-inclusive seller's rider collected only the goods, so the delivery charge came out of the seller's money | `orders.service.create`: `shipment.codAmountMinor` (what the rider collects) = goods + customer charge when the seller is `COD_INCLUSIVE`; `order.codAmountMinor` stays the goods value |
| Seller settlement never deducted the delivery charge (`deliveryChargeOwedBySeller` was hard-coded 0) — sellers would have been paid the delivery charge back | Deducts the full customer charge (`common/charges.ts` → `customerChargeOf`) and credits the seller margin, so inclusive = goods + margin, seller-paid/prepaid = goods − freight − platform share |
| Prepaid deliveries, accepted returns and paid settlements never reached the ledger; customer fees were folded into the seller's COD share | New recipes `postPrepaidDelivery`, `postReturnFee` (fee + `CARRIER_EXPENSE` leg), `postReturnFeeWaiver`; `postSettlementPayout` now called on mark-paid; `platformFees` in `postCodCollection` |
| Cancelling before pickup left the frozen margin/cost lines standing (counted as revenue) | `reverseChargeLines` writes compensating rows (charge_lines are trigger-frozen) from both admin and seller cancel |
| COD rows stayed PENDING on returned/failed/cancelled parcels (inflated "COD pending") | `status-apply.ts` closes them (`RETURNED` / `FAILED`) |
| Carrier return charge was a `COURIER_COST` line, indistinguishable from pass-through freight, so profit ignored it | New charge type `COURIER_RETURN_COST` (migration `20260830180000`), classified as a platform expense |
| Reports hard-coded type lists (missed return fees, pickup/insurance fees, the new lines) | Revenue = every line with payee PLATFORM; carrier cost = payee COURIER; profit = revenue − platform expenses; "owed to sellers / carriers / COD outstanding" now read from ledger balances |

**Balance check page:** `/admin/balance` (`GET /v1/admin/finance/reconciliation`,
`POST …/repair` needs `admin.manage`). Runs: ledger trial balance; every
delivered parcel posted; cancelled-before-pickup parcels carry no charges;
every paid settlement posted; every accepted return posted; no COD left
pending on dead parcels; COD-inclusive parcels collect goods + delivery (info
only — parcels booked before the fix are listed, not changed). Repair posts the
missing ledger transactions from the frozen charge lines and writes reversal
rows; it is idempotent (ledger transaction ids are natural keys).

Arithmetic, one place (`apps/api/src/common/charges.ts`):
customer charge = freight + platform margin + seller margin + customer fees;
platform revenue = Σ payee PLATFORM; carrier cost = Σ payee COURIER;
platform expense = `COURIER_RETURN_COST`; seller net per parcel =
COD collected − customer charge + seller margin − COD fee − return fee.

## SQL injection & file-upload hardening (2026-08-30)

Focused audit of the two attack classes, then hardening, then live attack tests.

> **Deploy change:** `prisma migrate deploy` must now run with the owner URL,
> because `.env` holds the least-privilege runtime role:
> ```
> cd /www/wwwroot/leoex.lk/apps/api
> export $(grep MIGRATE_DATABASE_URL /root/.leoex/migrate.env | sed 's/MIGRATE_DATABASE_URL=/DATABASE_URL=/')
> npx prisma migrate deploy
> ```
> Verified: a table created by the owner is automatically granted to
> `leoex_app` (ALTER DEFAULT PRIVILEGES), so new migrations need no extra step.
> Seed scripts that only read/write rows keep working with plain `.env`.

**SQL injection — structurally impossible, and now contained even if it were not.**
Every query goes through Prisma (parameterised). There are zero
`$queryRawUnsafe` / `$executeRawUnsafe` calls; the three raw statements
(advisory lock, tracking-number sequence, `FOR UPDATE`) use Prisma's tagged
template, which parameterises interpolated values. Express is on the `simple`
query parser, so `?status[not]=x` arrives as a string and cannot inject a
Prisma operator. Ids go through `intId`/`bigIntId` (400, not 500); `per_page`
is capped at 200; search terms are wildcard-stripped and length-capped.

Added defence in depth — **the app no longer owns the database**:

| Role | Rights |
| --- | --- |
| `leoex` (owner) | owns the 70 tables; used **only** by `prisma migrate deploy`. Connection string kept in `/root/.leoex/migrate.env` (0600) |
| `leoex_app` (runtime, in `.env`) | `SELECT/INSERT/UPDATE/DELETE` + sequence usage. **No** CREATE, no table ownership, no superuser, not a member of `pg_read_server_files` or `pg_execute_server_program` |

Proven from the runtime role: `DROP TABLE`, `TRUNCATE`, `ALTER TABLE`,
`CREATE TABLE`, `CREATE FUNCTION` and `COPY … TO file` are all denied, while
normal reads/writes work. `ALTER DEFAULT PRIVILEGES` covers tables created by
future migrations. So even a hypothetical injection could not drop data,
install a trigger/function backdoor, or read files off the disk.

**File uploads — the client's claim is no longer trusted.**
`common/file-store.ts` now verifies the file's own **magic bytes**
(`sniffMime`) and refuses any mismatch with the declared type; the stored
extension follows the verified content, never the claim. Object keys stay
server-generated (`bucket/date/uuid.ext`), so a user-supplied filename never
reaches the path. Containment now compares against `root + path.sep`.
Documents are served with `nosniff`, a `sandbox` CSP, and **PDFs as
`attachment`** (a PDF can carry script; images stay inline for reviewers).
Tests: `common/file-store.test.ts` (9 cases).

Live attack tests, all blocked: PHP web shell as `.jpg`, SVG-with-script as
`.png`, HTML/JS payload named `.png`, a real PDF claiming to be a PNG, an ELF
binary — while a genuine PNG uploaded normally. Storage holds zero
`.php/.svg/.html/.js` files. Storage sits outside the docroot, returns 403 over
HTTP, files are 0640, and PHP is not enabled on the vhost (empty
`enable-php-00.conf`).

## VPS + site security hardening (2026-08-30)

Full audit of the server and the public surface, then hardening. State after:

| Surface | Before | Now |
| --- | --- | --- |
| 80 / 443 | open to the whole internet — the origin IP served the site directly, so Cloudflare's WAF/DDoS could be skipped entirely | **Cloudflare ranges only** (21 ranges, 45 ufw rules). Undo: `/root/.leoex/undo-cloudflare-only.sh` |
| 16498 aaPanel 8.0.6 | **open to the whole internet** (aaPanel has had pre-auth RCEs) | owner IP only (`112.134.203.48`) |
| 3306 MariaDB | listening on `0.0.0.0` | `bind-address = 127.0.0.1` in `/etc/my.cnf` (backup in `/root/.leoex/`) |
| 22 SSH | open, unlimited | open + `ufw limit` (6 conn/30 s per IP) + fail2ban 1-day bans |
| 7080/8188/8190, 8288-8290 | OpenLiteSpeed + Apache running with no sites | stopped and disabled; aaPanel restarts them, so **uninstall both from aaPanel → App Store** to finish the job (firewall blocks them meanwhile) |
| Client IP | every request looked like a Cloudflare edge, so per-IP login lockout and rate limits were effectively global | `set_real_ip_from` all CF ranges + `real_ip_header CF-Connecting-IP` (`extension/leoex.lk/0-realip.conf`). Verified: `login_activity.ip` now records the true client |
| fail2ban | sshd jail, 1 h bans | sshd 3 tries → 1 day, plus a **recidive** jail: repeat offenders banned 30 days on all ports (`/etc/fail2ban/jail.d/leoex-hardening.conf`). Owner IP on `ignoreip` |
| `admin@leoex.lk` | password `Admin123` — on every breach list, public login page | rotated to a 22-char random password; 37 live sessions revoked |
| Super admin | `info@avc.lk` never created | created (id 24). Credentials in `/root/.leoex/new-admin-credentials.txt` (0600) |
| Secrets on disk | `apps/api/.env` and the staff keystore were 0644 | 0600 |

Verified good already: TLS 1.2/1.3 only, strong CSP (hash matches the redesigned
`index.html`), HSTS + nosniff + DENY + Referrer-Policy + Permissions-Policy,
Postgres/Redis bound to localhost with peer/scram auth, API runs as `www` (not
root), `/root` is 0550, source paths and `.env`/`.git` return 403 over HTTP,
nightly encrypted-at-rest backups incl. uploaded documents, unattended-upgrades on.

**Still owner-only (cannot be done safely from a session):**
1. **Reboot** — running kernel 6.8.0-31 while 6.8.0-138 is installed, plus libc6/dbus/apparmor: `! reboot` (≈1 min downtime).
2. **Key-only SSH** — port 22 is the last world-open port and takes ~17,000 credential attempts a week. Run `! /root/.leoex/harden-ssh.sh` **after** verifying key login works (the script tells you how).
3. Uninstall OpenLiteSpeed + Apache from aaPanel; enable aaPanel 2FA; move backups off-host.
4. Review `ops@leoex.lk` (second super admin, unknown password) — disable if unused.
5. MFA for admin logins is modelled in the schema but not enforced in code.

Note: the Cloudflare-only origin lock assumes DNS stays **proxied** (orange
cloud). If a record is set to DNS-only the site becomes unreachable — undo with
the rollback script above. ACME renewal still works because validation arrives
through Cloudflare.

## Public site redesign — "Orbit" dark theme (2026-08-30)

The marketing site (`apps/web/src/pages/site/*`, `components/PublicLayout.tsx`)
was fully re-skinned to a committed **dark, glass, 3D corporate** look — nothing
like the previous light green/photographic theme. It is all in
`apps/web/src/marketing.css`, **scoped to `.site`**: the file re-points every
shared design token (`--paper`, `--surface`, `--ink`, `--pine`, …) at an obsidian
palette and an aurora accent (cyan→blue→violet) with gold/red brand warmth, so
every marketing primitive (`.sec`, `.fcard`, `.stats`, `.plan`, `.faq`, `.quote`,
nav, footer) inherits it with no markup change. The operational app (`styles.css`)
is untouched — it keeps its own theme.

- New hero in `Home.tsx` (`.hx`): animated aurora glow + a 3D perspective grid
  floor + a tilted glass "tracking console" (`.console`, `rotateY/rotateX`,
  `preserve-3d`) with the same live-step animation, and floating glass status
  chips. Gradient headline (`.grad`), gradient/extruded buttons, glass track box.
- Cards lift and glow on hover; the Sri Lanka `LankaMap` coverage section, ticker,
  photo feature rows, timeline, quotes, FAQ, the 3D phone app band, CTA and footer
  were all reskinned by the same stylesheet.
- Committed dark (`color-scheme:dark` on `.site`) regardless of OS preference —
  a marketing site chooses its own look. Fully responsive; `prefers-reduced-motion`
  disables the animations. Screenshots via `node /root/.leoex/tools/site-shots/sitehome.mjs`.
- Note: below-fold sections use `[data-reveal]` (fade-in on scroll), so a static
  full-page screenshot must add `.in` to `[data-reveal]` to show them.

## Full-system bug sweep (2026-08-30)

Five parallel code reviews (auth/security, tracking/carrier, admin, orders/pricing/seller,
web+apps) plus operational checks. ~50 findings fixed; all deployed. Tests: 483 API passing.
Highlights, by area:

**Auth & security** — atomic idempotency claim (was find-then-upsert → a double-tap could
double-book); refresh-token rotation issues the successor before retiring the predecessor with
a conditional update (closes a reuse-detector race); throttler `strict` bucket removed from the
global list (it had capped the *whole* API at 30/min per IP); OTP attempt cap spent
before the compare (conditional `updateMany`) so parallel guesses can't slip under it; SMS
password reset excludes ADMIN accounts (no SIM-swap into the panel); login burns a scrypt cost
for unknown users (timing oracle); account-enumeration responses unified on the customer sign-up
and reset paths; seller self-registration stores canonical phone; `SellerSurfaceGuard` fails
closed when `sellerId` is null; url-guard extended (6to4/Teredo/TEST-NET/`.lan`/`.corp`);
`create-admin` reads `ADMIN_PASSWORD` from env.

**Money & ledger** — underwater COD (seller-paid parcel whose goods < delivery charge) now posts
the shortfall as a seller debit instead of throwing and stalling the delivery; forced status
changes out of/into DELIVERED reverse or re-open the COD posting (`ledger.reverseById`); manual
COD decisions (mark-remitted / write-off / reopen) post to the ledger; paid settlements post the
payout and tie COD rows via `settlementId`; return-fee corrections re-post a ledger delta;
`resolveFailed` RETURN now charges the fee + carrier cost and posts, with state/duplicate guards;
settlement selection is "delivered ≤ period end and not on a live statement" (a late-remitted COD
is picked up by the next run instead of lost between locked periods); `duplicatePlan` copies the
full rule (carrier/country/slabs/share/specificity); `settings PATCH` validates against the
setting's declared type (a `"true"` string no longer silently leaves a switch off).

**Carrier runtime** — raw-event processing serialised (one loop, queued) with a `FOR UPDATE` row
lock so two events for one shipment apply in order; booking retries back off
(`nextBookingAttemptAt`); tracking poll rotates by `lastPolledAt` and stops after 30 days of
silence (no starvation, no polling dead parcels forever); breaker closes on the first good probe;
dead-letter after the attempt cap; carrier timestamps without a zone parsed as +05:30 (were
landing 5½ h in the future and dropping parcels out of settlement); webhook rejects non-JSON
(415); integration/merchant codes redacted in logs.

**Orders/seller** — branch-scoped access enforced across the seller surface (staff/manager see
only their branch; `common/branch-scope.ts`); over-max-weight parcels price on the top slab
instead of NO_RATE; serviceability `maxWeightGrams`/`maxCodMinor` honoured; global (unscoped) fee
rules applied; seller margin summed across lines (revenue-share + uplift + reversals); seller
cancel cancels with the carrier and is state-conditional; pickups refuse already-manifested
parcels; ticket references derived from the row id (no count collisions); plan pick respects the
effective window; dashboard day/month boundaries in Colombo time.

**Web & apps** — session-death now clears React auth state (`leoex:unauthenticated` event) and the
notification bell stops polling when signed out (the 401 storm in the logs); refresh only clears
tokens on a definite 401/403; a wrong password on the login form no longer wipes an existing
session; deep-link hash escaped with `JSONObject.quote` in all three Android shells (was a JS
injection into the app origin); staff app resets the force flag on status change and escapes admin
names; seller app validates money input and shows the ticket body; failed saves no longer toast
success or spin forever. Apps rebuilt: seller 2.1.3, staff 1.1.1, customer 2.1.2.

**Process fix:** the exception filter crashed (hang → 504/000) when a validation error had no
`details` — `serialiseBigInts(undefined)` threw inside the filter. Guarded; every 400 returns in
~0.2 s again. Caught in post-deploy smoke tests, fixed before the sweep closed.

Also: nightly backup now includes uploaded seller documents (`storage/`).

## Customer / recipient split (2026-09-01)

Two different people were sharing one word. The party a parcel is **delivered
to** was stored in a table called `customers`; the party that **hands the parcel
over** — a shop, an agent, a walk-in sender — was not stored at all, only
implied by the seller account and branch. Both now exist, and neither is called
by the other's name.

| Term | Who | Table |
| --- | --- | --- |
| **Customer** | Gives us the parcel | `customers` (new) |
| **Recipient** | Receives the parcel | `recipients` (was `customers`) |
| **Seller** | The merchant account it is booked under | `sellers` (unchanged) |

**Migration** — `20260901120000_customer_sender_recipient_split`. Renames
`customers` → `recipients` (with its indexes, and `orders.customerId`,
`addresses.customerId`, `notifications.customerId`, `support_tickets.customerId`
→ `recipientId`), then creates the new `customers` table and a nullable
`orders.customerId` pointing at it. It also renames the `customer.read` /
`customer.block` permission slugs to `recipient.*` in place, so existing role
grants survive, and rewrites `{{customer_name}}` → `{{recipient_name}}` in every
notification template.

**A customer belongs to one seller.** `@@unique([companyId, sellerId, phone])`.
A consolidator's sender list is their own book of business; it must not be
readable from another merchant's account. Every query is filtered by seller id,
never by row id alone.

**API.** `POST /v1/seller/orders` and `POST /v1/admin/orders` now take
`recipient: {name, phone}` and `customer: {id}` **or** `customer: {name, phone,
nic?, addressLine1?}`. For backward compatibility with seller-app builds from
before 2026-09: **if `recipient` is absent, `customer` is read as the
recipient** and no sender is recorded (`partiesOf`, `orders.controller.ts`).
A customer with an unknown phone is created as the booking is made; only blank
fields on an existing row are filled in.

New endpoints (both surfaces, permissions `customer.read` / `customer.write`):

```
GET   /v1/seller/customers?q=       PATCH /v1/seller/customers/:id
GET   /v1/seller/customers/:id      POST  /v1/seller/customers
GET   /v1/admin/customers?q=&sellerId=   … same shape, plus sellerId on create
```

The recipient endpoints moved: `/v1/admin/customers` → `/v1/admin/recipients`,
`/v1/admin/customers/:id/details` → `/v1/admin/recipients/:id/details`.
Shipment-detail responses now carry `recipient` (renamed from `customer`) and a
separate `customer`, null on parcels booked before this change. The
shipment-edit body's `customerName` / `customerPhone` are `recipientName` /
`recipientPhone`.

**Where a customer is entered.** Seller portal booking form, admin "book on
behalf", the seller app's booking wizard (a new step 2 of 4: From → **Customer**
→ To → Parcel), and the Staff app (list, add, edit at `#/customers`). All of
them look the customer up by phone as it is typed and offer the matches. Bulk
CSV import still books without one; its `customer_name` column is now
`recipient_name` and the old header is still accepted.

**Permissions must be seeded.** `customer.read` and `customer.write` are new
rows; without them the Customers screens 403 for everyone, super admin
included. `apps/api/prisma/seed-permissions.ts` does the permission half of
`seed.ts` and nothing else — safe to run against live:

```
node --env-file=/www/wwwroot/leoex.lk/apps/api/.env --import tsx apps/api/prisma/seed-permissions.ts
```

**Apps.** The seller app's shipment detail read `d.customer`, which is
`d.recipient` now, and its booking wizard gained the customer step — **publish
the new seller APK (2.2.0) before or with this API deploy**, or flip
`apps.seller.update_required` so old builds are walled off. A booking draft
saved by 2.1.x is migrated on first read (the recipient moves out of
`customer`) and the wizard restarts, because the step numbers shifted. The
staff app (1.2.0) gains a Customers screen. The tracking ("customer") app is unaffected apart
from `/v1/customer/me` returning `recipient_id` instead of `customer_id`, which
it never read.

**Deliberately not renamed**, because they are enum values written into money
and auth rows rather than names for this party: `Party.CUSTOMER` (who pays a
charge line), `UserType.CUSTOMER`, the `customer` system role, and the
`CUSTOMER` notification audience. The Android tracking app also keeps its
"Customer app" name and package.

## What a seller sees, cancellation requests, the waybill gate (2026-09-01)

Three changes that all answer the same question — who is allowed to know what,
and who is allowed to decide what.

### 1. The seller's quote no longer carries our commercial position

A seller is told **what the delivery costs** and **what they earn on it**. What
we pay the carrier (`courierCost`) and what the platform keeps on top
(`platformMargin`) never leave the API on a seller route.

`POST /v1/seller/quotes` now returns, per option, only
`customer_charge_minor` and `breakdown: { delivery_charge_minor,
seller_margin_minor, fees_minor }`. The projection is one exported function,
`sellerQuoteView` in `modules/orders/orders.controller.ts`, so there is a single
place to audit — and `seller-visibility.test.ts` asserts the two numbers appear
nowhere in the serialised payload, not merely that the keys are gone.
`POST /v1/admin/quotes` is unchanged and still shows the full breakdown; the
shared `OrderForm` component renders the carrier/platform line only when the
API sent it, so the same screen tells an operator more than a seller.

### 2. A seller asks for a cancellation, staff decide it

A parcel already handed to the carrier carries **their** waybill; pulling it
back is a phone call to their desk, not a database write. So a seller no longer
cancels — they ask.

- `POST /v1/seller/shipments/:tn/cancel-request` `{ reason }` — permission
  `order.cancel_request`, held by every seller role including branch staff who
  may not cancel outright. Open only while the parcel is still with the seller
  (`CREATED`, `CONFIRMED`, `PICKUP_REQUESTED`); after pickup the answer is a
  return, with a return charge.
- `POST /v1/seller/shipments/:tn/cancel-request/withdraw` — they changed their
  mind about changing their mind.
- `GET /v1/admin/cancellation-requests?status=REQUESTED` and
  `POST /v1/admin/cancellation-requests/:id/decision` `{ action: APPROVE |
  REJECT, note }` — permission `order.cancel`. A refusal must carry a reason;
  the seller is told it. An approval runs the **same** `cancelShipment`
  routine an operator runs by hand (`common/cancel-shipment.ts`) — same charge
  reversal, same carrier call — so a parcel dies exactly one way, not two.

Table `cancellation_requests`, migration
`20260901160000_cancellation_requests_awb_label_gate`. One open request per
shipment is enforced by a **partial** unique index on `status = 'REQUESTED'`,
so a refused request never blocks a second attempt and the "they asked, we said
no, they asked again" history survives.

Surfaces: seller portal (Shipments row action + the detail page's own banner),
seller app 2.3.0, admin `/admin/cancellations` + a banner on the shipment page,
staff app 1.3.0 (Work hub → Cancels, badge on the dashboard).

### 3. The label waits for the carrier's waybill

Daraz Express — and every third party like it — will not accept a parcel whose
label does not carry their own waybill number. We cannot invent it: it exists
only once their system issues one, and it reaches us by hand. So `couriers.
requireAwbForLabel` (default **true**) holds the seller's Print button until
platform staff record the AWB against the parcel.

- Staff record it with `POST /v1/admin/shipments/:tn/awb` `{ awb }` —
  permission `shipment.assign_awb`, already there, now reachable from the staff
  app's parcel screen ("Assign AWB" / "Change AWB") and from the manual-booking
  queue ("AWB + done", which closes the task in the same step).
- Seller-side, `label_ready` and `label_pending_reason` come back on the
  shipment list and detail, and `GET .../label` refuses with `AWB_PENDING`
  rather than printing an unscannable label. The gate is enforced on the
  server, not just hidden in the UI.
- Turn it off per carrier — admin → Network → carrier → Edit → "Hold the
  seller's label until their waybill is recorded" — for a carrier that issues
  no waybill of its own (LEOEX Express, when it runs).

### 4. The LEOEX Staff role

`leoex_staff` (GLOBAL scope) — the operations desk. Everything needed to move a
parcel and answer a seller: read orders, push statuses, assign AWBs, decide
cancellations, work returns, pickups and tickets. **Nothing** that touches
money, pricing, carrier credentials or other admins — no settlement, no
adjustment, no wallet, no `pricing_rule.write`, no `admin.manage`, no
`seller.impersonate`, no `system_setting.manage`. Create one at admin → System →
Team, or in the staff app's Team tab.

**After deploying this, run the permission seed** — the role row and the new
`order.cancel_request` permission only exist in code until then:

```bash
cd /root/avc-platform
node --env-file=/www/wwwroot/leoex.lk/apps/api/.env --import tsx apps/api/prisma/seed-permissions.ts
```

## Seller surface = the app, on the web too (2026-09-06)

The seller portal's fifteen-item sidebar was the thing sellers found hardest to
use, and the phone app already had the same jobs behind a five-tab bar. So the
**app bundle is now published to the web** and is the seller's surface on
leoex.lk; the React portal is what is left over.

| Piece | Where |
| --- | --- |
| The bundle, published to `public/app` | `ops/build-app-web.mjs` — runs inside `npm run build` and `npm run build:web` |
| Served at `https://leoex.lk/app/` | `location ^~ /app/` in `extension/leoex.lk/leoex-api.conf`, with its **own CSP** (the app loads the tawk.to chat widget; the React app does not) |
| Sellers land there after sign-in | `apps/web/src/pages/Login.tsx` → `SELLER_HOME` |
| One session across both | `tokens` in `apps/web/src/api.ts` mirrors into the app's keys; `session` in the app's `app.js` mirrors back and reads them as a fallback. The app's own keys are unchanged, so no installed APK is signed out. |
| Way back to the portal | "Bulk booking" in the app's More menu (web only), and `← Back to the app` at the top of the portal's sidebar (`external: true` on a `NavItem`) |

**The web build has its own layout above 1024px** (`WEB_CSS` in
`ops/build-app-web.mjs`): the floating bottom bar is stood up as a 244px
left sidebar, the header spans the top, the service row becomes a grid instead
of a sideways scroller, and the bottom sheet becomes a centred dialog. It is
class-name overrides only — no JavaScript branch and no second markup — so the
phone layout is untouched and the APK never sees any of it. The header needs
`z-index: 60` there: the rail comes later in the document and shares z-index
50, so without it the rail paints over the brand and the branch picker.

The create button carries a `<span data-i18n="New">` in `index.html` that
`app.css` hides (`.bottom a.fab span{display:none}`) — the round fab has no room
for a word, the sidebar does, and keeping the label in the markup is what lets
i18n translate it.

**`app.css` is NOT shared between the seller and customer apps** — only
`art.js`, `premium.css`, `chat.js`, `i18n.js` and `ux.js` are. Copying one
app's `app.css` over the other's destroys it (390 differing lines; done by
accident on 2026-09-06 and restored from the live tree).

The bundle is *copied*, never re-implemented: `apps/seller-android/.../www` is
the single source for both the APK and the web. Edit there, run
`npm run build:app-web`, deploy. `web.js` (a generated one-liner setting
`window.LEOEX_WEB`) is what the app branches on — a **file**, not an inline
script, because the site CSP is `script-src 'self'` and an inline flag would be
silently dropped, leaving every `WEB` check quietly false. On the web the update
wall never shows (this bundle *is* the newest build); the maintenance wall still
does.

Still portal-only on purpose: **bulk CSV booking**, the **customers list**, and
**seller onboarding document upload** — wide-table, file-heavy jobs that are
genuinely better on a keyboard. Everything else a seller does is in the app.

## Reprinting a bill for an order already booked (2026-09-06)

The counter receipt could only be printed on the success screen straight after
booking — and once `/seller/shipments/:tn` started redirecting into the app,
that left no way at all to reprint one on the web. The app now offers it
wherever an existing order is:

* **Orders list** — a `Bill` button on every card, next to `Label`, so a
  customer standing at the counter does not have to be looked up first;
* **Shipment detail** — `Print bill` and `Text bill` alongside `Label`.

Both go through `printReceipt(tn, { reprint: true })`, which adds `?reprint=1`
so the document is stamped **REPRINT — NOT A SECOND PARCEL**. Only the print
offered immediately after booking is a first print. The admin surface already
had `ReceiptActions` on its shipment detail and is unchanged.

The seller app's shipment-detail fixture in
`/root/.leoex/tools/site-shots/mockshot.mjs` still carried the pre-2026-09-01
shape (recipient under `customer`), so every detail screenshot rendered "Could
not load" — fixed to send `recipient` and `customer` separately.

## COD and the delivery charge are two different things (2026-09-06)

The owner's correction, and it was the root of why nobody could read a
statement: **"COD" was being used for the merged figure the rider collects.**

The database always had them apart:

* `orders.codAmountMinor` — the **goods**. The shop's own sale, theirs in full.
* charge lines — the **delivery charge**. Ours, apart from the seller's margin.
* `shipments.codAmountMinor` — what the rider is told to collect: goods **plus**
  the charge, and only when the recipient is the one paying it.

Whether the two arrive together is a fact about *collection*, not about what
the money is. Showing the merged total as "COD" and then deducting the delivery
charge from it reads as though delivery comes out of the shop's sale — it does
not.

`common/parcel-money.ts` (8 tests) states the split once. Every surface reads
it: the shipment detail shows **Goods / Delivery charge / Rider collects
(goods + delivery) / Your margin** as separate rows, and the payout detail
carries `goods_minor` and `delivery_at_door_minor` beside the collected total.
`cod_minor` is unchanged so older APK builds keep working.

The **day book** was the worst of it — it reported the merged figure as "COD
asked for", which a shop cannot check against its own sales. It now reads as
two panels:

* **Parcels you booked** — *Your sales* (goods, all theirs), *Delivery charges*
  ("a separate charge, not part of your sales"), *Your margin inside them*
* **Riders collect at the door** — sales + delivery the receiver pays, adding
  to the total, shown as an addition rather than one merged number

The printed roll matches the screen.

## The delivery companies' side of the book (2026-09-07)

The platform owns no vans. Every parcel moves on a partner's network, so half
of what the business earns and everything it owes is a fact about those
partners — and that half of the book was missing.

**What was actually broken.** Freight was credited to `CARRIER_PAYABLE` on
every delivery and *nothing in the codebase ever debited it*. There was no
payment recipe, no payment record, and no endpoint: the liability could only
grow. Live at the time of the fix it stood at Rs 670.00 for LEOEX Express and
Rs 375.00 for DEX, neither of which any screen could close. Meanwhile the
"carrier settlements" page derived its own figures from charge lines instead
of the ledger, so it and the balance check could never agree.

Three further holes came out of the same gap:

* **A returned parcel's outbound freight went nowhere.** The carrier flew it
  and bills us regardless, but neither delivery recipe runs for a parcel that
  was never delivered, so the cost existed only as a charge line. The old
  carrier-settlements screen counted it; the ledger did not.
* **Returned and failed parcels never reached a seller statement.** The
  settlement query required `deliveredAt`, so a return fee was charged on the
  seller's balance and then never collected on any statement — and because an
  unsettled parcel stays in the shop's "open" set, its delivery charge went on
  consuming their credit limit for good.
* **A carrier that deducts freight before remitting imported as a dispute
  every time.** The cash is short by exactly the freight; without somewhere to
  book that, the whole gap landed in `COD_VARIANCE`.

### What was added

**Ledger recipes** (`modules/ledger/ledger.ts`)

* `postCarrierPayment` — debits `CARRIER_PAYABLE` and credits, by method,
  `PLATFORM_CASH` (transfer/cash/cheque), `CARRIER_COD_RECEIVABLE`
  (`NETTED_OFF_COD` — they kept it out of our money they were holding, so no
  cash moves) or `PLATFORM_REVENUE` (`WRITE_OFF` — a liability that disappears
  is a gain).
* `postUndeliveredLeg` — the outbound freight on a returned or failed parcel,
  posted under `outbound-<shipmentId>`. The carrier is credited whatever we
  decide; `returns.outboundLegBilling` decides who is debited.
* `postRemittance` now takes `freightNettedMinor`, booked as a debit on the
  carrier's payable rather than as a shortfall.
* `carrierPayable(txns, courierId, currency)` reads the balance back.

**`returns.outboundLegBilling`** (system setting, `modules/settlement/return-policy.ts`)

| Value | Seller owes | Platform |
|---|---|---|
| `FREIGHT_ONLY` *(default)* | what the carrier charged | takes no margin on a delivery that did not happen |
| `FULL` | the whole delivery charge | keeps its margin and fees |
| `NONE` | nothing | absorbs the freight as `CARRIER_EXPENSE` |

Read in **three** places that must agree — the ledger posting on the return,
the seller's statement, and the derived seller balance. If they ever disagree
the seller's balance stops tying to the ledger and the balance check says so.
A carrier-at-fault return is always `NONE`, whatever the setting says. An
unrecognised value falls back to `FREIGHT_ONLY`, never to `NONE`: "nobody
pays" is how a carrier's bill quietly leaves the books.

**`carrier_payments` table + `CarrierPaymentMethod` enum.** One row per
payment, one ledger transaction per row, `@@unique([courierId, reference])` so
the same invoice cannot be paid twice. A payment larger than what we owe is
refused with the number rather than posted — an over-payment leaves a debit
balance on a liability account that nobody reads as an error later.

**`couriers.remitsNetOfFreight` / `couriers.billingDay`.** When a carrier is
flagged as netting, the remittance importer compares each line against *that
parcel's* collection less *that parcel's* freight, and the total kept back is
computed from the matched rows rather than typed in. A carrier deducting more
than they quoted therefore still shows up as the variance it is.

**Settlement now settles finished parcels, not only delivered ones.**
`EligibleShipment.closedAt`; the statement query also matches `RETURNED` /
`FAILED`. On such a parcel the shop is credited no margin and no COD, and the
deduction line reads "Outbound freight (not delivered)". Cancelled parcels stay
out — their charge lines are reversed, so there is nothing to settle.

### Endpoints

| Route | Permission | What it answers |
|---|---|---|
| `GET /v1/admin/carrier-settlements` | `carrier_settlement.read` | Every company: freight owed, our COD they hold, paid to date, net position, oldest unremitted. **From the ledger.** |
| `GET /v1/admin/carriers/:id/statement` | `carrier_settlement.read` | One company: volume, P&L, open position, payments, remittances |
| `GET /v1/admin/finance/carrier-profit` | `carrier_settlement.read` | Profit per company, margin %, profit per parcel |
| `GET/POST /v1/admin/carrier-payments` | `carrier_settlement.read` / `.pay` | Record and list what we have paid |
| `GET /v1/admin/carrier-readiness` | `courier.read` | Whether each added company can actually ship |

The two balances are deliberately **not netted into one number**: a company
sitting on a large pile of our COD while its freight bill is small looks
comfortable as a single figure and is not.

`carrier-readiness` is the setup check that did not exist — a partner can be
added, appear in every list, and still be incapable of carrying anything. It
flags a default carrier that is disabled, an active carrier still pointed at
sandbox, no active service, no zone coverage, no serviceable lane, no rate row,
missing credentials or booking endpoint for the current environment, no status
map, and unmapped events. Each finding names what it stops and how to fix it.

### Balance-check additions

`undelivered_freight_posted` (repairable), `carrier_payments_posted`,
`carrier_payable_not_negative`, and `carrier_cod_not_aged` (warning, 14 days).
The seller-balance identity now counts only parcels **still in flight** as
exposure — a returned parcel is posted now, so counting it as exposure too
would subtract it twice.

## Staff roles and the finance key (2026-09-07)

There was exactly one staff role, `leoex_staff`, and it could see no money at
all — while `report.view` was doing two jobs at once, so giving an operations
lead their delivery reports handed over the platform's revenue, every margin
and every seller's balance with them.

**`finance.view`** is now the money-screen key: revenue, profit, seller money,
transactions, refunds, adjustments, balance check. `report.view` keeps the
delivery reports. `carrier_settlement.read` / `.pay` are separate again,
because paying a delivery company is a different counterparty, a different desk
and a different kind of mistake from paying a seller.

Four new seeded desks (all `GLOBAL` scope):

| Role | For | Deliberately **not** granted |
|---|---|---|
| `finance_officer` | The books: every money screen, seller payouts, paying the delivery companies | `settlement.approve`, `adjustment.approve` — the desk that prepares a payment must not release it |
| `cash_officer` | Reconciling what the companies remit; deciding a disputed COD | anything that pays anyone |
| `network_manager` | Carriers, rates, health and per-partner P&L | `finance.view` — that is the whole company's books, not this partner's |
| `support_agent` | Answering sellers and recipients | `report.view` — it carries delivery volumes per seller |

`leoex_staff` keeps `report.view` and does **not** get `finance.view`.
`limited_admin` gets both plus `carrier_settlement.*`.

**Custom roles.** `POST /v1/admin/roles` (`permission.grant`, so Super Admin
only) creates a desk of your own, optionally copying an existing role's grants
as a starting point. Restricted permissions are stripped there as well as in
the guard, so a new role can never start life more powerful than its author.
The admin-user form's role dropdown is now driven by the roles table rather
than a hard-coded list of three — a role nobody can be assigned to is not a
role.

### Applying it

```
! cd /www/wwwroot/leoex.lk/apps/api && export $(grep MIGRATE_DATABASE_URL /root/.leoex/migrate.env | sed 's/MIGRATE_DATABASE_URL=/DATABASE_URL=/') && npx prisma migrate deploy && systemctl restart leoex-api
node --env-file=/www/wwwroot/leoex.lk/apps/api/.env --import tsx apps/api/prisma/seed-permissions.ts
node --env-file=/www/wwwroot/leoex.lk/apps/api/.env --import tsx apps/api/prisma/seed-carrier-finance.ts
node --env-file=/www/wwwroot/leoex.lk/apps/api/.env --import tsx apps/api/prisma/seed-dex.ts
```

Every seed after the first fails with `couriers.remitsNetOfFreight does not
exist` until the migration has run — the generated Prisma client selects the
new columns on every query, so the order above is not a preference.

The migration is purely additive (one enum, two columns, one table), so it can
run against live traffic; the API must not be restarted before it, because the
new code reads `carrier_payments` and `couriers."remitsNetOfFreight"`.

## The staff console on the web (2026-09-07)

"Make the panel look like the app" has a better answer than restyling the
panel: **serve the app**. Both mobile apps are framework-free hash-routed SPAs
talking to the same API over the same origin, so the app on the web is a copy
of its assets — not a second implementation that drifts. The seller app has
been served at `/app` this way for a while; the staff console now joins it at
**`/staff`**.

```
node ops/build-app-web.mjs           # both
node ops/build-app-web.mjs staff     # one
```

`ops/build-seller-web.mjs` is gone, replaced by `ops/build-app-web.mjs` with
an `APPS` table. Two scripts that were 95% identical would have rotted in
whichever copy nobody was editing; `route` in that table is both the URL and
the output directory, so a hand-written link has exactly one thing to match.
`npm run build` and `build:web` call it (`build:app-web`).

What the script adds that a WebView does not need:

* **`web.js`** — sets `window.LEOEX_WEB = 1` before anything else runs. A
  separate file, not an inline script: the site's CSP is `script-src 'self'`
  with no `unsafe-inline`, so an inline flag would be silently dropped and
  every `WEB` check would quietly read false.
* **`web.css`** — the desktop layout. Above 1024px the floating bottom bar is
  stood up as a 244px sidebar, the header spans the top, sheets become dialogs
  and the service row becomes a grid. A phone app centred in a 1600px browser
  reads as a mistake. **Injected after every other stylesheet**, not after
  `premium.css`: the staff app adds `staff.css` on top, and injecting in the
  middle let it override the web layout so the sidebar silently reverted to a
  floating phone bar.
* **manifest + icons** so it installs, and `noindex` because a signed-out
  visitor sees a login form.

**The update wall is suppressed on the web** (`ux.js`, guarded on
`LEOEX_WEB`). Served from the site this bundle *is* the newest build, and the
newest APK's version number says nothing about it. Maintenance mode still
applies — that is the platform being down, not the client being old. The
staff app was missing this guard and would have nagged web users to install an
APK; the seller app already had it.

The two surfaces now link to each other: the panel's Overview group has
**Staff console (app view)** → `/staff/#/home`, and the app's More screen has
**Full admin panel** → `/admin` for the wide screens (pricing, carriers,
finance, analytics) that a phone layout is the wrong shape for.

## UI audit, 25 pages × desktop + phone (2026-09-07)

Every admin page was rendered signed-in at 1440px and on a Pixel 7 with
`adminshot.mjs`, and the findings fixed. Desktop was already in good shape;
the phone was where the damage was. What was wrong and what changed:

| Found | Where | Fix |
|---|---|---|
| Row action buttons at 60% opacity until hover — "Booked", "Suspend", "Reset password" read as disabled | every table with actions (desktop) | `.row-actions{opacity:1}` — a back office is not a mystery-meat UI |
| Horizontal overflow to 630px | Live operations, phone | `.grid.g2` forced to two columns put the map and the list side by side in 412px; `g2` is now one column, only stat grids (`g3`/`g4`/`g4x`) stay two-up |
| Horizontal overflow to 570px | Roles & permissions, phone | inline `gridTemplateColumns` outranks the stylesheet; `.grid[style*="grid-template-columns"]{1fr !important}` — the one place `!important` is earned |
| Every stat card stacked one per row, ~200px tall each | all stat grids on a Pixel-width phone | the `≤430px` rule collapsed `g3/g4` to one column; two 170px tiles fit in 380px, so only `g2` drops now; stat padding and figure size reduced on phone |
| Rate matrix restacked into meaningless right-floating cells | Rate matrix, International rates, phone | `.tablewrap.keep-table` opts a table out of the card-stack and scrolls it sideways instead — a matrix is a grid of numbers and only makes sense as one |
| Page description paragraphs pushing content a screen down | Rate matrix, Roles, Settings, phone | `.topbar .desc` clamps to three lines below 760px |

Not changed, deliberately: the desktop tables, the sidebar, the stat tiles and
the detail pages — all read cleanly at 1440px and nothing in the audit argued
for touching them.

## The professional theme (2026-09-07)

The panel went through three looks in one day and settled on the third:

1. The app's "Depth" tokens layered over the old sidebar — *rejected*: same
   structure, different paint.
2. The app's own chrome — five tabs, menu screens, card lists — *rejected by
   the owner*: an operator wants "Manual queue", "Pickup requests" and
   "Failed deliveries" as three lines to click, not one tab and two taps.
3. **The grouped sidebar with every screen in it, restyled as a white,
   professional back office.** This is what is live.

`apps/web/src/pro.css`, loaded after `styles.css`. Tokens: near-white canvas
`#F7F8FA`, white surfaces separated by `#E5E7EB` hairlines rather than
shadows, ink `#0F172A`, one accent blue `#2563EB` used sparingly, muted status
colours, Inter, 8–12px radii. **The sidebar is white**, not dark — the product
and its chrome are separated by a hairline, the way every serious dashboard
does it. Shadows exist only for things that float (modals, toasts). Tables
are set at 13.5px with a quiet grey header row.

Kept from the rejected passes, because they were right regardless of theme:

* **Tables restack as cards below 760px** via `data-label` on each cell
  (`DataPage` sets it from the column header; the hand-rolled Shipments and
  Manual-queue tables carry it inline). The sidebar becomes a drawer behind a
  menu button below 900px.
* `DataPage` keeps `layout="cards"` and `Column.role` as opt-ins, but the
  **default is `table`** again: a dispatcher scans a column of forty
  destinations faster than forty cards.
* The pine-green token *names* stay (`--pine` is the accent blue); renaming
  would touch every page for no visual gain.

`Shell.tsx` is the grouped-sidebar shell (rail-collapse, ⌘K palette) with a
mobile drawer added. The tab-bar shell and `MenuScreen` are gone.

**Verify with a render, not by reading CSS.** The first deploy of this theme
was broken on every desktop: the drawer backdrop `div` had no desktop styles,
so it became the first grid item of `.shell`, took the sidebar's column and
pushed the sidebar into the content area. `styles.css` also gives every
`table` a 600px `min-width`, which made the phone card-stack overflow. Both
were invisible from the source and obvious from a screenshot —
`/root/.leoex/tools/site-shots/adminshot.mjs` signs in and shoots desktop +
Pixel 7, flagging horizontal overflow. Run it before and after any panel
CSS change.

## Three numbers, not one signed balance (2026-09-06)

The first cut of the seller money screen led with the raw account balance and
called a negative one "You are holding our money". **That was wrong and it
shipped.** Magnum Xpress had Rs 1,657.50 in the drawer and was told they were
holding Rs 8,700.30 of ours; the other Rs 7,042.80 was delivery charges on 12
parcels still in transit that recipients had not paid anyone yet.

The balance is doing three jobs and they are now reported separately:

| Figure | Means | Used for |
| --- | --- | --- |
| `in_your_till_minor` | Counter cash — sender-paid charges physically in the drawer | What a shop hands back. The headline. |
| `charges_in_transit_minor` | Charges on parcels still moving | Nobody has paid it. Shown, never called cash. |
| `credit_used_minor` | Both together | The credit limit, which is exposure by design |

**The books do balance**, and there is an identity that proves it, holding
exactly for every seller on the live data:

> derived balance = ledger `SELLER_PAYABLE` − exposure on undelivered parcels

The ledger trial balance is clean (Rs 13,975 both sides). `checkCredit`'s rule
of counting the whole delivery charge on every open parcel is right *for a
credit limit* — it just is not "cash you are holding", and the difference is
the whole reason the screens read as though nothing added up.

That identity is now a **reconciliation check**
(`seller_balance_ties_to_ledger` in `/v1/admin/finance/reconciliation`): for
every seller it asserts

```
derived balance === ledger SELLER_PAYABLE − exposure on undelivered parcels
```

and names the shop and the gap when it fails. The two numbers are *supposed*
to differ — one is realised, the other is exposure — so the check is not that
they are equal but that the difference is exactly what it should be. Without
it, a drift between the books and the screens would first be noticed by a
seller arguing about a payout.

## Seller finance — the account runs both ways (2026-09-06)

The finance section assumed money only ever flowed **out**, to sellers. It does
not. When a sender pays the delivery charge at the counter the shop takes the
whole charge in notes: their own margin is theirs, and **the rest is the
platform's, sitting in their till**. A shop whose parcels are all sender-paid
never appeared on a payout report at all — which is exactly the money nobody
was watching.

The state when this was built says the rest: **0 settlements had ever been
run**, 0 collections recorded, while Rs 13,975 of remitted COD was owed to
sellers and Rs 2,147.50 of platform cash sat in sellers' tills. The machinery
existed; nothing drove it.

| Piece | Where |
| --- | --- |
| Payout calendar from `settlementCycle` + `settlementDay` (which nothing had ever read) | `modules/settlement/cycle.ts`, 18 tests |
| Statement building, extracted so a **preview and a run are the same code** | `modules/settlement/statement.service.ts` |
| Cash back *from* a seller | `modules/settlement/collections.ts` |
| Two-way position per seller | `GET /v1/admin/finance/seller-money` |
| The weekly run, every seller at once | `GET /v1/admin/settlements/due` + `POST /v1/admin/settlements/run-cycle` |
| Recording cash received | `POST /v1/admin/sellers/:id/collections` |
| The seller's own picture | `GET /v1/seller/payout` → `#/money` in the app |
| **Why a payout is that amount**, parcel by parcel | `modules/settlement/payout-detail.ts` (8 tests) → `GET /v1/admin/sellers/:id/payout-detail` and `GET /v1/seller/payout/detail` |
| Admin screens | `/admin/seller-money`, `/admin/payout-run`, `/admin/payout-run/:sellerId` |

**A collection is an approved CREDIT adjustment** under reason code
`SELLER_REMITTANCE`, not a new table. Adjustments already reach both the
derived balance and the next statement, already carry approval, and are already
audited; a parallel table would have to be taught all three and would become a
second set of books that could disagree with the first.

**The seller screen leads with the direction in words** — "You are holding our
money" or "We owe you" — because either side can be the larger one and a signed
number leaves the shop to work out which. `#/money` replaces having to add up
the till, COD and statements screens by hand.

**The itemisation is derived from the statement, never re-queried.**
`buildStatement` emits one line per amount — which is what a settlement *is*,
so every figure traces to a parcel and a reason — but nobody checks a payout
that way. `payoutDetail()` regroups the same lines into one row per parcel with
its COD, margin, charge and fees broken out, so a detail view can never show a
different total from the statement it explains. `StatementLine` now carries
`trackingNumber` explicitly rather than leaving a reader to parse it out of the
description.

Held-back parcels are summarised **by reason** (`2 × Carrier has not remitted
this COD yet · 1 × Not yet delivered`) with the full list one click away. A
payout that looks too small is nearly always a held-back list, and there was
previously no way to find that out short of reading the code. Both surfaces
call the same service, so an operator and a shop asking "why is this Rs 8,825"
get the same answer.

`POST /admin/settlements/run` no longer builds statements itself; it calls
`StatementService.preview` and writes what comes back. There is one
implementation of the arithmetic, so what an approver sees is what is written.
Its overlap check now comes from the same preview rather than a second query.

## Day book — what the shop took today (2026-09-06)

`GET /v1/seller/day-book?from=&to=&branch_id=` → `apps/api/src/modules/seller/day-book.ts`
(pure builder + 11 tests), gated on `report.view`, so a counter clerk does not
see the takings and a branch manager sees only their branch. Range capped at 92
days. UI: `#/daybook` in the app (phone and web), reachable from the home tiles
and More → Money.

**Two clocks, never added together.** `booked` is keyed on when the parcel was
handed over the counter — parcels, delivery charges, seller margin, counter
cash. `delivered` is keyed on when it was actually delivered — COD collected.
Folding them into one figure would move a day's takings every time a carrier ran
late. Days, branches and staff each carry both; branch and staff attribution
follows the **booking**, because the counter that took the parcel earned it.

Buckets are **Colombo calendar days** (`colomboDayKey` / `colomboDays` /
`colomboRange` in `common/dates.ts`). Sri Lanka is UTC+05:30, so bucketing on
the UTC date puts everything booked before 05:30 local into yesterday — the
busiest part of a morning counter. `/v1/admin/analytics/shipments` had exactly
that bug and now uses the same helpers.

## Settlement carry-forward — a cash bug that was live (2026-09-06)

`buildStatement` has always computed `carryForwardOut`: a statement that nets
negative (more return fees and charges than cash collected) pays zero and
carries the shortfall to the next cycle, rather than clawing money back. The
`settlements.carryForwardMinor` column existed for it and the builder had tests
for it — **but `POST /v1/admin/settlements/run` passed `carryForwardIn: 0` and
never persisted `carryForwardOut`.** Every shortfall was computed, displayed,
and then silently forgiven. The platform lost that money permanently, once per
negative statement.

Fixed in `admin-write.controller.ts`:

* `carryForwardIn` reads the newest **non-FAILED** settlement's
  `carryForwardMinor` (FAILED is excluded — its period is released for a re-run
  and its carry-forward would otherwise be counted twice);
* the created statement stores `carryForwardMinor: statement.carryForwardOut.minor`;
* the run response returns `carry_forward_in_minor` / `carry_forward_out_minor`.

It is also now **visible**, because a seller seeing a zero payout with no
explanation is the same problem in a different place: `carry_forward_minor` on
`GET /v1/seller/settlements` and `/settlements/:id`, a warning note on the
portal statement, and a line on the app's statement screen.

And it is a **real debt**, so it belongs in the balance the credit limit reads:
`sellerAccount` takes a `carryForward` input (`modules/ledger/seller-account.ts`,
3 new tests) sourced from that same newest live settlement. Without it the debt
existed on the statement and nowhere else — the parcels behind it have already
left the open set, so the balance read zero while the seller genuinely owed.

## Public tracking page on a phone, and what a customer is told (2026-09-06)

**The tracking page had no mobile breakpoint at all** — and it is reached from
an SMS, so nearly every visit is a phone. Six 88px stepper stages in a 272px
column left the stage track scrolling sideways *inside* the card, with
"Delivered" off the edge of something that did not look scrollable. Added a
`max-width:560px` block in `apps/web/src/styles.css`: the stepper stands up
vertically (the same shape as the event timeline below it), the search form
stacks, and `.kv` goes to one column. The input stays at 16px deliberately —
below that iOS Safari zooms in on focus and will not zoom back out.

**The wordmark was invisible on it.** `marketing.css` sets `.logo .word b{color:#fff}`
and `.logo .word b em{background:var(--brand);background-clip:text;color:transparent}`
as **global** rules, but `--brand` is defined on `.site` only. On the light
tracking header that made "LEO" white-on-white and "EX" transparent over
nothing: the brand simply was not there. Both now default to ink/solid gold and
the dark treatment is scoped to `.site`, `.nav-top` and `.foot`. Check any new
global rule in `marketing.css` against `/track` — that file is loaded
everywhere, not just on the marketing site.

**The carrier no longer leaks onto customer documents.**
`couriers.discloseToCustomer` (Admin → Network, "Name this carrier to
customers") already gated the carrier's *name* on the public tracking page, the
receipt and SMS — but not the **service** name, and a real rate card names
services after the carrier: "DEX Standard" says Daraz Express as plainly as
"Daraz Express" does. `modules/labels/carrier-disclosure.ts` (5 tests) now
decides both together, and the receipt goes through it. DEX's flag was seeded
`true`; it is now `false` in `prisma/seed-dex.ts` and in the live database, so
customer-facing surfaces say "Standard Delivery" and nothing else. Flip the
checkbox in Admin → Network to opt a carrier back in.

## Sri Lanka delivery locations — full list (added 2026-08-30)

`cities` now holds every Sri Lanka delivery location: **2,148 towns / post-office
areas across all 25 districts**, each with postcode (`postalPrefix`), coordinates
and a platform zone (Z1–Z4 by district; Ampara, previously unzoned, is in Z4).
Data: `apps/api/prisma/data/lk-cities.json` (from the public
madurapa/sri-lanka-provinces-districts-cities dataset = Sri Lanka Post postcode
list, de-duplicated). Loader: `apps/api/prisma/seed-cities-lk.ts` — idempotent,
keeps existing ids, fills postcode/coords/zone only where empty, never overrides
an admin's zone choice, and links every city to the Z1–Z4 courier zones of every
carrier that has them (LEOEX Express + DEX today), so all towns quote immediately.

```
cd apps/api && node --env-file=<live .env> --import tsx prisma/seed-cities-lk.ts
```

Run on live 2026-08-30: 2,067 created, 81 matched, 4,140 carrier-zone links.
Pickers: `GET /v1/public/cities` cap raised 2000 → 5000 (public, cached 1 h);
admin `geo/cities` 500 → 3000; the web order form and seller registration use
the type-ahead `components/CityPicker.tsx` (input + datalist, "Town — District")
instead of a 2,000-option `<select>`; the seller app (2.1.2) refreshes its cached
city list daily (it used to cache it forever). Duplicate town names in different
districts are distinct rows — the district suffix tells them apart.

## Daraz Express (DEX) / API carriers (added 2026-08-29)

The carrier gateway now has a runtime: `CarrierGatewayService` books shipments
on API carriers right after order confirmation (and retries from a 60 s sync
loop, falling back to a manual booking task after 5 failed attempts), turns
stored carrier events into shipment status changes, and polls tracking every
10 minutes for carriers with a TRACK endpoint. `CARRIER_SYNC_INTERVAL_MS=0`
in `apps/api/.env` disables the loop.

`adapters/lazop.adapter.ts` speaks the Lazada Open Platform protocol that
DEX is reached through: `app_key`, `timestamp`, `sign_method=sha256`, `sign` =
HMAC-SHA256(app_secret, path + every parameter sorted by name), each business
parameter a form field with objects JSON-encoded. For a generic carrier the
paths and field maps are configuration (`courier_endpoints.requestMap` /
`responseMap`), edited on the carrier's API tab. For DEX the contract is known
and lives in code — see below.

### The EPIS contract (wired 2026-09-07)

The endpoint paths are no longer placeholders. DEX's partner API is the
**Logistics API** published on the Daraz Open Platform
(`open.daraz.com/doc/api.htm`, category *Logistics API*), and
`adapters/dex-epis.adapter.ts` speaks it directly:

| Ours | EPIS call | What it is |
|---|---|---|
| `CREATE_SHIPMENT` | `POST /logistics/epis/packages/consign` | creates **and consigns** in one call — this is what issues the waybill. `POST /logistics/epis/packages` alone creates a package with no tracking number, which is not what a booking wants. |
| `PICKUP` | `POST /logistics/epis/packages/rts` | "ready to ship". EPIS has no slot-booking call; marking a consigned parcel ready is what puts it on a collection run, so that is what a pickup request means. Per parcel. |
| `LABEL` | `GET /logistics/epis/packages/awb` | returns a **URL with a five-minute TTL**, not the file, so the adapter downloads it immediately. `type` is `pdf` or `zpl`. |
| `TRACK` | `GET /logistics/epis/packages/history` | the status timeline by tracking number. |
| `CANCEL` | `POST /logistics/epis/packages/cancel` | before it moves. |
| `RETURN` | `POST /logistics/epis/packages/reattempt` | after a failed delivery, `feedbackType` is `RETURN` or `REATTEMPT` — the same two choices our failed-delivery desk offers. |

Why this is code and not a field map: an EPIS package is a nested document —
an item list, an origin and a destination contact each with their own address
and geolocation, a payment block and a package dim-weight. `requestMap` writes
dotted paths from a flat canonical shape and cannot build a variable-length
`items[]`, so expressing this as admin-edited JSON would be a puzzle nobody
could maintain. The generic `LazopAdapter` still handles every other
Lazada-protocol carrier; `adapters/registry.ts` decides which class a slug
gets, so the gateway never branches on a carrier's name.

Things the contract forces, each of which was a bug waiting to happen:

* **A 200 is not a success.** EPIS answers HTTP 200 with the platform code
  `"0"` and then reports the refusal inside the body as `success: false` +
  `errors[]`. `businessOutcome()` overrides the transport verdict, so a
  rejected booking is logged as a failure and quotes the field EPIS objected
  to — without it the api-log would claim a parcel was booked that never was.
* **`retryable` is DEX's, not ours.** When the body carries it, it beats our
  own classifier: DEX knows whether it failed on your data or on its capacity.
* **`externalOrderId` is our tracking number.** DEX de-duplicates on it — the
  first request wins and every repeat returns the same package — which is what
  makes a timed-out booking safe to retry.
* **`packageCode` is required by every post-booking call** (label, cancel,
  reattempt) and is *not* the tracking number. Rather than add a column that
  could drift, it is resolved from the tracking number through `history` and
  memoised per request, so a label costs one extra read.
* **`dimWeight` is mandatory.** A counter booking often has no measurements,
  so the adapter falls back to an ordinary small-box size; DEX re-measures at
  the hub and bills on what it finds.
* **Phones go out in local form** (`0771234567`, not `+94771234567`) — a rider
  has to be able to dial it.
* **`undeliverableOption` is `RETURN`**, never `SCRAP`: it is the seller's
  stock and their decision.
* **EPIS reports a shipping fee, never COD collected**, so `reportCod()`
  returns null and cash reconciliation stays on DEX's remittance file.

### Who LEOEX is to DEX — the onboarding values (2026-09-07)

DEX asks for six values at onboarding. They are not cosmetic: every booking
repeats them, and a `shipper` block that disagrees with what DEX registered is
attributed to nobody.

| DEX asks for | Ours | Where it lives |
|---|---|---|
| `appKey` | `505866` | Daraz app console |
| `partnerName` | `LEOEX Courier` | `carriers.dex.partnerName` |
| `platformName` | `LEOEXLK` *(proposed 2026-09-23 — DEX asked for three distinct values)* | `carriers.dex.platformName` |
| `externalSellerId` | `LEOEX001` | `carriers.dex.externalSellerId` |
| `warehouseName` | `<shop> — <branch>` | derived, `warehouseNameFor()` |
| `externalWarehouseCode` | `LEOEX-B<branchId>` | derived, `warehouseCodeFor()` |

The shape of the relationship matters and is easy to get wrong: **to DEX,
LEOEX is one shipper with many collection points.** Not one shipper per shop —
that would need DEX to onboard every merchant we sign, which is the opposite
of aggregation. So `externalSellerId` is a single platform-wide value, and our
**branches are their warehouses**. That is also why they asked for new branches
to be sent over: a parcel naming a warehouse code they do not hold is refused.

`platformName` is documented as *"Value given by Daraz"* — propose one, use
whatever they confirm, and change the setting rather than the code.

Warehouse codes are **derived, never chosen**: a branch's own `code` is only
unique per seller (every shop's main branch is `MAIN`) while the carrier has a
single namespace across all of LEOEX. `LEOEX-B<branchId>` is unique and
survives a rename or a move.

**Registering a branch** — `POST /logistics/epis/customers/warehouses`, wired
as `DexEpisAdapter.upsertWarehouse()`:

* `GET /v1/admin/carriers/:id/warehouses` — every active branch and whether
  DEX holds it. On the carrier's API tab as "Collection points".
* `POST /v1/admin/carriers/:id/warehouses/sync` — sends them, each branch
  attempted on its own so one bad address does not stop the rest. Failures are
  stored per branch, so the screen says which and why.
* `carrier_warehouses` records the code, the sync state, and
  **`carrierAddressId`** — Daraz's own last-level address id, which their API
  wants and which we cannot invent. We send free text; whatever they resolve
  it to comes back in `data.convertedAddress.id` and is stored for next time.

A parcel names its collection point only once that branch is registered
(`syncedAt` set). Unregistered, the booking omits the warehouse and goes out
against the shipper's default pickup address — the lesser of two failures, and
visible on the same screen.

**Still needed from DEX**, and none of it is guessable:

1. the **Logistics API permission group** on app 505866 (see below);
2. confirmation of `platformName`;
3. the usable **`solutionCodes`** — the warehouse call requires a list and
   their docs say "contact our support for usable values"
   (`carriers.dex.solutionCodes`, comma-separated, empty until they answer);
4. whether warehouse `address.id` (their last-level address id) is mandatory
   up front, or whether they convert our free-text address on first call.

### The DEX customer account — CRM ID and the link (2026-09-29)

DEX gave us our customer account number in their own CRM: **`L1000002TR`**
(`carriers.dex.crmId`). **No EPIS call has a field for it** — checked against
every Logistics API parameter tree on open.daraz.com. It is the account on
*their* side that parcels are billed and collected under, and what their
support asks for. EPIS knows us as `externalSellerId` + `platformName`, so the
two have to be tied together:

* `POST /logistics/epis/customers/external_relationships_bundle`
  (*CreateCustomerAccountRelationshipByOTP*) — `externalSellerId`,
  `platformName`, and `otp`, documented as the *"bundle code generated in the
  Logistics Website"*: a one-time code made while signed in to the CRM account.
  Wired as `DexEpisAdapter.linkAccount()`.
* `GET /v1/admin/carriers/:id/account-link` — CRM id, the identity we send, and
  what DEX answered last. `POST` the same path with `{ otp }` to link
  (`courier_credential.write`). On the carrier's API tab as **Carrier account**.
* The last answer is kept in `carriers.dex.accountLink` (with DEX's trace id),
  because `courier_api_logs.operation` is an enum with no value for this call.
  The bundle code is never logged or audited.

If DEX link the account from their side instead, nothing here has to be run —
give them `externalSellerId`, `platformName` and app key `505866` next to the
CRM id.

**State on 2026-09-29:** every EPIS call is still refused *before* it reaches
DEX, by the Open Platform gateway: `{"type":"ISV","code":"InsufficientPermission",
"message":"App does not have permission to access this api"}` — 0 successes,
~150 refusals a day, and the carrier's breaker is OPEN. That is the missing
**Logistics API permission group** on app 505866, not the link and not our
data: a test booking cannot get further than this until Daraz grants it.
The read that shows it:

```sql
select operation, success, "errorCode", left("errorMessage",80), count(*), max(at)
from courier_api_logs where at > now() - interval '2 days' group by 1,2,3,4 order by 6 desc;
```

### Webhooks — the Message Service (2026-09-07)

Daraz pushes status changes from its **Message Service** (console →
*Webhooks*). Wired and tested end to end against the real algorithm.

**Callback URL to register:** `https://leoex.lk/hooks/courier/daraz-express`

**Signature.** `Authorization` header = lower-case hex
`HMAC-SHA256(appKey + rawBody, appSecret)`. Note it is the *app key
concatenated with the raw body*, not a timestamp scheme — the generic verifier
now takes an `{app_key}` token in `payloadTemplate`, and `useAppCredentials:
true` on the TRACK endpoint's `headers.webhook` tells it to read the key and
secret from the carrier's stored credentials rather than repeating them in a
JSON column where they would drift. `{body}` is substituted last so a payload
containing the literal text `{app_key}` cannot rewrite the signed string.

**Payload.** Not a waybill event — the parcel is a fulfilment package, one
level down, and the timestamp is in **seconds**:

```json
{ "seller_id": "…", "message_type": 14, "timestamp": 1627441249, "site": "daraz_lk",
  "data": { "trade_order_id": "…", "fulfillment_package_id": "FP0187…",
            "status": "DELIVERED", "status_update_time": 1627440482 } }
```

EPIS's own calls use milliseconds, so `unixToDate()` scales by magnitude —
read a seconds value as milliseconds and every event lands in 1970 and no
parcel moves. `extractAwb` reaches into `data` for
`fulfillment_package_id` / `packageCode`, and `parseWebhook` prefers the
Message Service reader over the history-envelope one when the envelope cannot
name a parcel.

**Acknowledgement.** The endpoint now answers **200** rather than 202: Daraz
documents a 200 within **500 ms**, and retries anything else every 30 minutes
up to 12 times. No carrier distinguishes the two, so the stricter reading is
free. Mapping still runs after the response is on the wire.

Verified against production: an unsigned push is stored `SIGNATURE_FAILED`
with no parcel id; a correctly signed one is stored `signatureOk: true` with
the id lifted out of `data`.

**Connected and verified in production, 2026-09-07 18:38.** Daraz's console
Verify sent this, and **our signature check passed it** — the HMAC
implementation is confirmed correct against Daraz production with the real app
key and secret:

```json
{ "message_type": 0, "seller_id": "9999", "site": "daraz_pk", "timestamp": 1788806312,
  "data": { "trade_order_id": "123456", "trade_order_line_id": "12345",
            "order_status": "This is a test message", "status_update_time": 1788806312 } }
```

Two things that came out of it:

* Order messages call the field **`order_status`**, fulfilment messages
  `status`. Both are read now. `trade_order_id` is deliberately *not* accepted
  as a parcel id — it names a Daraz marketplace order, and matching on it would
  attach a stranger's status to one of ours.
* A carrier's connectivity probe is now classified **`TEST_MESSAGE`** rather
  than `UNPARSEABLE` (`isCarrierTestMessage`, matched on the carrier's literal
  wording, not on its placeholder ids). Left as a parse failure it would sit in
  the unmapped-event inbox for good, and an inbox with a permanent false entry
  is one nobody reads.

**The certificate concern did not materialise.** Daraz's doc requires an OV or
EV certificate and says DV is not accepted; `leoex.lk` serves a **DV**
certificate (Google Trust Services WE1, policy OID `2.23.140.1.2.1`) and Verify
passed anyway. Worth knowing the rule is documented but evidently not enforced
at this step — do not spend money on an OV certificate for this reason alone.
To re-check the level:
```
echo | openssl s_client -connect leoex.lk:443 -servername leoex.lk 2>/dev/null \
  | openssl x509 -noout -text | grep -A1 "Certificate Policies"
```
`2.23.140.1.2.1` DV · `…1.2.2` OV · `…1.1` EV.

**The remaining question:** **the message types on offer are Order
Information, Instant Messaging and
   Fulfillment Information — there is no Logistics topic.** Those are
   *Daraz-marketplace* fulfilment messages, keyed by `trade_order_id`. Whether
   a package LEOEX consigns through EPIS also raises one is **not documented
   and not verified**. Subscribe to Fulfillment Information and read
   `raw_carrier_events`: what actually arrives is the only honest answer, and
   an event whose id matches no parcel is stored as `NO_SHIPMENT` rather than
   discarded, which is exactly the evidence needed.

Until a push is proven to arrive for our own parcels, tracking stays on the
10-minute `history` poll, which does not depend on any of this.

### Seller authorisation — the second key (2026-09-07)

An app key and a correct signature are **not enough**. Everything under
`/logistics/epis/*` is scoped to a Daraz seller, and a signed call without a
seller token comes back as:

```
{"type":"ISV","code":"InsufficientPermission",
 "message":"App does not have permission to access this api"}
```

Note what that message is *not*: `IncompleteSignature` or `InvalidSignature`.
Getting `InsufficientPermission` is proof the app key and the HMAC are being
accepted — the request reached the right API and was refused on authorisation.

Two separate things produce it, and both have to be fixed:

1. **The app must hold the Logistics API permission group.** On the LEOEX app
   (`appkey 505866`, category *Seller Inhouse*) the App Overview → *API
   Permission Group* section lists seven groups, all Active: System Tools,
   Product Management, Order Management, Quality Control, Finance Management,
   Order Fulfillment, Reverse Order Management. **There is no Logistics
   group**, which is precisely why EPIS is refused. Groups that can be
   self-applied appear there as *Inactive* with an **Apply** button
   (App Overview → the group → Apply → business reason → OK). If Logistics
   never appears in that list, it is not offered to this app category and the
   route is commercial — DEX/Daraz have to enable it, most likely against a
   partner category rather than *Seller Inhouse*, because EPIS is a 3PL
   partner API and "Seller Inhouse" describes a merchant running their own
   shop. Nothing on our side can change this.
2. **The merchant must authorise the app** (OAuth 2.0, "code for token").

Worth knowing what the *active* groups do **not** buy us: Order Management and
Order Fulfillment act on orders that originated on the Daraz marketplace. They
cannot hand DEX an arbitrary LEOEX parcel, so they are not a workaround.

The second is now built. `LazopAdapter.authorizeUrl()` +
`/auth/token/create` + `/auth/token/refresh`, with:

| | |
|---|---|
| `GET /v1/admin/carriers/:id/authorisation?redirectUri=…` | state, which seller the token is bound to, both expiry times, and the URL to open |
| `POST /v1/admin/carriers/:id/authorisation` | exchanges the pasted `code` for a token and stores it |

The flow, done once per merchant: open the URL → the merchant signs in at
`https://api.daraz.lk/oauth/authorize` → Daraz redirects to the callback
registered on the app console with `?code=…`. The `redirectUri` must match the
console entry character for character, which is why it is editable rather than
hard-coded; it defaults to this site's own `/callback`.

**`/callback` is a real page** (`pages/site/DarazCallback.tsx`), registered on
the LEOEX app console as `https://leoex.lk/callback`. It reads the code off
the query string and — for a signed-in admin holding
`courier_credential.write` — stores it in one click, using the
`state=courier-<id>` the authorize URL carried to know which carrier it
belongs to. Signed out, it shows the code to copy. This matters because the
code is single-use and lapses in minutes: reading it out of an address bar and
retyping it is exactly when it expires.

**Storage and renewal.** The access token goes in
`courier_credentials.tokenCache` with `tokenExpiresAt`; the refresh token and
the seller's identity go in `extraEnc` as encrypted JSON. `adapterFor()`
renews the access token 30 minutes before it lapses, so the merchant
authorises once rather than every week. A renewal failure is logged and the
old token is still tried — a stale token that might work beats no call.

Daraz issues an access token good for ~7 days and a refresh token good for
~30, so an integration left idle for a month needs a fresh authorisation. The
carrier's API tab says which of those two states it is in.

Traps handled: the token calls are signed with the app credentials **and no
`access_token`** (signing a renewal with the expired token it is renewing
would fail every time); `force_auth=true` is set so a stale browser session
cannot bind the token to the wrong seller; `/oauth/authorize` is at the host
root, not under `/rest`; and `user_info` on create is `country_user_info[0]`
on refresh — the same facts under two names.

```bash
# Store app credentials without them passing through a browser or `ps`:
CARRIER_SLUG=daraz-express CARRIER_APP_KEY=… CARRIER_APP_SECRET=… \
  node --env-file=apps/api/.env --import tsx apps/api/prisma/set-carrier-credentials.ts
```

```bash
# Create/repair the DEX carrier: zones, status map, the real EPIS endpoints,
# a draft rate card, and the merchant integration code.
node --env-file=apps/api/.env --import tsx apps/api/prisma/seed-dex.ts <integration-code>
```

Re-running corrects any endpoint still sitting on an old placeholder path
(`/logistics/order/create` and friends) and leaves anything else alone.

**What is still needed before a parcel books over the wire:** the **app key
and app secret** from the Daraz Open Platform console, on
`/admin/carriers/<id>` → API. The integration code is already stored. Until
the key and secret are there, `canBookByApi` is false and every DEX parcel
goes to the manual queue — which is the intended fallback, not a failure.
Then: Test connection, fill the rate matrix, publish the rate card, switch the
carrier to PRODUCTION.

Admin endpoints: `POST /v1/admin/carriers/:id/test-connection` (now makes one
signed live request), `POST /v1/admin/carriers/sync` (run the loop once),
`POST /v1/admin/shipments/:tn/book` (re-attempt an API booking). Webhooks
land on `/hooks/courier/daraz-express` and are processed immediately.

**Credentials are stored as entered** — the `*Enc` columns are not encrypted
yet. Keep the DB and `.env` file permissions tight until the vault lands.

The DEX adapter's own extras beyond the `CarrierAdapter` contract:
`reattempt(trackingNumber, note, at, ctx)` asks DEX to try the delivery again
(the `REATTEMPT` half of the same call `createReturn` uses). Not wired to the
failed-delivery screen yet — the button there still only decides our own
status.

## International carriers (added 2026-08-29)

A carrier with a service of scope `INTERNATIONAL` is priced by destination
**country** instead of zone: rate rules carry `countryId` (no zone), edited as
a country × weight grid on `/admin/international-rates`
(`GET/PUT /v1/admin/pricing/rate-cards/:id/country-matrix`). Every cell also
shows what the customer pays and what we keep, computed by the engine.

The markup comes from platform margin rules, which can now be pinned to a
carrier and/or a destination country (`margin_rules.courierId/countryId`,
migration `20260829180000_margin_rule_carrier_country`; weights seller 64 ›
carrier 16 › country 4 › plan 1). Fee rules pinned to a carrier now only apply
to that carrier.

Quoting: a destination in another country selects INTERNATIONAL services only
(domestic services never see it), COD is refused, and the country must be
active. Orders accept `destination.countryId + city` instead of `cityId`;
`POST /v1/seller/quotes` takes `destCountryId`. Destination countries:
`npx tsx apps/api/prisma/seed-countries.ts` (57 countries, active), managed on
`/admin/countries`; public list at `GET /v1/public/countries`.

## SMS notifications — fitsms.lk (added 2026-08-29, provider switched 2026-09-17)

`NotificationsService` sends SMS through **fitsms.lk** (`app.fitsms.lk`).
Settings (System settings): `sms.enabled`, `sms.senderId` (**LeoEx** — the
approved sender ID; it was `avc.lk` on text.lk until 2026-09-17),
`sms.endpoint` (`https://app.fitsms.lk/api/v4/sms/send`, POST + Bearer),
`sms.apiToken` (secret; `SMS_API_TOKEN` — or the older `TEXTLK_API_TOKEN` —
in `.env` overrides it). text.lk is still an accepted host, so pointing
`sms.endpoint` back at `/api/http/sms/send` (GET, token as `api_token`) or
`/api/v3/sms/send` (POST + Bearer) works without a deployment; anything
outside `app.fitsms.lk` / `app.text.lk` over https is refused and the default
is used instead, because the token travels with every request.

The v4 reply is `{"status":"success","data":{"ruid":…,"status":"pending"}}` —
`ruid` is stored as the notification's `providerRef` and is what
`GET /api/v4/sms/{ruid}` takes back. A `200` carrying `status:"error"` is
recorded as a failure, not a send.

Templates and the event → audience rules are on `/admin/templates`; every
attempt is a `notifications` row (SENT / FAILED with the gateway's message).

Events wired: `order.created` (customer), `shipment.picked_up`,
`shipment.out_for_delivery`, `shipment.delivery_attempted`,
`shipment.delivered`, `shipment.failed` (customer + seller where a rule
exists), `seller.approved / rejected / suspended` (seller). Test from
System settings → "SMS gateway test" (`POST /v1/admin/notifications/test-sms`).

```bash
npx tsx apps/api/prisma/seed-notifications.ts --token <fitsms-token> --sender LeoEx \
  --endpoint https://app.fitsms.lk/api/v4/sms/send
```

Push (OneSignal, added 2026-08-29): settings `push.enabled`, `push.provider`,
`push.appId` (public, cd95a153-…), `push.apiKey` (secret REST key from
OneSignal → Settings → Keys & IDs; `ONESIGNAL_API_KEY` in `.env` overrides).
Devices are targeted by external id = our user id: the web app calls
`OneSignal.login(user_id)` after sign-in (SDK loaded from
`/v1/public/push-config`; worker at `/OneSignalSDKWorker.js`), and inside the
Android seller shell the web app calls the `Android.pushLogin(userId)`
bridge instead (both shells init the native SDK; rebuild the APKs to pick it
up). PUSH templates/rules live beside the SMS ones on `/admin/templates`;
seller events (booking, pickup, OFD, attempted, delivered, failed, return,
approval) push to every login of the seller. Test: System settings →
"Send a test push to me" (`POST /v1/admin/notifications/test-push`).
Seed: `seed-notifications.ts --onesignal-app <id> --onesignal-key <key>`.

Manual push from Super Admin: `/admin/push` (`POST
/v1/admin/notifications/broadcast`, permission `admin.manage`) — audience
all approved sellers / one seller / staff / one user, optional SMS copy;
history at `GET /v1/admin/notifications/broadcasts`.

Bulk SMS to merchants (added 2026-09-24): `/admin/seller-sms`, menu
Settings → "SMS to merchants", permission `admin.manage` (Super Admin).
Filters: status, district (from the merchant's branch address), joined date
range, parcels (never booked / booked / booked in last N days / nothing in last
N days), search, test shops off by default. The admin unticks anyone, writes one
message with `{business}` / `{owner}`, and the send is queued as `notifications`
rows (`event = admin.seller_sms`, `payload.campaign` = the send's uuid) that
drain in the background, 250 ms apart. Only a word-for-word repeat to the same
number is dropped; two shops on one phone each get their own message. A row is
claimed (`providerRef = 'sending'`) before it goes to the gateway, so "Send the
rest" (`POST /v1/admin/seller-sms/campaigns/:id/resume`) after a restart never
re-sends; rows left on "sending" show as *unknown*. Pure rules + tests:
`modules/notifications/bulk-sms.ts`. Endpoints: `POST
/v1/admin/seller-sms/audience`, `POST …/send`, `GET …/campaigns`, `GET
…/campaigns/:id`. No migration.

Brand logo (replaced 2026-09-24): the gold "LeoEx — FAST · SAFE · TRUST"
lockup, keyed from the owner's `/root/logo_last.jpg` (maroon `#681914`
background). One source produced every asset: `public/img/logo-lockup.png`
(transparent, header + maintenance page, on a maroon badge), `logo-176.webp`
(footer, sign-in panel), `logo-mark-128.png` / `logo-mark.png` (admin sidebar),
`logo.png` (the full artwork on maroon), favicons + `apple-touch-icon.png`
(gold mark on maroon), Android `splash_logo.png` + `ic_launcher*` for all three
apps (launcher/splash colour now `#681914`), iOS AppIcon + LaunchLogo, each app's
`www/brand.png` (login screen), and `modules/labels/brand-logo.ts` — the 1-bit
563-px label/agreement logo, tagline cropped, regenerated from the same lockup.
Regenerate with PIL from the lockup if the artwork changes again; there is no
vector master. APKs shipped with it: seller 2.10.1, customer 2.1.4, staff 1.6.2.

Password reset (public, SMS OTP): `POST /v1/auth/password/forgot
{ identifier }` texts a 6-digit code (10 min, 5 guesses, 3 codes / 15 min)
to the account's phone; `POST /v1/auth/password/reset { identifier, code,
password }` sets the password and revokes every session. Page:
`/forgot-password`, linked from `/login`. Codes are hashed with `OTP_PEPPER`
(falls back to `JWT_ACCESS_SECRET`).

Seller logins: `GET /v1/admin/sellers/:id/users`,
`POST /v1/admin/sellers/:id/users/:userId/reset-password` (permission
`seller.update`; revokes every session) — "Logins" card on the seller page.

## Database

```bash
. /root/.leoex/secrets.env
PGPASSWORD=$DBPASS psql -h 127.0.0.1 -U leoex -d leoex
```

Migrations: `npx prisma migrate deploy --schema apps/api/prisma/schema.prisma`.
After **any** fresh database, also apply
`apps/api/prisma/sql/001_tracking_number_immutability.sql`. It installs the
guarantees the ORM cannot make — tracking-number immutability, append-only
ledger and audit tables, frozen charge lines, the sequence allocator, partial
indexes. Migrations alone leave the schema without them.

## Verified working end to end

Booked **LEO-2026-000003** through the live stack and drove it to delivered:

- `POST /v1/auth/login` → tokens; wrong password and unknown user are indistinguishable
- `POST /v1/seller/quotes` → live pricing, with reasons for every excluded carrier
- `POST /v1/seller/orders` → tracking number, frozen charge lines, COD row, manual booking task
- `POST /v1/admin/shipments/:tn/awb` → carrier waybill recorded, booking state BOOKED
- `POST /v1/admin/shipments/:tn/status` → refused `CONFIRMED → DELIVERED` as illegal, accepted the legal path
- On delivery, COD moved `PENDING → COLLECTED` automatically
- `GET /v1/public/track/:tn` → reflects it anonymously; `leo2026000003` resolves too
- `GET /v1/seller/shipments/:tn/label` → 8 KB self-contained 4x6 label, real Code 128 barcode

Second pass (2026-08-27, 81 live checks, then all test data removed): every
seller-portal surface above, pickup request → scheduled → collected → picked up,
failed delivery → seller address correction → redelivery → delivered → ledger
posted → remittance imported with a 50-cent short payment inside tolerance →
remitted; admin order on behalf, label, rebook options, manual queue take/done,
failed-delivery return, country/zone create/delete, customer edit, bank verify,
session revoke, and both surface guards.

Confirmed against the live database: charge lines and tracking numbers reject
UPDATE and DELETE, ledger and audit tables reject mutation, an idempotent retry
replays rather than creating a second shipment, and a reused key with a
different body returns 409. A seller hitting an admin route gets 403; an admin
hitting a seller route gets 403.

## Operational hazards discovered the hard way

**A document written into a blank tab inherits the opener's CSP (2026-09-06).**
The counter receipt is fetched with an Authorization header and written into
`window.open('', '_blank')` with `document.write`, because a plain link would
arrive without a token. Such a tab is same-origin with its opener — and it
carries the opener's Content-Security-Policy too. The site runs
`script-src 'self'` with no `'unsafe-inline'`, so the receipt's own
`<script>` and its Print/Close inline handlers were **dropped silently**: the
buttons rendered and did nothing, on every web surface, since the CSP went in
on 2026-08-29. It kept working in the Android WebView, which has no CSP, so it
looked like a web-only mystery.

Fix: the template carries `data-act="print"` / `data-act="close"` and no
executable content at all; the **opener** wires them, because the opener's
script context is the trusted one. `openPrintable` in
`apps/web/src/components/printable.ts` (used by ReceiptActions, OrderForm and
both label buttons) and `printWindow` in the seller app's `app.js`. Three tests
in `receipt.test.ts` guard the template against inline script or handlers
coming back. `/root/.leoex/tools/site-shots/printcheck.mjs` reproduces the real
condition — a page served with the site CSP, opening and writing the receipt —
and asserts both buttons fire; run it against a rendered receipt after any
change to how these documents are opened.

Anything else written into a blank tab is under the same rule: **no inline
script, no `on*` attributes, wire from the opener.**

**An nginx `types { }` block inside a location REPLACES the whole mime.types
map for that location (2026-09-06).** Adding `types { application/manifest+json
webmanifest; }` to `location ^~ /app/` to name one file type silently unset the
type of *every other* file there, so `index.html`, `app.js` and `app.css` all
fell through to nginx's `default_type application/octet-stream` — and a browser
downloads `application/octet-stream` instead of rendering it. Sellers signing in
at leoex.lk/login got a file called "download" and a blank page. It test-passes
(`nginx -t`) and returns 200, so only the `Content-Type` header shows it:

```
curl -skI --resolve leoex.lk:443:127.0.0.1 https://leoex.lk/app/ | grep -i content-type
```

Never add `types` to widen a map — it only ever narrows it to exactly what you
listed. Give the odd file its own exact-match location with `default_type`
(`location = /app/manifest.webmanifest`), which wins over a `^~` prefix and
leaves everything else alone. **Check `Content-Type`, not just the status code,
after touching any location block.**

**Never use `rsync --delete-excluded` against the live site.** It deletes the
*excluded* paths from the destination — which on this deploy removed
`apps/api/.env` and most of `node_modules`. The service kept running only
because Node had already loaded its modules and config into memory; the next
restart would have failed. The safe deploy command is in "Common operations"
above and has no `--delete` flag at all.

**It happened again on 2026-09-01** — a hand-written `rsync -a --delete apps
packages ...` instead of the command above. `--delete` plus a missing
`--exclude .env` replaced the live `apps/api/.env` with the source tree's
stale Aug-27 copy, owned `root:root 0600`, which `www` cannot read: the API
crash-looped on `/usr/bin/node: .env: not found` and the site returned 502 for
about three minutes. **Recovery: the nightly backup snapshots the env file**, so
`cp /www/backup/leoex/env-<latest> /www/wwwroot/leoex.lk/apps/api/.env &&
chown root:www … && chmod 640 …` restores it exactly. Use the deploy command in
"Common operations" verbatim; do not compose a new rsync line.

**The source tree's `public/` is a stale build and must never be rsynced.**
`--filter='P public'` only protects the live `public/` from *deletion*; rsync
still copies the source copy over it, which put a week-old bundle back on the
live site after an API-only redeploy. The deploy command now carries
`--exclude /public` (anchored — `apps/web/public/` holds the site's photos and must sync), and the web bundle is always built on the live root
(`npm run build --workspace apps/web`) and then pruned to the files
`index.html` references. Verify with
`curl -sk --resolve leoex.lk:443:127.0.0.1 https://leoex.lk/ | grep -o 'index-[A-Za-z0-9]*\.js'`.

**`prisma migrate diff --from-schema-datasource` emits DROP for anything not in
the Prisma schema** — including the triggers, functions and partial indexes in
`001_tracking_number_immutability.sql`. On the last migration it silently
dropped three trigram search indexes. `npm run db:deploy` now chains
`prisma migrate deploy && npm run db:guarantees`, so a migration can never leave
the database without its guarantees. Always use that script rather than calling
`prisma migrate deploy` directly.

**Cloudflare sits in front of leoex.lk and returns `403 error code: 1010` to
non-browser clients** (python-urllib, plain curl on some paths). Smoke tests
must hit the origin API at `http://127.0.0.1:3000` and the SPA via
`curl --resolve leoex.lk:443:127.0.0.1`. The script that does this is
`scratchpad/smoke_full.py`; it cleans up with `cleanup.sql`, which has to lift
the `ledger_entries` and `charge_lines` user triggers (`DISABLE TRIGGER USER`)
for the transaction because those tables refuse deletes by design.

**API surfaces are separated by a guard, not by permissions.** Permission names
are deliberately shared — a seller owner holds `report.view`, `shipment.read`
and `cod.read` over *their own* data, and those same permissions satisfy the
admin routes, which return platform-wide results. Before `AdminSurfaceGuard`
existed, 32 of 46 admin endpoints returned data to a seller token. Every admin
controller must carry `@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)`
in that order; `apps/api/src/common/surface.test.ts` asserts it.

**Private API responses are `Cache-Control: no-store` and are never answered
with 304.** Express ETags every JSON body; Android WebView's `fetch()` treats a
304 on a cross-origin request with an `Authorization` header as a network
failure ("Failed to fetch"), so the seller app worked on the first load of each
screen and failed on every load after. `main.ts` drops `If-None-Match` before
routing on everything outside `/v1/public/`. Do not add an ETag/304 layer back
in front of authenticated routes; the seller app also sends
`cache: 'no-store'` from 1.0.1.

## Go-live checklist (do these before real traffic)

| # | Item | Status | Command / where |
| --- | --- | --- | --- |
| 1 | Rotate `admin@leoex.lk` password | **open** — `Admin123` is on every breach list | `/admin/users` → Reset password, or `npx tsx apps/api/prisma/create-admin.ts` |
| 2 | Disable the bootstrap account | **open** | `UPDATE users SET status='DISABLED' WHERE email='ops@leoex.lk';` |
| 3 | Confirm tracking prefix `LEO` | decide now — permanent per parcel | `/admin/settings` → `tracking.prefix` |
| 4 | Nightly backups | **done** — 02:20 daily, 30 days, `/www/backup/leoex/` | `crontab -l`, `tail /www/backup/leoex/backup.log` |
| 5 | SMS provider | **done** — fitsms.lk, sender `LeoEx` (2026-09-17) | `/admin/settings` → `sms.*`, test button |
| 6 | MFA on admin logins | **open** — schema supports it, guard does not enforce it | `/admin/security` shows the gap |
| 7 | Test backup restore once | **open** | `gunzip -c FILE \| psql …` against a scratch database |

Items 1–3 are one-minute jobs. Items 5–6 are the real production gaps.

## Admin panel — what is editable

Every list has create / edit / disable where it makes sense; every save shows a
toast; every destructive action asks for a typed confirmation and a reason that
lands in the audit log.

| Area | Create | Edit | Disable / cancel | Notes |
| --- | --- | --- | --- | --- |
| Shipments | seller portal | until pickup | cancel with reason | edit refused after dispatch (`ALREADY_DISPATCHED`) |
| Sellers | public registration | details, plan, terms | approve / suspend | plan change is a dated assignment, never an overwrite |
| Branches, staff | ✓ | ✓ | ✓ | staff bound to one branch |
| Carriers, services, zones | ✓ | ✓ | ✓ | archive refused while parcels in flight |
| Zone → city mapping | — | whole-set replace | — | a city sits in one zone per carrier |
| Status mappings | ✓ | — | remove | unmapped inbox maps retroactively |
| Credentials, endpoints | write-only | write-only | — | never readable back, any role |
| Pricing plans | ✓ | ✓ | disable (not default) | duplicate copies rules, lands inactive |
| Rate cards, rules | ✓ | values only | disable, never delete | specificity computed server-side |
| Margins, fees | ✓ | ✓ | disable | `INCOMPLETE_HYBRID`, `MISSING_PERCENT` guards |
| Zones, cities, weight slabs | ✓ | ✓ | slab delete refused if priced | `SLAB_OVERLAP` guard |
| Settlements | run | — | — | approve → mark paid with bank reference |
| COD remittances | import (paste lines) | — | — | matched on tracking number or AWB; short payments above `cod.toleranceMinor` become disputes; duplicate reference refused |
| COD records | — | accept variance / write off / mark remitted / reopen | — | every decision needs a reason |
| Pickups | seller portal | schedule / collected / failed / cancel | — | "collected" moves every parcel on the manifest to picked up |
| Manual booking queue | automatic | take / release / record AWB / drop | — | recording the AWB closes the task |
| Failed deliveries | — | redeliver / return / cancel | — | reason required |
| Shipments (admin) | **book on behalf of a seller** | change carrier before pickup | — | rebook reverses the old courier cost and posts a new one; tracking number never changes |
| Seller documents, bank accounts | seller portal | approve / reject (reason) / verify | — | payouts only to verified accounts |
| Countries | ✓ (lands inactive) | enable / disable | — | zones deletable unless priced (`ZONE_IN_USE`) |
| Sessions | — | — | sign out any session | refresh token revoked immediately |
| Adjustments | ✓ | — | — | second person must approve |
| Returns | — | accept / receive / waive | — | waive records carrier fault |
| Tickets | ✓ | reply, assign, priority, status | — | internal notes never shown to raiser |
| Notification templates, rules | ✓ | ✓ | disable | undeclared `{{variable}}` refused |
| Admin users | ✓ | suspend / reactivate | reset password (revokes sessions) | only Super Admin mints Super Admin |
| Roles & permissions | — | ✓ | — | 9 restricted permissions cannot be granted |
| Customers | implicit | name, email, block / unblock | — | phone is identity and cannot change |
| Settings | — | ✓ | — | permanent keys need typed `CHANGE` |

Every list page has **Export CSV** — it fetches every page of the current
filter (up to 10,000 rows) and exports the raw API rows, so money is in minor
units and dates are ISO.

## Seller portal — what a seller can do

| Page | Actions |
| --- | --- |
| New delivery | quote → pick carrier → book; same `OrderForm` the admin uses to book on their behalf |
| Shipments | cancel before pickup (`ALREADY_DISPATCHED` after), print label, customer view, report a problem, CSV |
| Pickups | tick confirmed parcels for one carrier and one branch → request a collection window |
| Failed & returns | per failed parcel: try again / fix address (goes on the delivery address, never the customer identity) / return to me |
| Cash on delivery | status per parcel, CSV |
| Settlements | statements with line detail, print, CSV |
| Branches | add, edit address, disable |
| Staff | add (branch-bound, role), disable — cannot disable self |
| Account | edit login, change password (ends other sessions), carrier preference (owner), add bank account (verified by staff before first payout) |
| Support | raise ticket (optionally against a tracking number), reply; admin sees it in Support tickets |
| Notifications | in-app feed, mark all read; bell in the top bar |

## Money is now a ledger

Delivery of a COD parcel posts `postCodCollection` into `ledger_entries` inside
the same transaction as the status change; a remittance import posts
`postRemittance` with the variance to the carrier variance account. The
Transactions page reads from those rows. Both triggers (`ledger_entries`,
`charge_lines`) reject UPDATE and DELETE — a correction is always a new line.

## Customer app (Android)

`apps/customer-android/` — a native shell (`MainActivity.kt`, Kotlin) around a
bundled web app (`app/src/main/assets/www/`) built from the Stitch "Leo Ex
customer app" design in `stitch_leo_ex_customer_app.zip`. Screens: onboarding,
home, track (live timeline), shipments, alerts, profile & addresses. Barcode
scan uses the WebView's `BarcodeDetector` with a runtime camera permission.
`https://leoex.lk/track/<number>` links open in the app (intent filter).

What it talks to: **only `GET /v1/public/track/:tn`** (and the public site),
plus OpenStreetMap tiles (`tile.openstreetmap.org`) for the map on the tracking
screen. Leaflet 1.9.4 is bundled in `assets/www/leaflet/`; only the tiles come
from the network, identified by the `LEOEX-Customer/<version>` user agent that
`MainActivity.kt` sets (bump it with every release — OSM's tile policy wants a
real UA). The map shows `position` (latest customer-visible event with
coordinates: GPS if the carrier sent them, otherwise the event's city centroid,
otherwise a typed location that exactly matches a seeded city name) and
`destination` (city centroid only — the public payload never carries address
coordinates). All 86 seeded cities have coordinates (`CITY_COORDS` in
`seed.ts`; also applied to the live database on 2026-08-27). An operator who
types "colombo" in a status update gets a map; one who types "near the temple"
does not — pick the city.
There is no customer login in the API yet, so the profile, saved parcels and
alerts live on the phone. Alerts are raised when a saved parcel's latest event
changes on refresh — the app has no push; that needs a provider plus a customer
identity on the server.

- Origin the WebView runs from: `https://appassets.androidplatform.net` — it is
  in `CORS_ORIGINS` in `apps/api/.env`. Remove it and every tracking call from
  the app fails with a CORS error.
- Build: `JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 ANDROID_HOME=/opt/android-sdk
  /opt/gradle/gradle-8.7/bin/gradle --no-daemon assembleRelease` inside
  `apps/customer-android` (JDK 17, SDK 34+35, Gradle 8.7, AGP 8.6.1 are installed on this server).
- Signing: `/root/.leoex/leoex-customer-release.jks` (alias `leoex`, password
  `APKSTORE_PASS` in `/root/.leoex/secrets.env`), referenced from the untracked
  `apps/customer-android/signing.properties`. **Losing this keystore means the
  app can never be updated in place** — back it up with the secrets.
- Output: `app/build/outputs/apk/release/app-release.apk`, published at
  `https://leoex.lk/downloads/leoex-customer-<version>.apk` (the home page links the
  versioned name so caches never serve an old build; `leoex-customer.apk` is the
  stable alias). Bump `versionCode` / `versionName` in `app/build.gradle.kts` and
  the `APPS` constant at the top of `pages/site/Home.tsx` for every release —
  the download links, filenames and the "v1.0.x · size" small print all derive
  from it, so nothing else on the page needs touching.
- Web-only change: edit `assets/www`, rebuild, republish the APK — there is no
  over-the-air update.

### Security hardening (2026-08-29 night — full audit)

Three read-only audits (API/DB, web + Android shells, server) were run and the
findings fixed the same night. What changed, and what an operator must know:

**Server / nginx** (`/www/server/panel/vhost/nginx/leoex.lk.conf` +
`extension/leoex.lk/{leoex-api.conf,headers.inc,csp.inc}`; backups in
`/root/.leoex/nginx-bak/`):
- TLS 1.2/1.3 only, ECDHE-GCM/CHACHA20 ciphers, no 0-RTT (`ssl_early_data` removed).
- Plain HTTP → 301 to HTTPS (ACME http-01 follows the redirect, renewals still work).
- Security headers on the SPA from `headers.inc` (HSTS w/ includeSubDomains,
  nosniff, X-Frame-Options DENY, Referrer-Policy, Permissions-Policy, COOP) and a
  **Content-Security-Policy** from `csp.inc`. The CSP carries the sha256 of the
  inline theme script in `apps/web/index.html` — if that script changes,
  recompute the hash (`python3 - <<< …` as in the session) or the theme
  bootstrap is blocked. Allowed third parties: cdn.onesignal.com,
  static.cloudflareinsights.com, fonts.googleapis/gstatic.
- `/v1/` and `/hooks/`: `proxy_cache off`, `proxy_next_upstream off`, and
  `X-Forwarded-For $remote_addr` (overwrite — the API trusts one hop).
- PHP handler off for the vhost (`enable-php-00.conf`); `.well-known/assetlinks.json`
  served as JSON from `public/assetlinks.json` (Android App Links for both apps;
  fingerprints are the release keystore's SHA-256s — regenerate if the key changes).
- ufw: FTP rules removed, phpMyAdmin :888 limited to the owner IP, 443/udp opened
  for HTTP/3. Unattended security upgrades enabled. `OTP_PEPPER` added to `.env`.
- `leoex-api.service`: `CapabilityBoundingSet=` (none), `RestrictNamespaces`,
  `ProtectProc=invisible`, `ProtectClock`, `ProtectHostname`, `UMask=0027`.
- Dependencies: `overrides` in the root `package.json` pin patched transitive
  versions (multer 2.3, lodash 4.18, js-yaml 4.3, qs 6.15, body-parser 1.20.6,
  express 4.22.2, file-type 21.3). Remaining `npm audit` items are Nest-core SSE
  (feature unused) and react-router 6 (open-redirect via `\\` — no user-controlled
  navigation targets exist; upgrade to v7 is a later task).

**Still open (needs the owner):** reboot into the updated kernel
(`/var/run/reboot-required`); SSH `PasswordAuthentication no` + `PermitRootLogin
prohibit-password` once a workstation key is in `/root/.ssh/authorized_keys`
(root is being brute-forced); restrict aaPanel :16498 to the owner IP and enable
its 2FA; disable the unused MariaDB / OpenLiteSpeed / Apache services; push the
nightly DB backup off-host (encrypted).

**Web** (`apps/web`): CSV export neutralises formula cells (`=`, `+`, `-`, `@`);
admin-entered social links render only as http(s); notification popup links only
as in-app paths; OneSignal service worker moved to `/push/` scope so it cannot
intercept `/v1` fetches.

**Android shells** (v2.1.1): seller `window.Android` is now a
`WebViewCompat.addWebMessageListener` bridge restricted to
`https://appassets.androidplatform.net` (app.js wraps `AndroidBridge` as
`window.Android`, so call sites are unchanged); camera grants only for our own
origin; external navigation limited to https/http/tel/mailto/sms/whatsapp/geo;
`allowBackup=false`; `nice()`/`initials()` escape; hash router ignores prototype
keys and bad encoding; update/popup hrefs must be https or in-app.

**API** — see the next section, "API security fixes".

### API security fixes (2026-08-29 night)

- **Webhooks** (`webhooks.controller.ts`): a TRACK endpoint with no
  `headers.webhook` block is rejected 401 `WEBHOOK_UNCONFIGURED`. Unsigned
  carriers must be explicit: `{ "scheme": "NONE", "allowIps": ["<carrier egress IP>"] }`
  (403 `WEBHOOK_IP_REJECTED` otherwise). Dedupe hash is SHA-256 of
  courierId + raw body; failed-signature rows are stored as `failed:<hash>`
  samples and never shadow a valid event. Pending events are claimed
  atomically (`PROCESSING`) so the timer and the webhook path cannot double
  process; orphans are re-queued at start-up.
- **Carrier credentials** are AES-256-GCM encrypted at rest
  (`common/vault.ts`, key = `VAULT_MASTER_KEY`; legacy plaintext rows still
  decrypt). Bank account numbers likewise. Admin responses carry `maskSecret`.
- **Outbound URLs** (`common/url-guard.ts`): https only, no private/loopback
  hosts, ports 443/8443 unless the host is in `CARRIER_HOSTS`; fetches use
  `redirect: 'error'` and a 2 MB read cap. Endpoint saves fail 400 `UNSAFE_URL`.
- **Rate limits / lockout**: `trust proxy = loopback` so `req.ip` is the real
  client; login lockout keyed on identifier + IP (soft 2 s delay after 20
  failures per identifier). Boot refuses `change-me*`/short secrets in
  production (`assertProductionSecrets`).
- **Access tokens are revocable**: every request checks the session family
  (`sid`) is live and the user ACTIVE — logout/password reset/admin revoke end
  access immediately (401 `SESSION_REVOKED`).
- **Money inputs**: `IsMinorAmount` (digits only, ≤12) on every `*Minor`
  field; negative/signed amounts are 400s. Ledger legs are unique on
  `(transactionId, legIndex)` (migration `20260829200000_ledger_entry_leg_unique`);
  settlements exclude already-settled shipments and reject overlapping periods
  (409 `PERIOD_OVERLAP`); COD decisions follow an explicit transition table,
  write-off/remit/reopen need `settlement.approve`.
- **Authz**: seller branch lookups scoped to the caller (no cross-seller
  bookings); document review scoped to the seller; admin seller-password reset
  needs `seller.impersonate`; `return.waive_fee` enforced; customer-details
  edit needs `order.update`; device push tokens cannot be re-bound to another
  user (409 `TOKEN_IN_USE`).
- **Hygiene**: idempotency keys scoped per user; `X-Trace-Id` validated;
  P2002 meta not returned; `security.*` SMS bodies stored redacted and never
  listed; `sms.endpoint` must be `https://app.fitsms.lk/...` or `https://app.text.lk/...`; forgot-password
  response is uniform (hint derived from the typed number); status-mapping
  regexes are length/complexity checked and matched against a 500-char subject;
  `__proto__`-style paths rejected in field maps; ~25 admin/seller handlers
  gained real DTOs (unknown body fields are now 400s).
- Open items: `admin-config` / `admin-network` still have a few untyped
  bodies; admin COUNTRY/SELLER/BRANCH scopes are not applied to list queries
  (all admins see everything); DNS-rebinding is not covered by the URL guard;
  a one-off job to re-encrypt legacy plaintext credentials/bank numbers has
  not been run yet.

### Sessions that stay signed in & forgot-password (apps v2.1.0 — 2026-08-29)

- Refresh tokens now live **365 days** (`JWT_REFRESH_TTL=31536000` in the live
  `.env`; code default is the same) and are rotated on every use, so a phone or
  browser that opens LEOEX at least once a year never has to sign in again.
  Only sign-out, a password reset (revokes every session) or an admin revoke
  ends a session.
- Both apps' `tryRefresh()` now distinguishes a **dead** session (401/403 from
  `/v1/auth/refresh` → sign out) from a **retry** (5xx, maintenance 503, no
  network → keep the saved login, fail just that call with `OFFLINE`). Before
  this, any refresh failure — including the maintenance page — logged the
  phone out.
- Login screens remember the last identifier (`leoex.seller.lastIdentifier`,
  `leoex.lastPhone`) so a re-login after a reset is one tap.
- Seller app gained `#/forgot` (email or phone → SMS code → new password) using
  the existing `/v1/auth/password/forgot|reset`; the seller web portal already
  had `/forgot-password`. `mockshot.mjs` accepts `NOLOGIN=1` to screenshot
  logged-out seller routes.

### Maintenance mode (2026-08-29)

One switch, **Admin → System settings → Maintenance mode** (`maintenance.enabled`,
message in `maintenance.message`), puts the whole platform behind a "We'll be
back soon" page: the marketing site, tracking and the seller portal
(`apps/web/src/maintenance.tsx` — `MaintenanceProvider` polls
`GET /v1/public/maintenance` every minute and re-checks on any 503
`MAINTENANCE`; `MaintenanceGate` wraps the router) and both mobile apps
(`ux.js` reads `maintenance` from `/v1/public/app-config` on the same poll as
the update wall and shows a full-screen wall with "Try again" / "Chat with
support"; apps ≥ 2.0.1).

Server side (`apps/api/src/common/maintenance.ts`): `MaintenanceInterceptor`
refuses every request with 503 `MAINTENANCE` unless the principal is ADMIN-type
(super admin, admin, staff) or the path is on the small allow-list the
maintenance pages need (`/v1/public/app-config|maintenance`,
`/v1/auth/login|refresh|logout|me`, `/health`, `/hooks/*` so courier webhooks
are not lost). `AuthService.login`/`refresh` refuse non-ADMIN users with the
same code, so sellers cannot get a token either. The state is cached 10 s and
busted by the settings PATCH, so toggling is instant. Turning it on asks for
confirmation in the admin UI.

### App design system & live chat (both apps, v2.0.0 "Depth" — 2026-08-29)

Both bundled web apps share one design. `assets/www/app.css` holds the base
("Move", v1.1.0: black primary buttons, white cards, one brand blue, Inter) and
`assets/www/premium.css`, loaded after it, is the v2.0.0 production layer: cool
grey canvas, white cards with layered shadows + top highlight, deep navy hero with
light bloom, 3D-pressed buttons, floating frosted bottom nav, and tablet
breakpoints (600px / 900px: centred 680–760px column, 4-up dashboard tiles, nav
pill centred). It only restyles existing class names, so app.js markup is
unchanged. Three files are **identical in both apps — edit one, copy to the
other** (`cmp` them before building):

- `premium.css` — the design layer above. Seller-only dashboard tiles are scoped
  as `.tiles>.tile` so the customer list icons (`.item .tile`) are not affected.
- `art.js` — inline SVG illustrations in a realistic "3D render" style (gradient
  shading, specular highlights, blurred ground shadow; objects only, no cartoon
  people): `window.ART.rider()` (parcel + live pin hero), `box`, `pin`, `van`,
  `agent`, `party`, `money`, `bell`, `search`, `shop`, `phone`, `back`. Every
  call gets unique gradient ids, so several can sit on one screen. No image
  assets, no network. Used in heroes, service tiles, empty states, login and
  onboarding.
- `chat.js` — tawk.to live chat (property `6a932cb7bdfb6f344efa135e`, widget
  `1k17edbv7`). The widget loads hidden; the app opens it from its own controls:
  the floating "Chat" pill (`#chatFab`, hidden on login/onboarding and while a
  sheet is open), the "Live chat" service tile, the black chat card on Home /
  More / Support / Profile, and "Live chat" on the shipment screen. API:
  `LiveChat.open()`, `LiveChat.identify({name,email,phone})` (seller: profile
  after sign-in; customer: the on-device profile). If the widget cannot load the
  tap falls back to `https://tawk.to/chat/<property>/<widget>`, which the shell
  opens in the browser.
- `MainActivity.kt` in both shells now only hands **main-frame** navigations to
  the browser (`request.isForMainFrame`) — the tawk widget runs in iframes and
  would otherwise be kicked out of the app. WebView background and the status /
  navigation bars are white.

Screenshots without a live login: `node /root/.leoex/tools/site-shots/mockshot.mjs
<seller|customer> <wwwDir> <outDir> '#/home' …` mocks the API with fixtures.

### Customer accounts (API + customer app v1.2.0 — 2026-08-29)

Customers can now register and sign in — deliberately minimal: **name, mobile
number, password (6+)**, no OTP at sign-up. `apps/api/src/modules/customer/`:

- `POST /v1/customer/auth/register {name, phone, password}` → creates a
  `users` row (`type CUSTOMER`, phone stored as `07XXXXXXXX`), claims the
  seller-created `customers` row with that number (busiest one; `userId`,
  `isRegistered`), returns the normal token pair.
- Sign-in / refresh / logout reuse `/v1/auth/*`. `AuthService.login` and the
  password-reset lookup now match the phone in **every stored shape**
  (`common/phone.ts`: `0771234567`, `771234567`, `94…`, `+94…`).
- `GET /v1/customer/me`, `PATCH /v1/customer/me`, `POST /v1/customer/password`,
  `GET /v1/customer/shipments` (every shipment whose recipient phone —
  `orders.customer.phone` or `addresses.contactPhone` — matches, newest 100, in
  the public tracking shape), `GET /v1/customer/shipments/:tn`. All behind
  `AuthGuard + CustomerSurfaceGuard` (type must be CUSTOMER).
- The public tracking payload builder is shared: `TRACK_SELECT` +
  `buildTrackPayloads()` in `tracking.controller.ts`.
- Forgotten password = the existing SMS OTP flow (`/v1/auth/password/forgot`
  + `/reset`); customers get the lighter `CUSTOMER_POLICY` (6 chars). The app
  shows a "chat with support" fallback when `SMS_FAILED` comes back. Note the
  SMS gateway itself works (shipment SMS are `SENT` in `notifications`); before
  this change no reset code had ever been requested (`otp_codes` was empty).

Customer app: welcome → create account / sign in / "just track a parcel"
(guest, `leoex.guest`). Signed in, the app pulls `/v1/customer/shipments` on
open and every refresh (`syncMine()`), so parcels sent to the number appear
without typing a tracking number; alerts fire when a synced parcel moves.
Profile edits go to the account; sign-out drops the synced parcels from the
phone. Screenshot the signed-in state with `SIGNED=1 node mockshot.mjs customer …`.

### App v1.2.0 (seller) / v1.3.0 (customer) — 2026-08-29 evening

- **Insets fix.** A `WebView` ignores its own padding, so on Android 15 phones
  (edge-to-edge enforced for targetSdk 35) the page drew under the status bar
  and the 3-button navigation bar. Both shells now put the WebView inside a
  `FrameLayout` that takes the system-bar + IME insets as padding
  (`WindowCompat.setDecorFitsSystemWindows(window, false)`). The CSS also lifts
  the bottom nav by 8px.
- **Sign-up needs an SMS code.** `POST /v1/customer/auth/register` creates the
  account as `PENDING` and texts a 6-digit code (`otp_codes`, purpose
  `customer_verify`, 3 per 15 min, 10 min TTL); `POST …/verify {phone, code}`
  activates it, claims the customer row and returns tokens;
  `POST …/resend {phone}`. Signing in with a PENDING account returns
  `ACCOUNT_INACTIVE` and the app jumps to the code screen. If the gateway fails
  the register call still returns 200 with `sent:false` and the app offers
  Resend / chat with support.
- **Automatic version check (seller 1.4.0 / customer 1.5.0).** `GET
  /v1/public/app-config?app=…&version=<installed>` reads the newest version
  from the APKs in `public/downloads` (`newestPublished()`, or the
  `apps.<app>.latest_version` override) and answers `update_available` /
  `must_update`. Apps show the full-screen wall only while `update_required`
  is on **and** they are behind (no "check again" button — an updated install
  is released on its next check), and a dismissible "New version available"
  banner when behind but not forced. Publishing a new APK is all it takes.
- **Admin "update required" wall.** Settings → *Mobile app updates* card (rows
  `apps.<customer|seller>.update_required|update_url|update_message`, seeded
  in `seed.ts` and inserted on live). Apps poll
  `GET /v1/public/app-config?app=…` on launch, on foreground and every 5 min
  (`ux.js` → `UX.updateWall`) and show a full-screen page with the link while
  it is on; unticking removes it on the next check.
- **Shared `ux.js`** (identical in both apps): update wall, pull-to-refresh
  (`UX.pullToRefresh`), count-up numbers (`UX.countUp` on `[data-count]`).
- **Motion.** `art.js` illustrations carry animation groups (`wheel`, `bob`,
  `zoom`, `swing`, `dots`, `confetti`, `float`, `pulse`) driven by CSS in
  `app.css` (respects `prefers-reduced-motion`); lists/tiles stagger in.

### Languages — English / සිංහල / தமிழ் (seller 1.3.0, customer 1.4.0 — 2026-08-29)

Shared `assets/www/i18n.js` (identical in both apps): the dictionary is keyed
by the English string (`I18N.t('Track a parcel')`), so anything untranslated
still reads correctly; `{n}` placeholders via `t(key, { n })`. The picker
(`I18N.picker()`, segmented control) sits on the customer Welcome screen, the
seller Sign-in screen, customer Profile → Language and seller More → Language.
Choosing a language persists locally (`leoex.lang`), reloads the app, and is
saved on the account: customer sign-up sends `locale`, `PATCH /v1/customer/me
{locale}` and `PATCH /v1/seller/profile {locale}` update `users.locale`
(`/v1/customer/me` and the seller profile `me` return it; a fresh install
follows the account's language until the person changes it on that phone).
Nav labels use `data-i18n`; server status labels are translated client-side by
their English label. Sinhala/Tamil fall back to the phone's Noto fonts with a
slightly larger line-height (`html[lang=si|ta]`). The seller app's deep
operations screens (pickup sheets, settlements, branch forms) stay English;
nav, sign-in, home, More, tracking and status chips are translated.
Screenshot a language with `LANG_APP=si node mockshot.mjs …`.

### Seller app (Android)

`apps/seller-android/` — same shell pattern (WebViewAssetLoader + Kotlin), dark
"Pro Operations" theme from the Stitch seller design, package `lk.leoex.seller`.
Signs in with the seller portal login (`/v1/auth/login`, rotating refresh) and
uses the seller surface: dashboard, orders (label / cancel / retry / return),
3-step create → courier pricing → success, tracking with barcode scan, and
COD, pickups, returns, settlements, branches, staff, account, support,
notifications. Labels and bills print either to a paired Bluetooth roll
printer or, failing that, through the native bridge (`Android.printHtml`) to
the system print dialog — see "Bluetooth roll printers" below.

- Keystore `/root/.leoex/leoex-seller-release.jks` (`SELLERSTORE_PASS` in
  secrets.env) — separate from the customer key; back both up.
- Published at `https://leoex.lk/downloads/leoex-seller-<version>.apk`, linked
  from the home page next to the customer app.

### Seller app (iOS) — added 2026-09-19

`apps/seller-ios/` — the same seller app on an iPhone. A Swift/WKWebView shell
(`WebShellViewController.swift`) around **the same `www` bundle** as the APK,
so there is one set of screens and one place to fix them. `MainActivity.kt` and
`WebShellViewController.swift` answer the same bridge, op for op, with the same
JSON. Bundle id `lk.leoex.seller`, matching the Android `applicationId`.

Full build and setup notes live in `apps/seller-ios/README.md`. The three
things that are not obvious:

- **The origin is different, and the API must allow it.** WKWebView refuses to
  let an app serve its own pages over `https://`, so the bundle runs from
  `leoex://appassets.leoex.lk` instead of Android's
  `https://appassets.androidplatform.net`. That string must be added to
  `CORS_ORIGINS` in `apps/api/.env`, or the app renders and then fails every
  request. **Not yet done on the live server — the app cannot work until it
  is:**

  ```
  CORS_ORIGINS=https://leoex.lk,https://appassets.androidplatform.net,leoex://appassets.leoex.lk
  ```

  followed by `systemctl restart leoex-api`.

- **Bluetooth printing is BLE, not Classic.** Third-party iOS apps cannot open
  a Bluetooth Classic serial port at all without MFi certification, which is
  what the Android shell does. `BluetoothPrinter.swift` uses CoreBluetooth
  instead and writes ESC/POS to a BLE characteristic, so the page's contract is
  unchanged — but there is no pairing step, the address is a CoreBluetooth
  UUID rather than a MAC, and **a printer that is Classic-only will never
  appear in the list**. Test one real MP58 before promising the feature to an
  iOS seller; everything else in the app, AirPrint included, works regardless.

- **Push needs one thing in Xcode and one in OneSignal, and nothing on the
  server.** `push.ts` addresses people by `external_id`, which is
  platform-agnostic. Add the OneSignal Swift package to the target (every call
  in `Push.swift` is behind `#if canImport`, so the app builds without it) and
  upload an APNs `.p8` key to the same OneSignal app as Android.

Keeping the bundle in step is a script, because Xcode cannot follow a symlink
into a build and a second hand-edited copy would rot:

```
node ops/sync-ios-www.mjs            # copy Android's www into the iOS project
node ops/sync-ios-www.mjs --check    # exit 1 if they differ
```

`app.js` now learns which shell it is in from `window.__shellPlatform`, set by
the shim the iOS shell injects. Three things read it: the device-token
`platform`, the printer screen's wording, and the update wall — an iPhone
cannot install an APK, so the wall stays quiet until `/v1/public/app-config`
publishes an `ios_update_url` (the client side of that is already written).

Still to do, and each needs the owner: an Apple Developer team on the target,
`apple-app-site-association` deployed for universal links (template and nginx
block in the app's README), an App Store listing, and the iOS download link on
the public home page's `APPS` list.

### Staff app (Android) — added 2026-08-30

`apps/staff-android/` — third WebView shell (package `lk.leoex.staff`, name
"LEOEX Staff", navy launcher icon with a STAFF ribbon so it is told apart from
the black seller/customer icons). It is the mobile operations console for
platform staff: signs in with an **ADMIN** login (`/v1/auth/login` → `/v1/auth/me`
must return `type: ADMIN`; sellers/customers are refused) and uses only
`/v1/admin/...`. Navigation is hidden per `permissions` from `/v1/auth/me`;
the server re-checks every call.

Screens: dashboard (today / moving / delivered, attention tiles, pipeline bar,
revenue + COD outstanding per courier, latest bookings), global search
(`/v1/admin/search`), parcels list with status tabs + detail (update status
through the same state machine as a carrier event with a "force" second step
after `ILLEGAL_TRANSITION`, assign/change AWB, print label via the native print
bridge, cancel with reason, call recipient/seller), barcode scanner, Work hub:
manual bookings (take / AWB + done / done / cancel task), failed deliveries
(retry / return / cancel), pickups (schedule with rider / completed / failed /
cancelled), seller applications (approve with pricing plan / reject), tickets
(reply, internal note, status, priority); sellers list + profile (approve /
suspend / disable, verify bank account); Team (admin users: create Limited or
Super Admin, reset password, suspend / reactivate); notification log; platform
switches (maintenance mode with typed OFFLINE confirmation, force-update
switches for all three apps); sign out.

- Shared files with the other apps (keep identical): `app.css`, `premium.css`,
  `art.js`, `icons.js`, `ux.js`, `fonts/`. Staff-only: `staff.css`, `app.js`.
  No tawk chat and no i18n (staff work in English); no OneSignal.
- Keystore `/root/.leoex/leoex-staff-release.jks` (`STAFFSTORE_PASS` in
  secrets.env), `signing.properties` untracked. Icons: `python3 /root/.leoex/brand/gen_staff_icon.py`.
- Build/publish exactly like the seller app; published at
  `https://leoex.lk/downloads/leoex-staff-<version>.apk` plus the alias
  `leoex-staff.apk`. **Not linked from the public site** — the download link is
  on `/admin/settings` → Mobile app updates (every app row now has a
  "Download newest APK" link) and inside the app under More → Downloads.
- Update wall: `GET /v1/public/app-config?app=staff` (settings
  `apps.staff.*`, seeded + inserted on live 2026-08-30); `newestPublished('staff')`
  reads `public/downloads`.
- Screenshots against a mocked admin API:
  `node /root/.leoex/tools/site-shots/staffshot.mjs <wwwDir> <outDir>` (`SHEET=1`
  also captures the status sheet, `TABLET=1` for 800px).
- Deep links: `https://leoex.lk/admin/shipments/<tn>`, `/admin/sellers/<id>`,
  `/admin/tickets/<id>` open in the app.
- **v1.1.0 (2026-08-30):** the seller page shows everything and edits it:
  documents are opened in-app (`GET sellers/:id/documents/:docId/file` fetched
  with the bearer token — images inline in a sheet, PDFs handed to a viewer app
  through the `openFile` bridge op → `FileProvider` `<applicationId>.files`,
  cache dir `share/`) and approved/rejected (`PATCH …/documents/:docId`);
  "Edit details" covers name/owner/phone/email/plan/settlement cycle/hold
  days/COD mode/courier pick/risk limit (`PATCH sellers/:id`, permission
  `seller.update`); the **Logins** panel lists every seller user
  (`GET sellers/:id/users`) with a padlock to set a new password
  (`POST …/users/:userId/reset-password`, Super-Admin-only `seller.impersonate`;
  ends that user's sessions). Harness: `DOCS=1` captures the document and edit sheets.

### Play Store bundles (AAB)

Google Play accepts only `.aab`, not the APKs above. Build from
`/root/avc-platform` (it holds the untracked `signing.properties` files):

```
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 ANDROID_HOME=/opt/android-sdk
cd /root/avc-platform/apps/customer-android && /opt/gradle/gradle-8.7/bin/gradle --no-daemon bundleRelease
cd /root/avc-platform/apps/seller-android   && /opt/gradle/gradle-8.7/bin/gradle --no-daemon bundleRelease
```

Output: `app/build/outputs/bundle/release/app-release.aab`, copied to
`/www/wwwroot/leoex.lk/playstore/leoex-<app>-<version>.aab` (outside `public/`,
so never web-served) with a backup in `/root/.leoex/aab/`. Same keystores as the
APKs — Play needs a consistent key across updates, so keep using them (or enrol
in Play App Signing with the *current* key). Bump `versionCode` before every
upload; Play rejects a reused code. The customer app's Play package name is
`lk.leoex` (`applicationId` in `app/build.gradle.kts`; the Kotlin `namespace`
stays `lk.leoex.customer`). The sideloaded APKs built before 2026-08-27 were
`lk.leoex.customer` — a different app to Android, so they won't upgrade in place. Verify: `jarsigner -verify <file>.aab`. Play requires `targetSdk` 35 (Android 15)
for new uploads; both apps compile/target 35 (AGP 8.6.1). Targeting 35 makes the
window edge-to-edge on Android 15, so `MainActivity` pads the WebView by the
system-bar insets — don't remove that listener.

Launcher icon / splash for both apps are generated from the brand logo
`/root/.leoex/brand/leoex-logo-master.png` by `/root/.leoex/brand/gen_icons.py`
(adaptive icon: black background + logo PNG in `mipmap-*dpi`, legacy PNGs for
pre-Android-8, `drawable-nodpi/splash_logo.png`). It also writes the Play listing
icon (512) and feature graphic (1024×500) into `playstore/`. Re-run it with
`python3 gen_icons.py customer seller` after replacing the master logo.

## Website brand assets, map and mobile QA

- **Logo**: master at `/root/.leoex/brand/leoex-logo-master.png` (drawn on black).
  `gen_icons.py` there produces the Android icons *and* `apps/web/public/img/`
  `logo.png` (full, transparent), `logo-mark-128.png` (gold mark), `favicon-*.png`,
  `apple-touch-icon.png`. Header/Track/Login use the mark + a typeset wordmark
  (`Logo` in `components/PublicLayout.tsx`); the dark footer uses the full artwork.
- **Delivery-network map** (`components/LankaMap.tsx`): real district geometry from
  Natural Earth 10m, projected by `/root/.leoex/brand/gen_map.py` into
  `components/lanka-geo.ts` (generated — don't hand-edit). Hubs are lat/lon, so add
  one by appending to `HUBS`; routes are hub-name pairs in `LOCAL`.
- **Mobile QA**: `/root/.leoex/tools/site-shots/` has Playwright scripts
  (`npm i playwright@1.47.2 && npx playwright install chromium`, already installed
  under `~/.cache/ms-playwright`). `node ovf.mjs "/,/pricing"` reports any page whose
  scrollWidth exceeds the viewport (the horizontal-scroll bug class); `node shot.mjs`
  screenshots every public page at Pixel 7 + desktop widths into `shots/`.
- **CSS gotcha**: `styles.css` (the portal) defines `.step`, `.stepper`, `.row` etc.
  Marketing rules must be scoped (`.steps .step`, `.reg-steps`) or the portal's
  connector lines and centring leak into the public site.

## Not yet running

- **No SMS, email or push.** All three providers are `noop`. Templates and rules are
  editable, but nothing reaches a phone until a provider is configured.
- **No queue workers.** Booking retries, tracking poll and settlement schedules
  are not automated; manual-carrier parcels sit in the queue until worked.
- **MFA not enforced** for admin accounts.
- **Labels are HTML**, printable from any browser; PDF needs headless Chromium.
- **Customer app has phone+password accounts** (no OTP at sign-up; reset by SMS OTP). No customer push yet — the app polls. Live chat in both apps is tawk.to — agents answer in the tawk dashboard. No iOS builds.

## Before real traffic

1. **Tracking prefix is `LEO`.** It is stamped permanently into every parcel, so
   change it now or not at all:
   `UPDATE system_settings SET value='"XXX"' WHERE key='tracking.prefix';`
2. Rotate the bootstrap Super Admin password.
3. Enforce MFA on admin logins.
4. Configure an SMS provider — customer notifications are the product.
5. Set `CORS_ORIGINS` if any other origin will call the API.
6. Schedule database backups. Nothing is scheduled yet.

## Seller account statement (added 2026-09-07)

`apps/api/src/modules/settlement/account-statement.ts` builds a chronological
statement per seller: SELLER_PAYABLE ledger legs plus approved adjustments,
running balance down the side, and a single "in flight" figure for charges on
parcels still moving so that **closing + in flight = the balance the seller's
app shows**. In flight is computed from the parcels, not derived, and any
difference is reported as `drift_minor` rather than hidden.

- `GET /v1/seller/statement` and `/statement/print` (HTML, no script) —
  seller app `#/statement`, linked from Money and the More menu.
- `GET /v1/admin/sellers/:id/statement` and `/statement/print` (`finance.view`)
  — Sellers → seller → **Statement** tab, with a Print / PDF button.
- `?from=YYYY-MM-DD&to=YYYY-MM-DD` narrows the window; the opening balance is
  everything before `from`.

The Balance check's "seller balance equals ledger payable less exposure" rule
now subtracts in-flight SELLER_MARGIN from the exposure — the three sellers it
used to flag were out by exactly that figure, i.e. the books were right and
the identity was wrong.

## Finance audit fixes (2026-09-07, evening)

Found by a code review of every money path plus SQL cross-checks on the live
data. All deployed.

- **Forced out of DELIVERED** (`tracking/status-apply.ts`): leaving DELIVERED
  by force — to *any* status — now clears `deliveredAt`, reopens the COD row
  and reverses the delivery posting. Postings are generation-aware
  (`LedgerService.persistFresh` / `reverseLatest`: `delivery-42`,
  `delivery-42#2`…) so a parcel delivered → forced back → delivered again
  posts the second delivery instead of being skipped as a duplicate.
- **Cancelled after pickup** is billed like a return (outbound leg per
  `returns.outboundLegBilling`) in the balance, the statement, the settlement
  builder and the ledger (`common/cancel-shipment.ts` posts it when the admin
  cancels). Before, "the delivery charge stands" was a message with no money
  behind it.
- **Settlements can be voided** (`POST settlements/:id/void`, Seller
  settlements → Void) — FAILED releases the parcels, adjustments and period.
  PAID is never voidable.
- **Record cash** requires `adjustment.approve` on both the button and the
  route, is idempotent (`Idempotency-Key`), and refuses a reference already
  booked for that seller.
- **COD reopen** returns a collected row to COLLECTED (matchable), not PENDING.
- **Carrier payments**: `NETTED_OFF_COD` cannot exceed the COD the carrier
  holds and is refused for carriers that already keep freight out of
  remittances; a concurrent duplicate reference is a 409.
- **Dashboard money** (`/v1/admin/dashboard.money`) is null without
  `finance.view`; the web and staff app leave the section out. COD held per
  carrier now comes from the ledger, the same source as Revenue.
- **Owed to sellers** is gross (positive balances only) everywhere, with
  `seller_receivable_minor` for the other direction.
- **Seller money** totals and "who owes most" ordering cover every seller,
  not the first page. Per-seller revenue and account breakdown are withheld
  from desks without `finance.view` (`sellers/:id`, `sellers/:id/account`).
- **Seller payout screen**: "waiting on the carrier" counts collected COD
  only; FAILED parcels are no longer "still out for delivery".
- **Balance check** gained: `recipient_pays_collected` (relabels
  pre-2026-09-05 prepaid parcels as sender-paid; lists real shortfalls),
  `delivered_flag_consistent`, `carrier_cod_receivable_not_negative`, and a
  `scan_complete` warning when any scan hit the 5 000-row cap. Reversed
  postings no longer count as posted.

## Bluetooth roll printers (seller app 2.9.0 — 2026-09-12)

A counter printer — the MP58-16 and every ESC/POS clone of it — is **not** an
Android print service. It is a serial port over Bluetooth that accepts raw
ESC/POS bytes, so the system print dialog cannot see it: before this, a shop
with the printer paired and switched on was offered "Save as PDF" and nothing
else. Printing now takes one of two roads, decided by whether a printer has
been chosen on the app's **More → Receipt printer** screen.

### The road through Bluetooth

1. **The server builds the document, not the phone.**
   `apps/api/src/modules/labels/print-doc.ts` turns the same `ReceiptData` /
   `LabelData` the HTML templates use into ordered blocks — `text`, `row`
   (label left, amount hard right), `heading`, `rule`, `feed`, `barcode`,
   `qr`, `cut` — already wrapped to the paper's column count.
   - `GET /v1/seller/shipments/:tn/receipt/print?width=58|80&reprint=1`
   - `GET /v1/seller/shipments/:tn/label/print?width=58|80`
   Both carry the existing permissions (`shipment.read`, `label.print`) and the
   label keeps its waybill gate. **Layout lives here on purpose**: wording,
   column widths and wrapping then deploy with the API instead of waiting for
   a Play Store release.
2. **The app encodes.** `apps/seller-android/.../www/escpos.js` turns blocks
   into bytes in one of two modes:
   - **text** — the printer's built-in font. ~1.4 KB for a full receipt, crisp,
     and limited to ASCII.
   - **image** — the lines are drawn on a canvas with the phone's own fonts and
     sent as a `GS v 0` raster in 128-row bands. ~70 KB, a few seconds slower,
     and the only way Sinhala or Tamil reaches paper at all.
   `auto` (the default) picks image mode when the server set `complexScript`,
   which it does as soon as any field holds a character outside printable
   ASCII. Barcodes and QR codes are always the printer's own commands in both
   modes — sharper than a bitmap and a fraction of the bytes.
3. **The shell sends.** `BtPrinter.kt` opens an RFCOMM socket on the Serial
   Port Profile, writes in 256-byte chunks with a 12 ms pause, waits 600 ms for
   the buffer to drain, and closes. A connection is opened per job, never held.

### Code 128 does not fit on 58 mm paper, and the printer will not say so

The symbol is `11 x len + 35` modules, plus the 10-module quiet zone a scanner
needs on each side. A 15-character tracking number is therefore **220 modules —
440 dots at the usual two dots per module, on paper 384 dots wide**. An ESC/POS
printer does not scale a barcode to fit: it refuses to print one wider than the
head, so the receipt comes out with a blank gap and no error anywhere.

`barcodeModule(value, dots)` in `print-doc.ts` picks the widest module that
fits (1–4) and the server puts it on the barcode block; `escpos.js` must never
hardcode `GS w`. At 58 mm a tracking number lands on module 1 (a 0.125 mm bar
at 203 dpi), so the bars are printed taller to give a hand scanner more to work
with, and the QR beside it carries the same number. An 11-character carrier
waybill still gets module 2. `print-doc.test.ts` asserts every emitted barcode
fits `doc.dots` — this is the same failure `code128.ts`'s `maxWidth` exists to
prevent on the sheet label, and it came back on the new path.

### Things that will look like bugs and are not

- **`createRfcommSocket(1)` by reflection.** Many of these printers publish no
  SDP record, so the documented `createRfcommSocketToServiceRecord` finds no
  channel and fails. Channel 1 is what they all listen on. The fallback is the
  difference between the printer working and not — do not "clean it up".
- **Closing too early truncates the print.** Anything the printer has not
  consumed when the socket closes is discarded. A receipt that ends mid-line is
  almost always `DRAIN_MS`, not the encoder.
- **A failed connect must close its socket.** The SDP route failing is the
  normal case for these printers, and an abandoned RFCOMM socket to the same
  device makes the next connect fail with "device or resource busy" — so the
  channel-1 fallback would be defeated by the attempt that ran a millisecond
  before it, on exactly the printers the fallback exists for.
- **Discovery starves the radio.** `cancelDiscovery()` before connecting, or a
  connect hangs for thirty seconds and then fails.
- **Pairing is Android's screen, not ours.** Scanning would mean asking for
  `BLUETOOTH_SCAN` and, on most versions, location — to rebuild a screen every
  user already knows. The app lists bonded devices and opens
  `Settings.ACTION_BLUETOOTH_SETTINGS`. Manifest asks for `BLUETOOTH_CONNECT`
  (API 31+) plus the legacy pair capped at `maxSdkVersion 30`.
- **Device class is useless for filtering.** Cheap printers report class 0, so
  the list is sorted with likely printers first rather than filtered — filtering
  hides the printer the shop just bought.

### The bridge became two-way

The push bridge was fire-and-forget. Printing cannot be: connecting takes a
second or two and fails in half a dozen ways the user must be told about. Each
request now carries an `id`; `MainActivity.reply()` answers by evaluating
`window.__native({…})` in the main frame (our own bundle — the framed chat
widget cannot see it). Unanswered requests time out rather than leaving a
button disabled forever. Ops: `btStatus`, `btDevices`, `btPermission`,
`btSettings`, `btPrint`. The web app gates on the user agent
(`LEOEX-Seller/2.9+`), so an older APK silently keeps the print dialog.

### The printer screen

`#/printer`, reached from **More → Receipt printer**. Choose a paired device,
58 or 80 mm paper, text/picture mode, and three switches: use this printer,
print the bill automatically after booking, send the cutter command (off — a
pocket printer has no blade). **The test page is the important button**: it
proves the paper width, the column count, the reversed strip and the barcode
in one strip, before a customer is standing at the counter.

### Looking at output without spending paper

- `node /root/.leoex/tools/site-shots/rollprint.mjs 58 out.png` runs `escpos.js`
  in a real browser, decodes the `GS v 0` bands back out of the byte stream and
  writes them as a PNG — what the print head would actually burn.
  `DOC=<file.json>` renders a document dumped from `buildReceiptDoc`.
- `node /root/.leoex/tools/site-shots/printershot.mjs <outDir> chosen empty
  denied offline web` screenshots the printer screen with a faked native shell,
  so every state can be checked without an APK on a phone.
- `apps/api/src/modules/labels/print-doc.test.ts` asserts nothing overflows the
  column count and that both amounts, the reprint stamp and the barcode
  fallback are right (17 tests).

### From a browser — leoex.lk/app (2026-09-16)

The same bundle at `/app` now prints to the roll printer itself, without the
APK. `www/webprint.js` moves escpos.js's bytes through one of two browser doors:

- **Bluetooth printer** — Web Bluetooth (BLE). Chrome/Edge on Android, Windows,
  macOS. Most MP58 clones are dual-mode and publish a GATT serial service; the
  known ones (`18f0/2af1`, ISSC `49535343…`, `ff00`, `ffe0`, `fff0`, `ae30`,
  `fee7`, Nordic UART, `e7810a71…`) are listed in `BLE_SERVICES`. A printer on
  an unlisted service connects and answers `NO_SERVICE` — add its UUID there.
  Writes start at 180 bytes and drop to 20 on the first refusal.
- **Paired or USB printer** — Web Serial. A classic-Bluetooth (SPP) printer
  already paired with a computer, or a USB one. Chrome/Edge on a computer.
- **Safari and Firefox have neither** and are told so.

A chosen printer is saved with `transport: 'ble' | 'serial'`; `printer.ready()`
routes it to `WebPrinter` instead of the native bridge. The browser only opens
its chooser inside a tap, so `warmPrinter()` connects **before** the document
is fetched; after a reload without `getDevices()` the first Print tap reopens
the chooser, and the automatic bill after booking answers `RECONNECT` instead.
Needs HTTPS and a Permissions-Policy that does not deny `bluetooth`/`serial`
(the site's does not).

Check without a printer: `node /root/.leoex/tools/site-shots/webprintcheck.mjs
<outDir>` stubs both APIs with a byte-recording MP58, drives the real screen and
a real bill, and asserts the bytes are exactly escpos.js's (17 checks).
Deploy is the seller www rsync + `node ops/build-app-web.mjs seller` on the
live root; the APK loads webprint.js too, where it reports no support.

### Still to do

The staff app (`apps/staff-android`) prints through the same `printHtml`
bridge and was **not** given the Bluetooth path. Wiring it is a copy of
`escpos.js`, the `BtPrinter.kt`/bridge ops, and the `#/printer` route; the API
endpoints it would need are the admin ones, which do not yet have a `/print`
twin.

## Carrier waybills — printing the label Daraz drew (2026-09-12)

Daraz Express issues its own waybill and its hub will not act on anything else.
The parcel moves because a DEX scanner reads a DEX number, so the seller has to
put *their* number on the box. Staff upload the PDFs; the seller prints them.

### Taking them in

**Admin → Orders & delivery → Carrier waybills** (`/admin/waybills`,
`shipment.assign_awb`). Drop one PDF per parcel, or a single Daraz bulk print
of fifty — both work.

1. `waybill-fields.ts` reads the page **by position**, not by cutting up a flat
   string. Each field is on its own line at a known column, so a name and the
   address under it stay two things. It pulls the waybill number, our order
   number, the hub routing code, COD and its amount, the service, weight,
   quantity, description, delivery type, and both parties.
2. The page is matched to a parcel by our order number, falling back to the
   filename when it is one (`LEO-2026-000035.pdf`).
3. It is split into a PDF of its own with pdf-lib, so one seller downloads
   their own parcel's waybill and nobody else's, and stored under `waybills/`.
4. It is rendered once to read the carrier's **QR payload** off the pixels, and
   the fields and that payload are stored on the row. Printing is then a
   database read: no PDF is opened, nothing is rendered.
5. **The waybill number is recorded** through `AdminService.assignAwb` — the
   same path the manual screen uses, so the clash check, the manual-queue
   close, the label version bump and the audit trail are the same. That is what
   lifts the seller's label gate.

Every page is attempted even when an earlier one fails: a bulk print where one
parcel was cancelled files the other forty-nine and says which it could not
place.

### Taking them off again

**Remove** on a row clears one; **Clear all** clears the lot behind a typed
`CLEAR`. Both delete the stored PDF — keeping the bytes of a waybill nothing
can reach would fill the disk to no end, and the page can be downloaded from
the carrier again. The audit line stays.

**The carrier's number stays recorded against the shipment.** A label may
already be on a parcel carrying it, and forgetting it here would silently close
that parcel's route back to the carrier.

### Giving them back out

- `GET /v1/seller/shipments/:tn/waybill` — the PDF as the carrier issued it, as
  an attachment with a sandboxing CSP. The app hands it to Android's own print
  flow through a FileProvider, which is how it reaches a 100 mm label printer.
  **That is the right way to print a carrier waybill at volume.**
- `GET /v1/seller/shipments/:tn/waybill/print?width=58|80` — the same waybill
  **set again** for a roll printer. The carrier's page is not sent as a
  picture; see below.

### Why the page is re-set rather than printed

A Daraz waybill is A6 and does not survive being squeezed onto a 58 mm roll.
Measured, not guessed — rendering the real page and reading the pixels back:

| Paper | Dots | Daraz Code 128 | Daraz QR | 7 pt text |
|---|---|---|---|---|
| 58 mm | 384 | unreadable | reads | about 2 mm |
| 80 mm | 576 | unreadable | reads | about 3 mm |
| 100 mm label | 832 | **reads** | reads | legible |

So for a roll the details are lifted off and printed again, in the order
someone handling the parcel reads them: **the hub sort code first** (a sorter
reads nothing else, and the carrier sets it larger than their own name), then
who it goes to, then what the rider collects, then the codes.

What the carrier's systems act on is carried through untouched:

- the **waybill number** in the bars — across the paper when a module gets two
  whole dots, and turned ninety degrees when it does not, which for a
  nineteen-character number means sideways at 58 mm and across at 80 mm;
- their **QR payload**, decoded off their page at upload and reprinted at about
  40 mm (`qr-raster.ts`) — decoded, never reconstructed from the fields beside
  it, because the order they pack it in is theirs;
- their **routing code** in the clear, whole. It comes in at least four shapes
  (`L-DGN-D2`, `L-ABL-D2`, `L-GAM-D1-3`, `L-JetexB-F1`), one mixed case, so it
  is found by font size rather than by a pattern tight enough to describe only
  today's. **A page read as `L-GAM-D1` when it says `L-GAM-D1-3` is the right
  hub and the wrong lane, and nothing downstream would notice.**

Two judgements worth keeping:

- **Money is stated the carrier's way.** A parcel their system calls prepaid
  carries no amount, whatever our own booking says — their rider acts on their
  instruction, and a number there is a customer asked for money they do not owe.
- **The address says each part once.** The carrier repeats the city and area
  inside the street line and again under it; one real address came to six lines
  saying four things. Parts are de-duplicated in the carrier's own order,
  nothing reordered and nothing added.

A 58 mm strip comes to about 21 cm: the details (about 8 cm), the 40 mm QR with
its quiet zone (5 cm), the sideways barcode (6.6 cm) and the captions. Dropping
the sideways barcode would save 6.6 cm, and the QR alone carries what a hub
needs — that is a call for whoever buys the paper.

### Checking it without writing anything

```
cd /www/wwwroot/leoex.lk/apps/api
node --env-file=.env --import tsx prisma/check-waybills.ts "/path/to/pdfs"
```

Reads every PDF in a folder, resolves each to a parcel, prints what it found
against what is already recorded, and renders one page — all read-only. Run on
2026-09-12 against six Daraz PDFs, every extracted waybill number matched what
staff had typed in by hand, including the second format (`DRZ-B-DM-00026213`
alongside `LK-DM-DEX-031849621`).

`prisma/backfill-waybill-fields.ts` fills `fields` and `qrText` on rows filed
before those columns existed, and re-reads the routing code. Safe to re-run;
`--force` re-reads every row.

### Dependencies this added

`pdfjs-dist` (Apache-2.0, text and rendering), `pdf-lib` (MIT, page splitting),
`@napi-rs/canvas` (MIT, prebuilt, no system libraries) and `jsqr` (Apache-2.0,
reading the carrier's QR back off the rendered page). Deliberately not MuPDF,
which is AGPL and would need a commercial licence here. **A deploy now needs
`npm install` on the live tree**, not just the rsync, and `prisma generate`
must be run with the live tree's own binary (`./node_modules/.bin/prisma`, not
`npx` from `/root`, which fetches Prisma 7 and has no `generate`).

### LEOEX logo, and nothing on their page left out (2026-09-16)

The owner's rule for the roll strip: the carrier's data does not change, and
the LEOEX logo goes on it. So the strip now opens with the wordmark
(`labels/brand-raster.ts` decodes the 1-bit PNG in `brand-logo.ts` by hand and
resamples it to 72 % of the paper, with clear paper above and below), and it
prints every field the Daraz page has: `Sales_order 3PV`, service / delivery
type, `Qty`, the description **as printed even when it is their placeholder
"1"**, `Tracking Number`, `Order Number`, `AWB Print Date`. Still deliberate:
the address says each comma-separated part once (nothing lost, see `tighten`),
and a bare COD amount gets `Rs.`.

**Parser bug fixed on the way — a wrapped recipient name lost its second
line.** LEO-2026-000040 prints "Mrs M H Nanda Sunil" and, under it in the name
column, "Padmalatha" — four points above the first address line, so the column
walk skipped it and the strip named the wrong person. `party()` now follows the
name's own column down. Re-read stored rows with
`STORAGE_DIR=/www/wwwroot/leoex.lk/storage node --env-file=<live .env> --import
tsx prisma/backfill-waybill-fields.ts --force` (without `STORAGE_DIR` it runs
from the source tree and reports every page "gone").

Checked on all six PDFs in `/www/wwwroot/leoex.lk/daraz waybilles`: every
parsed field is a substring of the page text, the printed QR decodes to the
carrier's exact payload, and the printed sideways Code 128 decodes to their
AWB with a valid checksum (2 dots a module).

**Bars ran together on the real MP58 (2026-09-16, same day).** A thermal head
burns about a dot wider than the bitmap, so two-dot modules with exact bar
widths printed as a smear. The waybill barcode is now three dots a module with
every bar printed one dot thin (`inkSpread` in `rotated-barcode.ts`): narrowest
bar 2 dots, narrowest gap 4. The bar-to-bar pitch is unchanged, so it decodes
the same; the strip is about 3 cm longer (barcode ~10 cm along the roll).
**Still did not scan (2026-09-16, later).** Now: digits packed into Code 128
set C (`encodeCompact` in `code128.ts` — `LK-DM-DEX-…` is 211 modules instead
of 244, `DRZ-B-…` 189), **four dots a module** sideways, bars a dot thin, bars
half the paper wide (`SIDEWAYS_MODULE_DOTS` in `print-doc.ts`). Chosen by
decoding candidates with ZXing (zxing-wasm) through a simulated thermal head
(bar spread 0-2 dots, feed jitter at data-band boundaries) and a blurred,
under-sampled phone camera: sideways 3-dot plain B read 44-100 %, sideways
4-dot packed 94-100 % in every case, across the paper at 2 dots (fits only
for `DRZ-B-…`) 0-67 %, fractional-module across 0-33 %. Across is therefore
not used on 58 mm.

The receiver block is now its own reversed bar ("RECEIVER / DELIVER TO") with
name, phone and address all at double size, closed by a second bar. That and
the 4-dot barcode make a strip about 30 cm long.

**Bars splitting into lines — the real cause (2026-09-16, later still).**
`escpos.js` sends a bitmap in 128-row bands and a cheap printer stops between
bands; where it restarts it leaves a hairline. Sideways bars run the same way
as that hairline, so a stop inside a bar split it in two. `splitAtGaps()` in
`rotated-barcode.ts` now cuts the barcode into raster blocks of at most 120
rows, each cut in the middle of a white gap, so the app's banding restarts per
block and every stop lands on white paper. No app update needed — the pieces
come from the server. With that fixed the owner asked for it smaller: 3 dots a
module, bars 40 % of the paper (`SIDEWAYS_*` in `print-doc.ts`), ~8.5 cm.
ZXing through a simulated printer that leaves a hairline at every band
restart: 3-dot split 83-100 %, 3-dot unsplit 50-100 %, 4-dot unsplit
50-92 %, 2-dot split 0-92 % (too small).

## WhatsApp notifications — webchat.lk (added 2026-09-13)

A second notification channel, and the first one that lives on another server.
`https://webchat.lk` is a Laravel + Baileys service that holds a WhatsApp
session, the message templates and the send history. It owns no delivery data;
this platform owns all of it. So the bridge has two halves pointing in opposite
directions.

| Half | Direction | Where |
| --- | --- | --- |
| Lookups | webchat.lk → LEOEX | `apps/api/src/modules/whatsapp/whatsapp.controller.ts` |
| Status pushes | LEOEX → webchat.lk | `whatsapp-queue.ts` (enqueue) + `whatsapp.service.ts` (drain) |
| Staff surface | admin panel → webchat.lk | `whatsapp-admin.controller.ts` |

### The two tokens

Named from the *service's* point of view so both codebases read alike:

| Env key | Who holds it | What it protects |
| --- | --- | --- |
| `WHATSAPP_OUTBOUND_TOKEN` | webchat.lk presents it to us (it calls it `DELIVERY_API_TOKEN`) | our four lookup endpoints |
| `WHATSAPP_INBOUND_TOKEN` | we present it to webchat.lk | issued by that service |

Both live only in `apps/api/.env` (root:www 0640), never in the repository and
never in the database. Generate ours with
`echo "leoex_wa_$(openssl rand -base64 36 | tr '+/' '-_' | tr -d '=')"`.
`WHATSAPP_SERVICE_URL` must be https with no credentials or it is ignored in
favour of the documented default — the inbound token travels on every request, so
a mistyped host would be handed the secret. Dispatch is off until
`WHATSAPP_INBOUND_TOKEN` is set, and `WHATSAPP_ENABLED=false` turns it off again
without removing the tokens.

### Half 1 — what the service may read

Base URL: **`https://leoex.lk/v1/integrations/whatsapp`**

| Endpoint | Answers |
| --- | --- |
| `GET /deliveries?phone=&status=active` | `{ "deliveries": [...] }`, newest movement first, 20 by default and 50 at most |
| `GET /deliveries/tracking/{tracking}` | one delivery — our number or the carrier's AWB — else 404 |
| `GET /deliveries/order/{order}` | one delivery by `orders.sellerReference` (or our order id), else 404 |
| `GET /customers?phone=` | one recipient record, or a sender if no parcel was ever addressed to that number, else 404 |
| `GET` / `HEAD` on the base URL | reachability probe, no token, never a 5xx |

Field names are the service's, not ours (`delivery-payload.ts`), because it maps
by name and a rename here silently blanks a message. Two of them are permanently
null and deliberately so: we hold no delivery-time window (the carriers do not
commit to one) and no delivery rider — the only rider we record is the one who
*collected* the parcel, and publishing their number to recipients would be wrong
twice over.

**`customer` in that payload is the recipient**, because the recipient is who the
WhatsApp message goes to. Our own `customers` table holds senders (see "Customer
/ recipient split"); a sender's phone is still matched on `GET /deliveries` — a
shop asking after its own consignment is as likely a question — but the party
named in the payload is always the one the message is about, and `customer_id` is
always a `recipients.id`.

**Phone matching is the part that silently breaks.** The service sends
international digits with no plus (`0771234567` arrives as `94771234567`); rows
here hold `0771234567`, `+94 77 123 4567` or `771234567` depending on when they
were typed. `phoneLookupValues` normalises and then asks for every stored shape.
A raw string comparison misses every time.

Customer numbers must not reach a log. The API masks them
(`redactQuerySecrets` in `common/filters.ts`, `maskPhone` in `common/phone.ts`),
and because nginx's log format is fixed in the http context where a per-site
include cannot reach it, the bridge has its own location in
`extension/leoex.lk/leoex-api.conf` with `access_log off`.

### Half 2 — pushing a status change

Every status change is queued in `whatsapp_dispatches` **inside the transaction
that moves the parcel**, then drained by a timer in `WhatsAppService` (15 rows
per pass every 15 seconds, which stays inside the service's shared limit of 60
requests a minute). Nothing waits on a network inside a request, and a status
change that rolls back can never have notified anybody. The full delivery record
travels with the push, so the service does not call back for it.

Nine places mutate a shipment's status, and all nine enqueue:

| Where | Status |
| --- | --- |
| `tracking/status-apply.ts` | every carrier webhook, tracking poll, operator update and bulk update |
| `orders.service.ts` | CONFIRMED at booking |
| `seller-ops.controller.ts` | RETURN_REQUESTED, OUT_FOR_DELIVERY (seller's failed-delivery decision), PICKUP_REQUESTED |
| `admin-ops.controller.ts` | OUT_FOR_DELIVERY, RETURN_REQUESTED, CANCELLED (ops' failed-delivery decision) |
| `admin-money-ops.controller.ts` | PICKED_UP when a pickup manifest completes |
| `common/cancel-shipment.ts` | CANCELLED |

A rebook changes carrier, not status, and so does not notify.

The service has exactly twelve status names and one template each, so the
mapping in `whatsapp-status.ts` is a closed table. Three of our statuses
announce nothing: `PICKUP_REQUESTED` and `RETURN_REQUESTED` are internal
decisions and `RETURNING` is a parcel that has not arrived back yet — calling
that "returned to sender" would be untrue. They are still written as SKIPPED
rows, which is what lets the reconciliation sweep tell "nobody told the bridge"
from "the bridge decided not to send". A lookup still describes them, one step
back (`reportedServiceStatus`).

Responses are classified once, in `whatsapp-client.ts`: `queued: false` is a
deliberate skip (switched off, duplicate, rate-capped, no template or phone) and
is never retried; 401, 404 and 422 are dead ends; 429, 5xx, timeouts and network
errors back off over six attempts spread across about two hours. A row is also
skipped if a *later* status for the same parcel has already gone out — telling
someone their parcel is in transit after telling them it was delivered is worse
than saying nothing.

Every five minutes the drain also sweeps: a parcel the bridge already knows whose
current status differs from its last dispatch row gets one queued. It only looks
at parcels that already have a row, which is what stops it announcing the entire
back catalogue the first time it runs.

### Staff surface

| Endpoint | Permission |
| --- | --- |
| `GET /v1/admin/whatsapp/health` | `shipment.read` — for a connection indicator; cached 60 s so a dashboard cannot eat the rate budget |
| `GET /v1/admin/whatsapp/dispatches?tracking_number=` | `shipment.read` — what we told the service and what it said |
| `POST /v1/admin/whatsapp/message` | `ticket.manage` — "message this customer"; the number comes from the parcel, never typed |

No web UI is wired to these yet.

### A payload the service trusts

Because we attach `delivery` to every push, **the service does not look the
tracking number up at all** — it messages the phone in our payload and says what
our payload says. Proved the hard way on 2026-09-13: a queue row inserted by hand
for a fake tracking number, with a delivery payload copied from a different
parcel, produced `202 {"queued":true,"message_id":3}` and a "delivered" WhatsApp
to a customer whose parcel was still `CONFIRMED`. Without the `delivery` key the
same call had returned 404 an hour earlier, which is what made the mistake look
safe.

The dispatcher now compares the row's tracking number with the one on the
shipment it builds the payload from, and refuses to send when they disagree —
rows written by this app always agree, so a mismatch means the row was
hand-written or corrupted. `whatsapp_dispatches` id 1 is that probe, annotated in
its own `errorMessage`.

The corollary for anyone testing by hand: a push with a `delivery` key sends a
real message about whatever that key says. Test with `GET /health`, with a row
the app itself enqueued, or with a status the mapping deliberately skips —
never with a hand-written payload.

### Proving the callback without sending anything

A push that omits `delivery` makes the service call back into this app, which is
the only way to test that its `DELIVERY_API_TOKEN` and `DELIVERY_API_BASE_URL`
are right. Use a tracking number that does not exist: the service has to ask us
to resolve it, we answer 404, and no message can be sent because there is no
parcel.

```
curl -sS -X POST https://webchat.lk/api/delivery/status-changed \
  -H "Authorization: Bearer $WHATSAPP_INBOUND_TOKEN" -H 'Content-Type: application/json' \
  -d '{"tracking_number":"LEO-2026-999999","status":"delivered"}'
grep -a "WhatsAppLookup" /www/wwwroot/leoex.lk/logs/api.log | tail
```

Read the result from *our* log, not theirs: `→ 404` means the base URL and the
token are both right; `401 INVALID_TOKEN` means the token is wrong; **nothing at
all** means the base URL is wrong or unset, which is what it said on
2026-09-13 (`grep -c integrations/whatsapp` over the whole nginx access log: 0).
Because that location has `access_log off`, the app logs every lookup itself
under `WhatsAppLookup` with the number masked — otherwise a *successful*
callback leaves no trace anywhere and "did the service ever call us?" cannot be
answered.

### The wire format is an agreement, not a convention

The bridge is given `0771234567` — ten digits, leading zero — and converts to
E.164 itself. Nothing but `WIRE_PHONE_FORMAT` in `delivery-payload.ts` and the
test that names it holds that agreement between two codebases on two servers.
The payload builder asserts it: a number we could canonicalise and then failed
to emit in that shape throws rather than being sent.

### Phone numbers at rest (audited 2026-09-13)

18 of 116 stored numbers were not canonical: `782552895` (no leading zero, 14
rows), `940766060771` (country code in front of the zero), and two `+94 …`
strings. Everything that looks a number up had to compensate, and anything that
forgot found nothing.

`canonicalPhone` is now applied **on write** — `withCanonicalPhones` at the
booking entry (which also covers a parked draft, replayed later), the customer
list, the ops shipment edit and the seller's address correction — so new rows
cannot re-dirty. For the existing rows:

```
node --env-file=apps/api/.env --import tsx apps/api/prisma/backfill-phones.ts          # dry run
node --env-file=apps/api/.env --import tsx apps/api/prisma/backfill-phones.ts --apply
```

Two of the 18 are **collisions, not updates**: `recipients` is unique on
(companyId, phone) and `customers` on (companyId, sellerId, phone), so
normalising lands on a row that already holds the canonical number — the same
party, twice. Those are merged: orders and addresses move to the survivor (a
registered row first, then the already-canonical one, then the oldest), blank
fields are filled from the loser, the loser is deleted. That is a change to
business records, so it needs a decision, not a deploy. `users.phone` and
`sellers.phone` are deliberately out of scope: a merge there means merging
logins, sessions and grants.

### Deploying it

The queue table must exist before the new code runs, or every status change
fails on an insert into a missing table. Migrate first, restart last:

```
cd /www/wwwroot/leoex.lk/apps/api \
  && export $(grep MIGRATE_DATABASE_URL /root/.leoex/migrate.env | sed 's/MIGRATE_DATABASE_URL=/DATABASE_URL=/') \
  && npx prisma migrate deploy
cd /www/wwwroot/leoex.lk && npm run db:generate && npm run build && systemctl restart leoex-api
nginx -s reload   # only for the access_log rule; the endpoints work without it
```

Checks that do not send anything: `GET /v1/integrations/whatsapp` with no token
(200), any lookup without a token (401), and
`select status, count(*) from whatsapp_dispatches group by status`.

## Delivery map — one pin per branch (2026-09-15)

`/admin/delivery-map` (`apps/web/src/components/BranchMap.tsx`) used to merge
every branch sharing a coordinate into a single marker with a count. Since no
branch carries its own coordinates — onboarding captures a street line and a
city, so `resolveBranchPoint` falls back to the city centre — that hid four
Colombo partners behind one dot, and the owner read the map as "branches
missing". Each branch now gets its own pin; branches on one coordinate are
fanned around it by `apps/web/src/components/pin-fan.ts`, which returns **screen
pixel** offsets applied through the icon anchor. Pixels rather than a
geographic nudge: the fan is then the same size at every zoom and invents no
precision the data does not have. `.pin-hub` marks the shared point so a ring of
four still reads as one city. Tests: `pin-fan.test.ts` (offsets distinct, ≥19px
apart, fan stays compact).

The other half of the same complaint was **data**: the 71 towns added on
2026-09-01 had no coordinates at all, so a branch in one of them could not be
pinned and only appeared in the "could not be pinned" note (Amasha Bookshop's
Mahara branch). 70 are now filled in `apps/api/prisma/data/lk-cities.json`
(OpenStreetMap; Moronthuduwa still has none). Push them to a database with the
idempotent seed — it only fills coordinates that are empty:

```
cd /root/avc-platform/apps/api && node --env-file=/www/wwwroot/leoex.lk/apps/api/.env \
  --import tsx prisma/seed-cities-lk.ts
```

No API restart is needed: the map endpoint reads `cities` on every request.

## Windows desktop apps (added 2026-09-20)

`apps/desktop` builds two Windows installers from one Electron shell: **LEOEX
Admin** (opens `/admin`) and **LEOEX Seller** (opens `/app/`, with the printer
choosers wired up). The shell is a window onto the live site — the pages are not
bundled, so both apps update whenever the site deploys. An installer is only
rebuilt when the window itself changes. Full detail: `apps/desktop/README.md`.

**Build and publish:**

```
cd /root/avc-platform/apps/desktop && npm install && npm run build
rsync -a --chown=www:www dist/LEOEX-*-Setup-*.exe /www/wwwroot/leoex.lk/public/downloads/
```

Then bump `DESKTOP` in `apps/web/src/pages/site/Home.tsx` and the `apps` list in
`DesktopAppsCard` (`apps/web/src/pages/admin/Settings.tsx`) — both name the file
by version, so a stale entry offers a file that is not there. Rebuild the web
bundle afterwards.

The seller installer is on the public download section; the admin one is only
linked from **System settings → Desktop apps**, because it is a staff tool and
has no business on a page aimed at customers.

**No wine on this host, on purpose.** electron-builder's own NSIS stage runs the
half-built installer under wine to emit the uninstaller. `scripts/build-installer.mjs`
does it in two native steps instead — `electron-builder --dir` to pack (with
`signAndEditExecutable: false` and `scripts/after-pack.cjs` applying the icon and
version block through resedit), then the Linux `makensis` on `installer/leoex.nsi`.
`apps/desktop` is excluded from the root workspaces (`"!apps/desktop"`) so a
`npm install` on the live tree never pulls Electron down.

**The installers are unsigned** — SmartScreen shows "More info → Run anyway" on
first launch until a code-signing certificate is bought and wired in.

### Test checklist (needs a real Windows PC)

The build host is headless and has no GTK, so the shell cannot be started here.
Before handing either installer to anyone, on Windows 10/11 64-bit:

1. Install; check the Desktop and Start Menu shortcuts carry the LEOEX icon, not
   Electron's atom, and that Settings › Apps lists "LEOEX Admin/Seller 1.0.0".
2. Launch: the window opens on the login page, the title bar reads LEOEX, and
   there is no address bar. Alt reveals the menu.
3. Sign in, resize and move the window, quit, relaunch — it reopens where it was.
4. **Print a receipt and a label.** They open in their own window; check the
   document prints. `printable.ts` calls `window.print()` on that window — if
   nothing happens, Ctrl+P or File → Print is the fallback and the print path in
   the shell needs looking at.
5. Seller only: Settings → printer → pick a device. The chooser is a dialog
   listing COM ports (a Bluetooth printer paired in Windows is one of them).
   Print a bill and check the paper.
6. Pull the network cable: the offline page appears with a working "Try again".
7. Click an external link (Terms, leoex.lk) — it must open in the real browser,
   not inside the app.
8. Double-click the desktop icon twice: the second must raise the first window,
   not open a second copy.
9. Uninstall from Settings › Apps and check Program Files and both shortcuts go.

## macOS desktop apps (added 2026-09-20)

The same two shells, built for **Apple Silicon** (`arm64`, macOS 11+). Built and
signed on this Linux host; `apps/desktop/README.md` has the detail.

```
cd /root/avc-platform/apps/desktop && npm install && npm run build:mac
rsync -a --chown=www:www dist/LEOEX-*-arm64.zip /www/wwwroot/leoex.lk/public/downloads/
```

Add `--arch x64` to `scripts/build-mac.mjs` for an Intel Mac. Then bump the file
names in `Home.tsx` (`DESKTOP`) and `Settings.tsx` (`DesktopAppsCard`) and
rebuild the web bundle, same as the Windows ones.

**Signing is not optional on Apple Silicon.** An unsigned Mach-O does not warn —
it refuses to launch. electron-builder cannot sign on Linux, so `build-mac.mjs`
signs every build with [rcodesign](https://github.com/indygreg/apple-platform-rs)
(installed at `/root/.leoex/tools/rcodesign/rcodesign`), ad-hoc by default. An
ad-hoc app runs but Gatekeeper still stops the first launch.

**To remove that stop**, re-sign with the Developer ID and notarise. The owner
runs this — the certificate and the App Store Connect key never leave their
machine:

```
! cd /root/avc-platform/apps/desktop && node scripts/sign-mac.mjs seller \
    --p12 ~/.leoex/apple/developer-id.p12 \
    --p12-password-file ~/.leoex/apple/p12.pass \
    --api-key ~/.leoex/apple/appstoreconnect.json
```

The header of `scripts/sign-mac.mjs` says how to produce both files. Repeat for
`admin`, then rsync the zips as above.

### Test checklist (needs a real Mac)

1. Unzip, drag the `.app` into Applications, open it. Unsigned-but-notarised or
   ad-hoc, the first launch is held: System Settings → Privacy & Security →
   "Open Anyway". After notarisation this step should disappear entirely — that
   is the thing to check.
2. The Dock icon is the LEOEX mark, not the Electron atom, and the menu bar
   reads "LEOEX Admin/Seller" with About, Hide and Quit under it.
3. Sign in; ⌘R reloads, ⌘P prints, ⌘Q quits, ⌘W closes a receipt window.
4. Print a receipt and a label; they open in their own window.
5. Seller only: pair the MP58 in System Settings → Bluetooth first, then pick it
   in the app. macOS prompts once with the Bluetooth reason string. Print a bill.
6. Resize, quit, reopen — the window comes back where it was.
7. Pull the network: the offline page appears with a working "Try again".
8. Open a second copy from Launchpad: it must raise the first window.

## Seller earnings report + finance fixes (2026-09-21)

**Earnings** — what a shop made with LEOEX, by month or day. Engine
`modules/settlement/earnings.ts` (pure, tested in `earnings.test.ts`), loader
`earnings.service.ts`. Commission (SELLER_MARGIN) counts on the delivery day;
costs are COD fees plus, on parcels that came back, the return fee and the
outbound-leg slice nobody paid (counter-paid returns: the sender already paid,
the remainder after the policy slice counts as the shop's). Payouts and cash
handed in are shown beside net earnings, never added in.

- `GET /v1/seller/earnings[/print]?from=&to=&group=day|month` (settlement.read) → app `#/earnings` (More → Money, and a button on Money)
- `GET /v1/admin/sellers/:id/earnings[/print]` (finance.view) → Sellers → seller → **Earnings** tab (`?tab=earnings`)
- `GET /v1/admin/finance/seller-earnings` → Finance → **Seller earnings** (every seller, with "to collect now" / "we owe now")
- Max window 400 days; default last six months.

**Finance fixes**
- Approved adjustments and **Record cash** now post to the ledger (`adjustment-<id>`; cash = Dr PLATFORM_CASH / Cr SELLER_PAYABLE). Before, collected cash never reached PLATFORM_CASH and `seller_balance_ties_to_ledger` failed by exactly that amount (Avishka Store, Rs 2,404.50). New balance-check key `adjustments_posted` with a repair — **run Repair once after deploy**. The account statement reads the posted leg and skips the table row, so nothing doubles.
- Carrier-at-fault returns are no longer billed to the seller in the balance, statement or counter-cash (ledger already posted NONE).
- Statements run but not paid stay in the balance (`breakdown.awaitingPayout`) instead of reading "all square" until mark-paid.
- Settlement run stamps exactly the adjustments the preview counted (a collection recorded mid-run was consumed unpaid); mark-paid / void are status-conditional (no PAID→FAILED race).
- Voided (FAILED) statements no longer block re-running their period: migration `20260921120000_settlement_period_live_unique` swaps the unique key for a partial one.
- Cancelled-after-pickup parcels are detected by unreversed freight, not `pickedUpAt` (mostly unset), so they reach statements.
- Return-fee corrections use ledger generations (`return-fee-X#n`); re-accepting no longer doubles the carrier return cost.
- Counter cash on returned sender-paid parcels follows the outbound-leg policy (was margin), and the till list includes cancelled-after-pickup parcels.
- Statement `from`/`to` are Colombo days; a statement ending in the past no longer reports false drift (`current: false`).

## Seller payments (top-up slips) + per-parcel carrier payments (2026-09-23)

**Sellers pay what they owe from the app.** Seller app 2.10.0 `#/topup` ("Pay LEOEX", linked from Home when in debit, Money, and More): shows the account's outstanding (same figure the credit limit reads), slips still under review, and `topup.payTo` (bank details, edited in System settings). The seller uploads a JPG/PNG/WEBP/PDF slip (content-sniffed, 8 MB) with amount, method, date, reference. Table `seller_topups` (migration `20260923120000_seller_topups`, also inserts the `topup.payTo` setting).

- API: `GET/POST /v1/seller/topups`, `GET /v1/seller/topups/:id/file`, `POST /v1/seller/topups/:id/cancel` (`settlement.read` — owner only). `topups/` is in `ONBOARDING_WRITE_PATHS`, so a suspended seller can still pay.
- Admin: Finance → **Seller payments** (`/admin/seller-payments`). `GET /v1/admin/topups` (`finance.view`), `POST …/:id/approve {receivedMinor?, note?}` (`adjustment.approve`, Idempotency-Key required), `POST …/:id/reject {reason}`.
- **Approval = "Record cash".** It writes the same SELLER_REMITTANCE adjustment + `adjustment-<id>` ledger posting, so statement, earnings and balance check need no change. The reviewer can book a different amount than the slip claims. A bank reference already on a SELLER_REMITTANCE note is refused (DUPLICATE_COLLECTION); the same file twice is refused at upload.
- Seller hears approve/reject by in-app + push (`link: '#/topup'`); admins get an in-app row per slip.
- Android shell gained `onShowFileChooser` (WebView shows no picker without it) — that is why the APK had to be rebuilt. iOS WKWebView handles file inputs natively; Info.plist camera text now mentions slips.

**What a delivery company paid, parcel by parcel.** COD page → **Record payment by parcel** (and a per-row "Record payment"). `GET /v1/admin/cod/open?courier_id=` (`cod.reconcile`) lists COLLECTED/IN_REMITTANCE parcels with the expected amount (net of freight for a netting carrier). Ticked rows are posted to the existing `POST /v1/admin/cod/remittances`, so matching, disputes and ledger posting are unchanged. The old paste box is now "Paste remittance".

## Finance overview + per-order seller statements (2026-09-23)

Owner asked for one place to see LEOEX profit, the sellers' share and costs, and a per-order statement for each seller.

- **Order book** (`apps/api/src/modules/settlement/order-book.ts`, `order-book.service.ts`): one line per parcel booked in a window (Colombo days): charge, carrier cost, seller share, COD/return fees, LEOEX profit, net to seller, payout. Same arithmetic as the settlement (test `agrees with the settlement statement` ties them). Stages: delivered / came back (return policy) / on the way (shown at `shipments.codAmountMinor`, kept out of totals) / cancelled (no money).
- Admin API (`finance.view`): `GET /v1/admin/finance/order-book[/csv]?from=&to=&seller_id=&courier_id=` (screen gets the latest 2,000 rows, the CSV has all of them); `GET /v1/admin/sellers/:id/orders-statement[/print|/csv]`.
- Seller API (`settlement.read`): `GET /v1/seller/orders-statement[/print|/csv]`. The seller's copy never includes carrier cost, LEOEX profit or carrier names (`sellerOrdersView`); the admin print/CSV is the seller's copy too.
- Web: Finance → **Overview** (`/admin/finance`, tabs by order / seller / delivery company, owed-now cards from the ledger), Seller money → **Seller statements** (`/admin/seller-statements?seller=`), and an "Orders statement" tab on the seller page. Menu regrouped into Finance / Seller money / Books; Revenue is off the menu (route kept), and Platform profit is now "Profit over time".
- No migration. Deploy = rsync + `npm run build` + restart. Not yet in the seller app UI (API is ready).

## Finance in courier words + page guides (2026-09-23)

Owner: finance must be understandable by any admin, "use the names delivery companies use". Finance screens now say Merchant (= seller), COD amount, Delivery charge, Courier cost, Merchant commission, LEOEX margin/profit, COD handling fee, Return charge, Net payable, COD remittance, Payout, Outstanding, Top-up, Credit/Debit note, Courier payable, Ledger, Reconciliation. The words and every page's "How to read this page" box live in `apps/web/src/components/FinanceHelp.tsx` (`TERMS`, `PageGuide id=…`); `Page`/`DataPage` take a `guide` prop. New page Finance → **Finance guide** (`/admin/finance-guide`): money flow in 4 steps, one parcel worked through (385 = 265 + 60 + 60; payout 2,560), which page answers which question, glossary. Menu: Finance / Merchant payments / Courier payments / Books. Only labels changed — routes and API are the same. Web-only deploy.

## Admin panel made understandable (2026-09-23)

Owner: "many unclear things when admins look — make it user friendly". Web-only:
- **One place for the words**: `apps/web/src/components/help.tsx` `HELP` maps each admin address to a plain `title`, `desc` and optional `tips`. `Page` (Shell.tsx) looks the address up and uses those over whatever the page passed, and turns `tips` into a collapsible "How to use this page" box (`HelpBox`, remembers "Hide" per page in localStorage). To reword a page, edit `HELP`, not the page.
- **Readable status names**: `components/human.ts` `human(code, kind?)` replaced 104 raw `code.toLowerCase()` displays (e.g. NETTED_OFF_COD → "Deducted from COD", IN_REMITTANCE → "Courier sending", breaker OPEN → "Paused after errors").
- **Menu** regrouped by job, in courier words: Home (Dashboard, **Admin guide**, Live map) · Parcels · Merchants · Finance · Merchant payments · Courier payments · Books · Couriers · Pricing · People · Reports · Settings · Technical (tracking history, status mapping, webhooks, API log). Same routes and permissions.
- **Admin guide** `/admin/guide`: what LEOEX does, daily and weekly checklists with links, "How do I…" for the common jobs.
- `common.test.ts` production-secret test given 20 s — its cold import of app.module takes ~5 s.

## Per-user permissions + test shops (2026-09-23)

**Per-user access.** A staff member's permissions are their role's grants,
then their own exceptions: `user_permissions` rows, `ALLOW` (added, always
GLOBAL) or `DENY` (taken away in every scope the role gave it; DENY wins).
`effectiveGrants()` in `identity/authorization.ts` is the single arithmetic,
used by the `AuthGuard` (per request, so a change applies on the next click)
and by `permissionsFor()` (the menu), so they cannot disagree. Restricted
permissions are refused on write and ignored by the guard; Super Admin has no
exceptions. Admin: Admin users → **Access** (`/admin/users/:id/access`),
`GET/PUT /v1/admin/users/:id/access` — the PUT also changes the role (staff
roles only) and needs `permission.grant`; nobody can edit their own access.

**Test shops.** `sellers.isTest` (Seller detail → "Mark as test account",
needs `finance.view`). Filters live in `common/test-sellers.ts` and are applied
to every *company-wide* figure: dashboard, analytics, revenue + ledger
balances, merchant money, merchant earnings, the order book (when no shop is
picked), COD/settlement list summaries, carrier finance, and the payout run
(`statements.due()` — a test shop is never paid). Ledger postings are excluded
by source (SHIPMENT/RETURN/COD_TRANSACTION/ADJUSTMENT/SETTLEMENT of the test
shop), whole transactions at a time, so what remains still balances.
Deliberately **not** filtered: the shop's own pages and app, row lists
(they show a "test" badge), and the Balance check — it proves every row ties,
test rows included (`ledgerBalances({ includeTest: true })`). A test shop's
bookings still go to the carrier it picks; use the manual queue or a test
carrier for them.

## Finance + workflow audit fixes, carrier price build-up (2026-09-23, evening)

Three read-only reviews (finance, parcel workflow, pricing), every finding
re-checked in code before fixing. What changed:

**Workflow**
- `POST …/status` refuses CANCELLED and RETURN_REQUESTED (`USE_DEDICATED_ACTION`):
  a status flip skipped charge reversal, the order and the carrier. Bulk status
  and the staff app no longer offer them.
- `decideTransition`: a lower-rank move that ALLOWED_TRANSITIONS lists applies
  when the event is newer than `lastEventAt` (FAILED→RETURNING, redelivery after
  an attempt, back to hub). Stale events are still only recorded; the admin
  screen now says when a change was only recorded.
- Booking: claim before the carrier call (5-min lease on `nextBookingAttemptAt`),
  only CREATED/CONFIRMED/PICKUP_REQUESTED parcels are bookable (a moving parcel
  was handed over by hand — "send pending now" would have double-booked them),
  BOOKED is set conditionally and a booking that lands on a cancelled parcel is
  cancelled at the carrier, non-retryable failures use up the attempts, and an
  IN_PROGRESS manual task is not reset.
- AWB cannot be recorded on a cancelled parcel. Rebooking cancels the old
  carrier's order (`cancelPreviousBooking`) and upserts the manual task (one row
  per parcel — `create` failed on a second).
- A cancelled/failed pickup puts its parcels back to CONFIRMED; closed pickups
  cannot change.
- Redelivery (seller decision and ops re-attempt) goes through
  `reopenForRedelivery`: COD FAILED→PENDING, outbound leg reversed, conditional.
- Failed-delivery "cancel" is the real cancellation (`cancelShipment`).
- Seller returns / pickups / ready-for-pickup respect branch scope.
- Admin shipment edit writes name/phone to the address only, never the shared
  recipient row.

**Finance**
- RETURNED/FAILED post the outbound leg at once (status-apply, persistFresh);
  an at-fault ACCEPT reverses it and re-posts unbilled.
- Return decision is one transaction with a status guard.
- Balance check: "cancelled before pickup" uses the cancellation's own test
  (never reached PICKED_UP), not `pickedUpAt`; every Repair uses persistFresh and
  reports `repaired` only when something was written.
- DISPUTED / WRITTEN_OFF COD stays in the seller balance (the platform bears a
  lost COD in the ledger); WRITTEN_OFF is payable from the write-off date.
- Revenue page, dashboard 30-day revenue, carrier profit and seller analytics go
  through `parcelEarnings` (= orderMoney): a parcel that came back no longer
  counts its booking margin and fees.
- FULL return billing excludes the seller's own margin (ledger never posts it).
- A settlement cannot be approved by whoever ran it (Super Admin exempt).
- Pending top-ups summary excludes test shops.

**Pricing**
- Return fee rule is carrier-aware (`pickReturnRule`, seller > carrier > plan).
- `tax.bp` is passed to the engine (it was ignored; live value 0).
- International preview shows LEOEX's share of the spread; the domestic matrix
  row is labelled "Spread (LEOEX + merchant)".
- New **How a price is built** (`/admin/pricing/explain`,
  `POST /v1/admin/pricing/explain`): runs the real quote and shows, per carrier,
  carrier cost lines → customer charge → who keeps what → if it comes back, plus
  the engine's steps. Replaces "Price checker" in the menu (that simulator
  re-implemented matching and stopped at the base rate).

**Not changed, needs a decision:** volumetric weight is not priced (the seller
agreement promises it; DEX bills on it).

## Security pass: panel, SSH, staff 2-step login (2026-09-23, night)

**aaPanel** had been re-opened to the world on 16498 (ufw rule "Anywhere") and
its Let's Encrypt *IP* certificate expired 2026-09-04 (renewal needs port 80
from Let's Encrypt, which only Cloudflare may reach). It now lives at
**https://panel.leoex.lk/<entrance>**: nginx vhost
`/www/server/panel/vhost/nginx/panel.leoex.lk.conf` proxies to
`https://127.0.0.1:16498` (websockets on, for the terminal). Certificate:
certbot webroot `/www/wwwroot/panel-acme`, symlinked into
`vhost/cert/panel.leoex.lk/`, renewed by certbot.timer with an nginx reload
(`/root/.leoex/panel-cert.sh` re-issues). This server has
`127.0.0.1 panel.leoex.lk` in /etc/hosts — test through Cloudflare with
`--resolve panel.leoex.lk:443:<cf ip>`. aaPanel answers 404 to non-browser user
agents; test with a browser UA. Close 16498 with
`/root/.leoex/close-panel-port.sh` only after the domain works in the owner's
browser. Put Cloudflare Access in front of panel.leoex.lk.

**SSH** is key-only from outside: `/etc/ssh/sshd_config.d/01-leoex-keyonly.conf`
(sorts before 50-cloud-init, which sets PasswordAuthentication yes — sshd keeps
the first value). The aaPanel web terminal logs in from 127.0.0.1 with a
password, allowed by the `Match Address 127.0.0.1,::1` block at the end of
sshd_config. Backups `/root/.leoex/sshd_config*.bak-*`.

**Staff 2-step login (TOTP).** Every ADMIN login needs an authenticator code
(`common/totp.ts`, RFC 6238, codes single-use via `users.mfaLastStep`).
`sessions.mfaVerified` marks a family whose login passed the code and is
carried through refresh. `AdminSurfaceGuard` refuses `/v1/admin/*` with
`MFA_ENROLMENT_REQUIRED` (not set up) or `MFA_REQUIRED` (session from before).
Setup: `POST /v1/auth/mfa/setup` → QR (server-side SVG via labels/qr.ts),
`POST /v1/auth/mfa/enable {code}`. Login takes `otp`; a missing code is
`401 MFA_REQUIRED` (not a failure), a wrong one counts toward the lockout.
Reset: Admin users → "Reset 2FA" (`POST /v1/admin/users/:id/mfa-reset`,
Super Admin, not self) or, if the only Super Admin lost the phone, on the
server: `ADMIN_EMAIL=… node --env-file=/www/wwwroot/leoex.lk/apps/api/.env --import tsx apps/api/prisma/reset-admin-mfa.ts`.
Staff app 1.6.0 (versionCode 9) asks for the code; setup happens once on the web.
Scripts that log in as an admin (adminshot.mjs) now need a code.

## Multi-core API (2026-09-23)

Target: ~5,000 people working at once. One Node process used one of eight
cores (~350 req/s measured). `apps/api/src/cluster.ts` forks `API_WORKERS`
(6) copies of main.js on the same port and restarts any that die. **Only
worker 0 runs the background loops** (carrier sync, WhatsApp dispatch) — the
others get both intervals set to 0; a second loop would double-book and
double-send. Each worker's Prisma pool is `DB_POOL_PER_WORKER` (12) → 72 of
Postgres's 100 connections. Measured on a 4-worker test instance: ~1,040
req/s, p95 224 ms at 100 concurrent, no errors.

Enabled by the drop-in `/etc/systemd/system/leoex-api.service.d/cluster.conf`
(ExecStart → dist/cluster.js). Undo: delete it, `daemon-reload`, restart.

The in-app @Throttle store is per worker, so the limits that must hold across
workers are in nginx: `vhost/nginx/0.leoex-ratelimit.conf` (zones, keyed on
the real IP after realip) and prefix locations in
`extension/leoex.lk/leoex-api.conf` for login, MFA, password reset, customer
OTP, seller applications (zone leoex_auth, 20/min + burst) and public tracking
(leoex_track, 60/min + burst). They share `proxy-api.inc`. An nginx 429 is an
HTML page, the app's is JSON.

**Per-person 2-step switch (2026-09-23).** `users.mfaRequired` (default true).
Admin users → "2-step off/on" (`PATCH /v1/admin/users/:id/mfa {required}`,
Super Admin, not self). Off clears the authenticator, so the login stops
asking for a code; on sends them to setup at the next click. The guard asks
for setup only when required, and always asks for the code when an
authenticator is set up. Staff app 1.6.1 respects the switch.

## Seller search ranked (2026-09-27)

`GET /v1/admin/sellers?q=` no longer hands the text to a `contains` filter
sorted by join date. With `q` present the endpoint loads id + the four
searchable columns for every seller (inside the `status` filter), ranks them in
`apps/api/src/common/seller-search.ts`, and only then loads the page of full
rows. Without `q` nothing changed — newest first, which the per_page=200
pickers rely on.

Order: business name exact → starts with → every typed word starts a word →
every word contained → owner / phone / email → words spread across fields →
near-miss spelling (one slip for 5–7 letters, two from 8, first letter fixed).
Spaces, punctuation, capitals and word order do not matter (`Lanka foods`
finds `Lanka  foods`, `krish mobile` finds `Krishmobile`, `mw trading` finds
`M.W TRADING`); phones match in any shape (`077…`, `+94…`, `77…`).

Web `/admin/sellers`: the typed text is now `?q=` in the address, a new search
returns to page 1, and a late answer to an earlier keystroke is dropped. The
staff app's seller list uses the same endpoint and gets the ranking for free.

Ranking is in memory: ~4 ms at 100 sellers. Past a few thousand sellers move
it to SQL (pg_trgm is installed).

## One LeoEx app (customer + seller, 3.0.0 — 2026-09-28)

`apps/customer-android` (Play id `lk.leoex`, label "LeoEx", versionCode 30 /
3.0.0) now carries the seller app too. The seller bundle is not copied into the
tree: the Gradle task `copySellerBundle` syncs
`apps/seller-android/app/src/main/assets/www` into the APK at `www/seller/` on
every build, so seller changes ship in both APKs from one source. The shell is
the seller shell's superset (Bluetooth printer, file chooser, PDF hand-off,
`/track` and `/seller` links) and its user agent carries
`LEOEX-Seller/<v> LEOEX-App/<v>`. `localStorage['leoex.mode']` remembers the side
last used; the welcome screen, home tile and Profile open the seller side, and
the seller login / More screens have "Track a parcel instead". Inside this app
the seller bundle's update check asks about `app=customer`.

Build: `cd apps/customer-android && gradle bundleRelease assembleRelease`
(Gradle 8.11.1). Output: `/www/wwwroot/leoex.lk/playstore/leoex-3.0.0.aab`, Play
icon/feature graphic regenerated from the maroon logo in the same folder.

## LeoEx 3.3.0: launch crash fixed, e-bill with parcel photos (2026-09-29)

### The 3.2.0 crash

`lk.leoex` 3.2.0 (versionCode 32) died before its first frame on every phone:

```
Unable to get provider androidx.startup.InitializationProvider:
Failed to create an instance of class androidx.work.impl.WorkDatabase
```

OneSignal brings WorkManager; WorkManager's Room database is created by
reflection from a ContentProvider at process start. Room 2.5's own keep rule
keeps the class but not its constructor, and R8 full mode removed it. Debug
builds and the widget tests never run R8, so nothing caught it.

Fixed in `apps/leoex-flutter/android/app/proguard-rules.pro` (wired into the
release build type in `build.gradle.kts`).

**A release build is now checked by opening it**, not only by building it. An
emulator is installed on this server (`/opt/android-sdk/emulator`, AVD `lx34`,
Android 14, KVM):

```
ANDROID_SDK_ROOT=/opt/android-sdk /opt/android-sdk/emulator/emulator -avd lx34 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot &
adb install --abi arm64-v8a <the release apk>      # the APK has no x86_64 Flutter engine; the image translates arm64
adb logcat -c && adb shell monkey -p lk.leoex -c android.intent.category.LAUNCHER 1
adb logcat -d | grep -E 'AndroidRuntime|FATAL'     # must be empty
adb exec-out screencap -p > launch.png             # and look at it
```

### E-bill and parcel photos

On the last step of a booking (Review) the shop can photograph the open parcel
— one or two photos — and the e-bill is texted to the customer's number as
soon as the parcel is booked (switch, on by default; a second switch sends it
to the recipient too). The same card is on the booked screen and on the
parcel's page: add a photo later, send again, send to another number, copy
the link.

| Route | Who | What |
|---|---|---|
| `GET  /v1/seller/shipments/:tn/photos` | seller, `shipment.read` | photos + bill link |
| `POST /v1/seller/shipments/:tn/photos` | seller, `order.create` | multipart `file`; JPG/PNG/WEBP, 8 MB, 2 per parcel |
| `POST /v1/seller/shipments/:tn/ebill` | seller, `shipment.read` | `{ to?, recipient? }` → SMS, event `order.ebill` |
| `GET  /v1/public/bill/:tn/:token` | anyone with the link | the bill page (HTML) |
| `GET  /v1/public/bill/:tn/:token/photo/:id` | anyone with the link | one photo |

- **No migration.** Photos are `files` rows with `ownerType = 'ShipmentPhoto'`,
  `ownerId = shipment id`, stored under `storage/parcel-photos/`.
- **The link is signed**, because tracking numbers run in sequence and the bill
  carries names, phones and an address: `token = HMAC-SHA256(secret,
  "ebill:v1:" + number)`, 16 characters. Secret is `EBILL_SECRET`, else
  `OTP_PEPPER`, else `JWT_ACCESS_SECRET`. **Rotating whichever is in use makes
  every link already texted a 404** — set `EBILL_SECRET` once if the others
  are ever going to be rotated.
- The page sets its own CSP (no script at all); the API's default policy would
  strip its styles. A wrong signature and an unknown number get the same 404.
- Photos cannot be removed once added: they are the record of what was handed
  over.
- SMS goes through the normal gateway (`sms.enabled`), one message of up to two
  segments per number.

Order of release: **deploy the API first**, then publish the app. 3.3.0 against
an API without these routes books parcels normally but shows "The e-bill was
not sent".

## Magnum Xpress — international carrier over its Partner API (2026-10-03)

Spec: `/root/magnum-xpress-partner-api-v1.html` (base `https://pos.magnumxpress.com/api/v1`, bearer key, `{ ok, data | error, request_id }` envelope).
Adapter: `apps/api/src/modules/carrier-gateway/adapters/magnum-xpress.adapter.ts` (slug `magnum-xpress`, registered in `registry.ts`).

- **Booking** `POST /orders`: `order_ref` = our tracking number (idempotent — a repeat returns the first order). The stored AWB is their **invoice number** (`MXP…`); the onward courier's `tracking_number` (UPS…) is informational only. Branch code `LEOEX-B<branchId>`, merchant code `LEOEX-S<sellerId>`; branches register themselves on their side. Prepaid only — COD or a Sri Lankan address is refused before the call.
- **Tracking**: poll `GET /orders/{order_ref}` (the gateway now passes our tracking number as `clientReference` to `fetchTracking`), plus webhooks to `https://leoex.lk/hooks/courier/magnum-xpress`, verified as `X-Magnum-Signature: sha256=<hex HMAC-SHA256(raw body)>` with the webhook secret stored as the carrier's **API secret** (`useAppCredentials`). Status codes map via `courier_status_map` (seeded); `handed_to_courier` = PICKED_UP from our side. Codes they use that the docs do not list land in the unmapped inbox — map them there.
- **No cancel / label / returns** in v1: a cancel becomes a manual task ("phone them"), we print our own label.
- **Prices**: carrier page → API → "Import their prices" reads `/countries` × every weight slab via `/quote` into a **DRAFT** rate card as cost (top slab: floor price + per-kg from the next kilo), paced at 100/min under their 120/min limit, in the background; progress in system setting `carriers.magnum-xpress.priceImport`. Check it on International rates, publish from Rate cards. Destinations not in our `countries` table are listed as skipped.
- **Admin panels** are chosen by `adapterFeatures(slug)`: Magnum shows "API key / Webhook secret" and the price import, not seller authorisation or collection points. Readiness no longer demands zones/lanes of an international-only carrier, and counts published rate-card rules as rates.

Set-up, in order: `node --env-file=apps/api/.env --import tsx apps/api/prisma/seed-magnum.ts` (from the live root) → store key + webhook secret on the carrier's API tab → Test connection (`GET /ping`) → Import their prices → publish → give Magnum the webhook URL.

## Delivery town matching (2026-11-18)

Every pending booking so far (PND-1 … PND-6) was a listed town typed in another spelling: "Rathnapura"/"rathnapura" (Ratnapura), "Kegalla" (Kegalle), "Puththalama" (Puttalam). The seller app and the counter form compared the name exactly, missed, and parked the booking for staff to finish by hand.

- **Matcher**: `apps/api/src/common/town-match.ts` (`townKey`, `matchTown`, tests beside it) folds th/dh/kh/gh/bh/ph, w/v, long vowels, doubled letters and the closing vowel. A town is chosen only when exactly one fits; two towns that fold together (Karativu, Ampara / Karathivu, Puttalam) come back as suggestions. Digits stay ("Colombo 1" ≠ "Colombo 11"). Copies: `apps/web/src/components/town-match.ts` and `townKey`/`matchTown` in the seller app's `app.js` — change all three together.
- **Seller app 2.12.2** (`www/app.js`, also the web `/app`): the recipient step resolves the typed town through the matcher (a list pick keeps its district); the price step tries once more for older saved drafts; the "cannot price" screen offers "Did you mean" buttons before *Save as pending*. Phones get it with the next APK / Flutter bundle build.
- **Counter form** (`CityPicker`): typing still resolves exact names only; leaving the field also accepts folded spellings. `OrderForm` shows "Did you mean" buttons for an unlisted town.
- **Drafts** (`OrdersService.saveDraft`): a draft whose typed town matches one listed town now gets `destCityId`, so `/admin/pending-orders` opens with that town already picked. The label keeps what was typed. It is still a draft — nothing is priced or booked automatically.
