# LEOEX (LeoEx) — API & App Brief for building a new mobile app

> Hand this whole file to ChatGPT (or any developer). It describes the live
> LEOEX courier platform API at **https://leoex.lk** and how the existing
> Android apps talk to it. Everything here is read from the real source code
> (2026-09-28). It contains **no secrets** — passwords, tokens and signing keys
> are never needed to build the app and are not included.

## 1. What LEOEX is

LEOEX is a Sri Lankan courier aggregation platform. A **seller** (shop, online
store, agent) books parcels in the app; LEOEX hands each parcel to a partner
carrier (Daraz Express, Koombiyo, Pronto …), tracks it, collects Cash on
Delivery (COD) and pays the seller out.

Vocabulary used by the API — get these right:

| Word | Meaning |
|---|---|
| **seller** | The business account that books parcels. Has staff users, branches, permissions. |
| **customer** | The *sender* party that hands a parcel to the seller/LEOEX (walk-in sender, shop's own customer who is sending). Stored in the seller's address book (`/v1/seller/customers`). |
| **recipient** | The person the parcel is delivered to. |
| **tracking number** | `LEO-2026-000123` style id of a shipment. Every shipment URL uses it. |
| **COD** | Cash collected from the recipient at the door, owed to the seller. |
| **counter cash** | Delivery charge a seller collected in cash at their counter, owed to LEOEX. |
| **`*_minor`** | Money in LKR cents (see Conventions). |

## 2. The two existing apps (what the new app replaces)

| App | Package | Who | Talks to |
|---|---|---|---|
| **LeoEx** (Play Store, v3.0.0) | `lk.leoex` | Recipients tracking parcels + sellers (seller side built in) | `/v1/public/*`, `/v1/customer/*`, `/v1/auth/*`, `/v1/seller/*` |
| LEOEX Seller (sideload APK, v2.10.x) | `lk.leoex.seller` | Sellers | `/v1/auth/*`, `/v1/seller/*` |

Both are thin Android WebView shells (Kotlin) around a bundled HTML/JS app.
A new app built natively (Flutter, React Native, Kotlin/Compose, Swift) calls
the same HTTPS JSON API directly — nothing on the server has to change.

**If the new app should replace the Play Store listing**, it must be published
under package `lk.leoex`, signed with the existing upload key, with
`versionCode` > 30 and `targetSdk` 36. Otherwise use a new package id.

## 3. Screens a seller app needs (feature map → API)

| Feature | Endpoints (details in the API sections) |
|---|---|
| Sign in / sign out / forgot password | `POST /v1/auth/login`, `/refresh`, `/logout`, `/v1/auth/password/forgot`, `/reset` |
| Home dashboard | `GET /v1/seller/dashboard`, `GET /v1/seller/account`, `GET /v1/seller/profile` |
| Book a parcel | `GET /v1/public/cities`, `POST /v1/seller/quotes`, `POST /v1/seller/orders`, `GET /v1/seller/customers` |
| Orders list / detail / timeline | `GET /v1/seller/shipments`, `GET /v1/seller/shipments/:tn` |
| Print label / receipt (Bluetooth roll) | `GET /v1/seller/shipments/:tn/label/print?width=58`, `…/receipt/print?width=58` |
| Carrier waybill PDF | `GET /v1/seller/shipments/:tn/waybill` |
| Cancel / failed deliveries / returns | `…/cancel`, `…/cancel-request`, `GET /v1/seller/returns`, `POST /v1/seller/returns/:tn/decision` |
| Pickups (rider collection) | `GET/POST /v1/seller/pickups`, `GET /v1/seller/pickups/ready` |
| Money: COD, payouts, statements, earnings, day book | `/v1/seller/cod`, `/payout`, `/statement`, `/earnings`, `/orders-statement`, `/day-book`, `/settlements` |
| Pay LEOEX (upload bank slip) | `GET/POST /v1/seller/topups` (multipart) |
| Rates | `GET /v1/seller/rates` |
| Branches, staff | `/v1/seller/branches`, `/v1/seller/staff` |
| Account documents (onboarding) | `/v1/seller/onboarding`, `/v1/seller/documents` |
| Support tickets, notifications | `/v1/seller/tickets`, `/v1/seller/notifications` |
| Public tracking (anyone) | `GET /v1/public/track/:tn` |
| Recipient accounts (parcels sent to my phone) | `/v1/customer/auth/*`, `/v1/customer/*` |
| Force-update / maintenance wall | `GET /v1/public/app-config?app=customer&version=3.0.0` |

## 4. Native pieces the existing Android app implements

These are **device features**, not API calls — the new app has to rebuild them.

### 4.1 Bluetooth roll printer (MP58 58 mm and any ESC/POS printer)
- The printer is a **Bluetooth Classic SPP serial port** (UUID
  `00001101-0000-1000-8000-00805F9B34FB`), *not* an Android print service.
  Pair it once in Android Bluetooth settings; the app only lists **bonded**
  devices and connects while printing. No scan / location permission needed.
- Android permissions: `BLUETOOTH_CONNECT` (runtime, Android 12+);
  `BLUETOOTH` + `BLUETOOTH_ADMIN` with `maxSdkVersion=30`.
- Send in small chunks with short pauses (pocket printers have tiny buffers).
- The **server builds the layout**: `GET …/label/print?width=58|80` and
  `…/receipt/print?width=58|80` return a list of blocks (`text`, `heading`, `row`, `rule`, `feed`,
  `barcode`, `qr`, `raster`, `cut`) already wrapped to the
  column count. The app only encodes them to ESC/POS bytes.
- **text mode** = printer's built-in font, ASCII only (fast).
  **image mode** = draw lines on a bitmap with the phone's fonts and send
  `GS v 0` raster in ~128-row bands — the only way Sinhala/Tamil prints.
  Use image mode when the document's `complexScript` flag is true.
  Barcodes/QR are always native ESC/POS commands.
- 58 mm paper is 384 dots wide. Code 128 of a long tracking number does
  **not** fit 58 mm at module width 2 — use QR or module width 1.
- iPhone: only Bluetooth **LE** printers are reachable (Classic SPP is blocked by iOS).

### 4.2 Push notifications
- OneSignal, app id `cd95a153-b771-43fe-9a14-e761a175b8bb` (public id).
- After sign-in the app links the device to the user (OneSignal `login(externalId)`)
  and on sign-out calls `logout()`. See the Push section for the exact id and
  the `/v1/seller/devices` call.
- Android 13+: request `POST_NOTIFICATIONS` at runtime.

### 4.3 Other device features
- **Barcode scanner** (camera) to type tracking numbers.
- **File picker** for payment slips / documents (images + PDF).
- **Open PDF** (carrier waybill) in the phone's viewer / print service via a FileProvider.
- **Deep links**: `https://leoex.lk/track/<tn>` → tracking screen,
  `https://leoex.lk/seller/shipments/<tn>` → seller shipment screen.
- Edge-to-edge (targetSdk 35+): pad for status bar, nav bar and keyboard.
- Languages: English, සිංහල (si), தமிழ் (ta).
- Live chat: tawk.to widget (property `6a932cb7bdfb6f344efa135e`, widget `1k17edbv7`).

## 5. Brand

- Logo: gold box-and-hand mark + "LeoEx — FAST · SAFE · TRUST", on maroon.
  Files on the server: `https://leoex.lk/img/logo-mark.png`,
  `https://leoex.lk/img/logo-lockup.png`, `https://leoex.lk/img/favicon-512.png`.
- Brand colours: maroon `#681914` (launcher / splash background), gold `#E8A621`,
  red `#D9232E`, black `#0B0D12`.
- Current app UI tokens: primary blue `#0052CC`, green `#06C167`, amber
  `#FFB300`, red `#E11900`, text `#0B0D12`, muted `#5D6472`, lines `#E5E7EB`;
  font Inter; radius 14–26 px; white cards with soft layered shadows,
  floating bottom tab bar (Home · Orders · **＋ New** · Track · More).

## 6. Suggested prompt for ChatGPT

> Using the LEOEX API document below, build a production-quality
> **[Flutter / React Native / Kotlin Compose]** app for Sri Lankan sellers:
> sign-in with refresh-token rotation, dashboard, parcel booking with live
> quote, orders list/detail with timeline, Bluetooth ESC/POS 58 mm printing
> of server-built label/receipt blocks, COD & payouts, slip upload, returns,
> pickups, notifications (OneSignal), English/Sinhala/Tamil. Follow the error
> format and money rules exactly (all `*_minor` values are integer strings in
> LKR cents), send an `Idempotency-Key` header on every booking and reuse it
> on retries. Start with the project structure and the API client layer.

---
# LEOEX API reference, part 1: conventions, auth, public, tracking, customer

Base URL: `https://leoex.lk`. All routes below sit under `/v1/...` (there is no `/api` or `/rest` prefix).
Everything here was read from the NestJS source (`apps/api/src`) and checked against the two shipping mobile clients (`seller-android` and `customer-android` WebView bundles) as of 2026-09-28. Where something is uncertain, it says so.

---

## Conventions

### Request format
- Send a JSON body with `Content-Type: application/json`. The body limit is 2 MB.
- **Strict validation.** The global `ValidationPipe` runs with `whitelist: true, forbidNonWhitelisted: true, transform: true, enableImplicitConversion: false`. This means:
  - **Unknown body fields are rejected** with `400 VALIDATION_FAILED` ("property foo should not exist"). Send only the documented fields.
  - **Types are not coerced.** A number field such as `cityId` must be a JSON number (`12`), not a string (`"12"`).
- Query strings use Express's "simple" parser: `a[b]=c` stays a literal key and is never read as a nested object.
- The API does not rewrite field casing. Most endpoints emit **snake_case**, but some return Prisma rows as they are, in **camelCase**. For example, `/v1/public/countries` returns `dialCode`, and the seller-application request body is camelCase. Copy field names exactly as shown in this document.
- Dates are ISO-8601 UTC strings, for example `"2026-09-27T08:14:03.000Z"`.
- Success responses have no envelope. The body is the object or array itself. Admin and seller list endpoints use `{ data, meta }` (see Pagination).

### Error response shape (every error, every endpoint)
All errors go through one global filter (`common/filters.ts`, `AllExceptionsFilter`):

```json
{
  "error": {
    "code": "INVALID_CREDENTIALS",
    "message": "Email or password is incorrect",
    "details": null,
    "trace_id": "6fbe3a0f-d1ea-4f34-8e23-6a55cc807ae0"
  }
}
```
- `code`: a machine-readable string. **Switch on this, not on `message`.**
- `message`: a human-readable sentence you can show to the user. For any 5xx other than maintenance it is always `"Something went wrong on our side"`.
- `details`: optional. When it is `undefined` on the server, the key is **absent** from the JSON. Examples: a list of password problems for `WEAK_PASSWORD`, or `{ "errors": [...] }` for validation failures.
- `trace_id`: also sent as the `X-Trace-Id` response header. You may send your own `X-Trace-Id` request header (matching `^[A-Za-z0-9_-]{1,64}$`) and it will be echoed back. Otherwise the server generates a UUID.

Generic codes the filter produces:
| HTTP | code | when |
|---|---|---|
| 400 | `VALIDATION_FAILED` | DTO validation failed. `message` is the first problem, `details.errors` is the full list of strings. |
| 400 | `INVALID_ID` | A non-numeric id reached a BigInt conversion. |
| 400 | `INVALID_INPUT` | A value of the wrong type reached the database layer. |
| 400 | `INVALID_TRACKING_NUMBER` | A malformed tracking number was parsed. This is not thrown by the lookup endpoints below; they return 404 instead. |
| 404 | `NOT_FOUND` | Record not found. |
| 409 | `DUPLICATE` | Unique-constraint violation. |
| 429 | `RATE_LIMITED` | Throttled. `message` is `"ThrottlerException: Too Many Requests"`, and a `Retry-After` header (in seconds) is set. |
| 503 | `MAINTENANCE` | Maintenance mode (see below). `message` is the admin's text. |
| 500 | `INTERNAL_ERROR` | Unexpected failure. |
| other | `BAD_REQUEST`/`UNAUTHORIZED`/`FORBIDDEN`/`CONFLICT`/`UNPROCESSABLE`/`UNAVAILABLE`/`ERROR` | Fallbacks when an exception carries no explicit code. |

### Authentication
- Protected routes need `Authorization: Bearer <access_token>`.
- The guard is `AuthGuard` (`common/guards.ts`). It is **not global**: each protected controller or route opts in with `@UseGuards(AuthGuard, ...)`. Routes marked `@Public()` skip it entirely.
- On every request the guard:
  1. requires the `Bearer ` header, otherwise `401 NO_TOKEN`;
  2. verifies the JWT, otherwise `401 INVALID_TOKEN` (this includes an expired access token);
  3. loads the user and checks that the token's session family (`sid`) still has a live, unexpired, unrevoked session, otherwise `401 SESSION_REVOKED`. Because of this check, logout-all, a password reset or an admin revoke end the access token **immediately**, before its 15-minute expiry;
  4. requires `user.status === 'ACTIVE'`, otherwise `403 ACCOUNT_INACTIVE`;
  5. loads permissions fresh from the database for every request. They are not taken from the token.
- **User types** (`principal.type`): `SELLER_USER` (merchant staff and owner), `CUSTOMER` (parcel recipient), `ADMIN` (platform staff). A login belongs to exactly one type, and surface guards enforce it:
  - `/v1/customer/*`: `CustomerSurfaceGuard`. A non-customer gets `403 NOT_CUSTOMER_SURFACE`.
  - `/v1/seller/*`: `SellerSurfaceGuard`. A non-seller gets `403 NOT_SELLER_SURFACE`. A seller that is not active gets `403 SELLER_NOT_ACTIVE` with `details: { status, reason }` for write routes; reads stay open.
  - `/v1/admin/*`: `AdminSurfaceGuard`. A non-admin gets `403 NOT_ADMIN_SURFACE`. Staff also need authenticator (TOTP) state, otherwise `403 MFA_ENROLMENT_REQUIRED` or `403 MFA_REQUIRED`.
- `@RequirePermission('resource.action')` + `PermissionGuard`: the route needs that permission slug in the user's effective grants (role grants minus per-user DENY overrides plus ALLOW overrides). If the check fails you get `403` with code `NO_PERMISSION`, `OUT_OF_SCOPE` or `RESTRICTED`. None of the endpoints in this part use a permission. They are either public, customer-only, or "any signed-in user".
- **`/v1/auth/login` accepts any user type.** A mobile app must call `GET /v1/auth/me` right after login and reject the wrong `type`, as both real apps do. The customer app refuses non-`CUSTOMER`, and the seller app refuses non-`SELLER_USER`.

### Tokens, TTLs, refresh rotation
- Login returns `{ access_token, refresh_token, expires_in, token_type: "Bearer" }`.
- **Access token**: a JWT with a 900-second (15-minute) TTL on live (`JWT_ACCESS_TTL=900`); `expires_in` holds this value. The payload contains `sub` (user id string), `type`, `roles`, `sellerId`, `branchIds` and `sid` (session family). Treat the token as opaque.
- **Refresh token**: an opaque string of the form `<familyUUID>.<uuid>.<uuid>`. On live it is valid for 1 year (`JWT_REFRESH_TTL=31536000`; the code default is also 1 year). The server stores only its SHA-256 hash.
- **Rotation: every successful `POST /v1/auth/refresh` returns a NEW refresh token and revokes the old one.** Always store the new pair. Re-presenting an old (rotated) refresh token counts as theft, and the server revokes **the whole session family** (`401 REFRESH_REUSE_DETECTED`).
- **Refresh concurrency:** two simultaneous refreshes with the same token also trigger reuse detection and sign the user out. Allow only one refresh in flight at a time; the real apps share a single promise.
- Recommended client logic, which is what the shipping apps do:
  1. Call the API with the access token.
  2. On **401**, call `/v1/auth/refresh` once, then retry the original call once.
  3. If refresh returns **401 or 403**, the session is dead: clear the tokens and go to the login screen.
  4. If refresh returns any other failure (503 maintenance, 5xx, network), **keep** the saved tokens and show an "offline / try again" message. Do not sign out.

### Money
- Money is stored as integer **minor units** (LKR cents) in Prisma `BigInt` columns (40 `*Minor BigInt` columns, no `Int` money columns).
- JSON fields named `*_minor` (for example `cod_minor`, `net_minor`, `gross_minor`) are **strings of cents**: `"150000"` means LKR 1,500.00. Parse them with BigInt or decimal arithmetic, not float.
- None of the endpoints in this part return money.

### BigInt serialisation
- A global `SerialiseInterceptor` converts every `BigInt` in a response to a **string**, so ids stored as BigInt (for example `user_id`, `recipient_id`) arrive as strings.
- Ids stored as `Int` (city, country, seller) arrive as numbers.
- Treat all ids as opaque; storing them as strings is safest.

### Pagination (list endpoints elsewhere in the API)
- Query parameters: `page` (default 1, minimum 1) and `per_page` (default 25, **hard maximum 200**). **`per_page` above 200 is rejected with `400 VALIDATION_FAILED`, not clamped.**
- Some lists also accept `q` (search text, at most 120 characters).
- Response shape: `{ "data": [...], "meta": { "page": 1, "per_page": 25, "total": 312, "total_pages": 13 } }`.
- Not every list paginates. `GET /v1/customer/shipments` returns the newest 100 as `{ data, total }` with no paging.

### Rate limits
- There is a global throttler keyed on client IP (nginx forwards the real IP): **300 requests per 60 seconds per IP** by default.
- A route-level `@Throttle` **replaces** that limit for the route. Per-route values are listed with each endpoint.
- Exceeding a limit returns `429 RATE_LIMITED` with a `Retry-After` header.

### Maintenance mode
- An admin switch, `maintenance.enabled`, applies to the whole platform. It is cached for about 10 seconds on the server.
- While it is on, every **non-ADMIN** caller (seller, customer, anonymous) gets **`503 { error: { code: "MAINTENANCE", message: "<admin text>" } }`** on every route **except** these:
  - `GET /v1/public/app-config`, `GET /v1/public/maintenance`;
  - `/v1/auth/login`, `/v1/auth/refresh`, `/v1/auth/logout`, `/v1/auth/me`. However, login and refresh themselves still return `503 MAINTENANCE` for non-admin accounts;
  - `/health`, `/hooks/*`, `/v1/integrations/whatsapp*`.
- The public track, cities and countries endpoints are **blocked** during maintenance.
- Suggested app behaviour, which matches the real apps: poll `GET /v1/public/app-config?app=customer&version=X.Y.Z` on launch and on resume. If `maintenance.enabled` is true, show a full-screen "back soon" wall with `maintenance.message`. Treat a 503 `MAINTENANCE` from any call the same way.
- **Never** sign the user out because of a 503.

### Headers
Request headers the API reads:
| Header | Purpose |
|---|---|
| `Authorization: Bearer <jwt>` | Auth. |
| `Content-Type: application/json` | JSON bodies. |
| `X-App-Version: 2.1.4` | Sent by every real app on every call, including track and app-config. The server does not currently use it for decisions; send it anyway. |
| `X-App: customer` | Recorded on the session row at login, refresh and verify (the first 40 characters). The customer app sends `customer`. The seller app does not send it. For customer register and verify the server defaults to `customer`. Suggested values are `customer`, `seller` or `staff`. |
| `X-Device-Id` | Optional. Recorded on the session (the first 120 characters) and useful for "signed-in devices" lists. Neither real app sends it today. |
| `X-Trace-Id` | Optional correlation id, echoed back. |
| `Idempotency-Key` | Required by some seller write routes (16–255 characters of `[A-Za-z0-9_.:-]`). None of the routes in this part use it. |

Response behaviour:
- Everything outside `/v1/public/*` is sent with `Cache-Control: no-store`, and the server ignores `If-None-Match` and `If-Modified-Since`. This works around Android WebView's `fetch()` failing on a cross-origin 304.
- Public endpoints set their own cache headers (listed per endpoint).

### CORS
- `main.ts`: `origin` comes from the `CORS_ORIGINS` environment variable. On live that is `https://leoex.lk`, `https://appassets.androidplatform.net` and `leoex://appassets.leoex.lk`.
- `credentials: true`.
- `allowedHeaders`: `Authorization, Content-Type, Idempotency-Key, X-Trace-Id, X-App-Version, X-App, X-Device-Id`. Any other custom header will fail the CORS preflight.
- **A native app (Kotlin/Swift/Flutter/React Native HTTP client) does not need CORS.**
- A WebView app or a web origin **does**. Its origin must be added to `CORS_ORIGINS` on the server by the LEOEX team; otherwise every call fails with a CORS error even though the page renders.
- The existing Android apps load from `https://appassets.androidplatform.net` (WebViewAssetLoader). The iOS app loads from `leoex://appassets.leoex.lk`.

---

## Auth
Controller: `modules/auth/auth.controller.ts` (`/v1/auth`). Service: `modules/auth/auth.service.ts`.

### POST /v1/auth/login
- **Auth:** public. **Throttle:** 10 requests per 60 seconds per IP. **Returns:** 200.
- **Body:**

  | field | type | req | notes |
  |---|---|---|---|
  | `identifier` | string ≤160 | yes | An email (case-insensitive) **or** a phone number in any common Sri Lankan shape (`0771234567`, `771234567`, `94771234567`, `+94 77 123 4567`). |
  | `password` | string 1–200 | yes | |
  | `otp` | string ≤12 | no | 6-digit authenticator code. Only for ADMIN staff who have TOTP set up. |
- **Response 200:**
```json
{
  "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9....",
  "refresh_token": "5b7e1c9a-...-familyuuid.0c1d...uuid.9f8e...uuid",
  "expires_in": 900,
  "token_type": "Bearer"
}
```
- **Errors:**
  | HTTP | code | meaning |
  |---|---|---|
  | 401 | `INVALID_CREDENTIALS` | Unknown identifier **or** wrong password. The two cases are deliberately indistinguishable. |
  | 403 | `ACCOUNT_LOCKED` | 8 or more failures for this identifier from this IP in 15 minutes. Wait 15 minutes. After 20 or more failures from anywhere, each attempt is also slowed by 2 seconds. |
  | 403 | `ACCOUNT_INACTIVE` | The account status is not ACTIVE. The message is `"This account is pending"`, `"... suspended"` or `"... disabled"`. **A customer who registered but never verified the SMS code gets `"This account is pending"`.** The customer app detects `ACCOUNT_INACTIVE` plus /pending/i, calls `/v1/customer/auth/resend` and routes to the verify screen. |
  | 503 | `MAINTENANCE` | Maintenance is on and the user is not ADMIN. |
  | 401 | `MFA_REQUIRED` / `MFA_INVALID` | ADMIN only: the authenticator code is missing or wrong. |
  | 400 | `VALIDATION_FAILED` | |
  | 429 | `RATE_LIMITED` | |
- After a successful login, call `GET /v1/auth/me` to learn the `type`.

### POST /v1/auth/refresh
- **Auth:** public. **Throttle:** 30 requests per 60 seconds. **Returns:** 200.
- **Body:** `{ "refresh_token": string (≤300, required) }`.
- **Response 200:** the same shape as login, with a **new** `refresh_token`. The old one is now dead.
- **Errors:**
  | HTTP | code | meaning |
  |---|---|---|
  | 401 | `INVALID_REFRESH` | Unknown token. |
  | 401 | `REFRESH_REUSE_DETECTED` | The token was already rotated or revoked (including by logout or a password change), or a concurrent refresh happened. The whole family is revoked. |
  | 401 | `REFRESH_EXPIRED` | Older than the refresh TTL. |
  | 403 | `ACCOUNT_INACTIVE` | |
  | 503 | `MAINTENANCE` | Non-admin during maintenance. **Keep the tokens.** |
- **Client rule:** a 401 or 403 means signed out. Anything else means retry later.

### POST /v1/auth/logout
- **Auth:** public (no bearer needed). **Throttle:** global default. **Returns:** **204 No Content**, with an empty body.
- **Body:** `{ "refresh_token": string (required) }`.
- The endpoint revokes that one session and always returns 204, even for an unknown token. A missing field gives `400 VALIDATION_FAILED`.

### POST /v1/auth/logout-all
- **Auth:** bearer, any user type. **Throttle:** default. **Returns:** 200.
- Revokes every session of the user, including the current one. The access token stops working on the next call.
- **Response:** `{ "revoked": 3 }`.
- Blocked during maintenance for non-admins.

### GET /v1/auth/me
- **Auth:** bearer, any user type.
- **Response 200** for a customer:
```json
{
  "user_id": "412",
  "type": "CUSTOMER",
  "roles": [],
  "seller_id": null,
  "seller_status": null,
  "seller_status_reason": null,
  "seller_name": null,
  "branch_ids": [],
  "mfa": null,
  "permissions": []
}
```
- **Response 200** for a seller: `type: "SELLER_USER"`, `roles: ["seller_owner"]` (role slugs), `seller_id: 57` (a number), `seller_status` (one of `"APPROVED"`, `"PENDING"`, `"SUSPENDED"`, etc.), `seller_status_reason`, `seller_name: "Kandy Fashions"`, `branch_ids: [61]`, and `permissions` (an array of slugs such as `"shipment.read"`).
- **Response 200** for staff: `type: "ADMIN"` and `mfa: { "enabled": true, "verified": true, "required": true }`. For non-admins `mfa` is `null`.
- `permissions` is a rendering hint only. The server re-checks permissions on every call.
- **Errors:** `401 NO_TOKEN | INVALID_TOKEN | SESSION_REVOKED`, `403 ACCOUNT_INACTIVE`.

### GET /v1/auth/mfa, POST /v1/auth/mfa/setup, POST /v1/auth/mfa/enable (staff authenticator)
These routes are only relevant to ADMIN staff apps; a customer or seller app can ignore them.
- **`GET /v1/auth/mfa`**
  - **Auth:** bearer, any type.
  - **Response:** `{ "enabled": false, "required": false }`. `required` is only true for ADMIN.
- **`POST /v1/auth/mfa/setup`**
  - **Auth:** bearer. **Throttle:** 10 per 60 seconds.
  - **Response:** `{ "secret": "BASE32...", "otpauth_url": "otpauth://totp/...", "qr_svg": "<svg ...>" }`.
  - **Errors:** `403 NOT_STAFF` (non-admin), `400 MFA_ALREADY_ON`.
- **`POST /v1/auth/mfa/enable`**
  - **Auth:** bearer. **Throttle:** 10 per 60 seconds.
  - **Body:** `{ "code": string ≤12 }`.
  - **Response:** `{ "enabled": true }`.
  - **Errors:** `400 MFA_NOT_STARTED`, `400 MFA_INVALID`.

---

## Password reset
Controller: `modules/auth/password-reset.controller.ts` (`/v1/auth/password`). This is a self-service reset by SMS code, for SELLER_USER and CUSTOMER accounts in `ACTIVE` or `PENDING` status. **ADMIN accounts can never reset by SMS.** A Super Admin resets them instead.

### POST /v1/auth/password/forgot
- **Auth:** public. **Throttle:** 5 requests per 60 seconds. **Returns:** 200.
- **Body:** `{ "identifier": string ≤160 }`. The identifier is an email or phone number.
- **Response 200.** The response is **always the same**, whether or not the account exists; this protects against account enumeration:
```json
{
  "sent": true,
  "message": "If that account exists and has a phone number, a 6-digit code is on its way by SMS. It is valid for 10 minutes.",
  "hint": "••••4567"
}
```
- `hint` is built from the digits **you typed**, not from the account. It is `null` when the identifier was an email or had fewer than 9 digits.
- The code is 6 digits, valid for 10 minutes, and allows 5 guesses. Requesting a new code kills the old one.
- There is a silent cap of 3 codes per 15 minutes per account: beyond it the response is still `sent: true`, but no SMS goes out.
- SMS gateway failures are also silent.
- **Errors:** only `400 VALIDATION_FAILED` and `429`.

### POST /v1/auth/password/reset
- **Auth:** public. **Throttle:** 10 requests per 60 seconds. **Returns:** 200.
- **Body:**

  | field | type | req | notes |
  |---|---|---|---|
  | `identifier` | string ≤160 | yes | The same identifier used in `forgot`. |
  | `code` | string, exactly 6 chars | yes | |
  | `password` | string **10–200** | yes | ⚠ The DTO requires **at least 10 characters for everyone**, customers included, even though the customer password policy elsewhere allows 6. A shorter password gets `400 VALIDATION_FAILED` ("password must be longer than or equal to 10 characters"). Also rejected: common or breached passwords. |
- **Response 200:**
```json
{ "reset": true, "sessions_revoked": 2, "message": "Password changed. Sign in with your new password." }
```
- The reset revokes **all** sessions for the account. The client must sign in again with the new password.
- **Errors:**
  | HTTP | code | meaning |
  |---|---|---|
  | 400 | `INVALID_CODE` | "That code is not correct or has expired". One code covers unknown account, no code, expired, consumed, too many attempts, and wrong code. |
  | 400 | `WEAK_PASSWORD` | `message` is the first problem; `details` is an array of all problems, for example `["This password appears in known breach lists — choose another"]`. |
  | 400 | `VALIDATION_FAILED` | |
  | 429 | `RATE_LIMITED` | |

---

## Public
Controller: `modules/public/public.controller.ts` (`/v1/public`). All routes are `@Public()`.

### GET /v1/public/app-config
- **Auth:** public. **Throttle:** default (300/min). **Cache:** `Cache-Control: no-store`. **Open during maintenance.**
- **Query:**
  - `app`: one of `customer`, `seller` or `staff`. Optional; any other value is treated as `customer`.
  - `version`: the installed version, for example `2.1.3`. Optional.
- **Response 200** (a real live response for `app=customer&version=1.0.0`):
```json
{
  "app": "customer",
  "maintenance": { "enabled": false, "message": "LEOEX is down for scheduled maintenance. We will be back soon — thank you for your patience." },
  "installed": "1.0.0",
  "latest_version": "2.1.4",
  "update_available": true,
  "update_required": false,
  "must_update": false,
  "update_url": "https://leoex.lk/downloads/leoex-customer-2.1.4.apk",
  "update_message": "A new version of the LEOEX app is ready. Please update to keep tracking your parcels."
}
```
- Field notes:
  - `latest_version` may be `null` if nothing is published.
  - `update_available` compares the installed version to the latest, numerically per segment.
  - `update_required` is the admin switch.
  - `must_update = update_required && update_available`. Show a hard-block wall only when this is true.
  - `update_url` is always an https `leoex.lk` link to an **Android APK**. The existing shared UI code checks for an `ios_update_url` field, **but the server never emits one**. An iOS app should ignore `update_url`.
- Versions are compared numerically per segment (`1.10.0` > `1.4.0`).

### GET /v1/public/maintenance
- **Auth:** public. **Cache:** `no-store`. **Open during maintenance.**
- **Response 200:**
```json
{ "enabled": false, "message": "LEOEX is down for scheduled maintenance. We will be back soon — thank you for your patience." }
```

### GET /v1/public/site
- **Auth:** public. **Cache:** `public, max-age=300`, plus a 60-second server-side cache.
- This is marketing-site content.
- **Response 200** (live):
```json
{
  "company": { "name": "LEOEX", "tagline": "Fast. Safe. Trust.", "email": "hello@leoex.lk", "phone": "011 727 5335",
               "address": "Colombo, Sri Lanka", "whatsapp": "078 727 5335", "facebook": "", "instagram": "", "linkedin": "" },
  "stats": { "couriers": 1, "shipments": 86, "sellers": 104, "countries": 58 }
}
```
- Empty social links are `""`, not null.

### POST /v1/public/seller-applications
- This is merchant (seller) self-registration.
- **Auth:** public. **Throttle:** **5 per hour** per IP. **Returns:** **201 Created**.
- It creates the seller (status `PENDING`), a branch, a pickup location, an optional bank account, and an owner login (`SELLER_USER`, user status `ACTIVE`, role `seller_owner`).
- The owner can sign in straight away but cannot book until an admin approves. `GET /v1/auth/me` shows `seller_status: "PENDING"`.
- **Body. Note: these field names are camelCase.**

  | field | type | req | notes |
  |---|---|---|---|
  | `businessName` | string ≤160 | yes | |
  | `ownerName` | string ≤120 | yes | |
  | `email` | email ≤160 | yes | Stored lowercased. |
  | `phone` | string 9–20 | yes | Canonicalised to `07XXXXXXXX`. |
  | `password` | string 1–200 | yes | The real rule is at least 10 characters and not a common password; otherwise `WEAK_PASSWORD`. |
  | `addressLine1` | string ≤200 | yes | |
  | `cityId` | **integer** (JSON number) >0 | yes | The `id` from `GET /v1/public/cities`. |
  | `postalCode` | string ≤20 | no | |
  | `registrationNo` | string ≤60 | no | Business registration. |
  | `nic` | string ≤30 | no | |
  | `bankName` | string ≤160 | no | The bank account is saved only if both `bankName` and `accountNumber` are given. |
  | `accountNumber` | string ≤40 | no | Only the digits are kept, encrypted at rest. |
  | `accountHolder` | string ≤120 | no | Defaults to `ownerName`. |
- **Response 201:**
```json
{
  "seller_id": 105,
  "status": "PENDING",
  "message": "Application received. You can sign in now, but you will not be able to book deliveries until we have reviewed your account — usually within one business day."
}
```
- **Errors:**
  | HTTP | code |
  |---|---|
  | 400 | `WEAK_PASSWORD` (with a `details` array) |
  | 400 | `INVALID_PHONE` |
  | 400 | `ALREADY_REGISTERED` (the email or phone already belongs to any user or seller) |
  | 400 | `CITY_NOT_FOUND` |
  | 400 | `VALIDATION_FAILED` |
  | 429 | `RATE_LIMITED` |

---

## Tracking (public)
Controller: `modules/tracking/tracking.controller.ts` (also `/v1/public`). All routes are `@Public()` and all are **blocked with 503 during maintenance** for non-admins.

### GET /v1/public/cities
- **Auth:** public. **Throttle:** 60 per 60 seconds. **Cache:** `public, max-age=3600`.
- Returns every active city (about 2,200 rows, with a 5,000-row cap), ordered by district and then name, as a plain array.
- Cache the list on the device. The seller app refreshes it every 24 hours.
```json
[
  { "id": 58, "name": "Akkaraipattu", "district": "Ampara" },
  { "id": 88, "name": "Ambagahawatta", "district": "Ampara" }
]
```

### GET /v1/public/countries
- **Auth:** public. **Throttle:** 60 per 60 seconds. **Cache:** `public, max-age=3600`.
- Returns active countries, with Sri Lanka first and the rest alphabetical. **Note the camelCase `dialCode`.**
```json
[
  { "id": 1, "iso2": "LK", "name": "Sri Lanka", "dialCode": "+94" },
  { "id": 6, "iso2": "AU", "name": "Australia", "dialCode": "+61" }
]
```

### GET /v1/public/push-config
- **Auth:** public. **Throttle:** 60 per 60 seconds. **Cache:** `public, max-age=300`.
- Push setup for OneSignal. The app id is public by design.
```json
{ "provider": "onesignal", "app_id": "cd95a153-b771-43fe-9a14-e761a175b8bb", "enabled": true }
```
- `app_id` is `null` when it is not configured.

### GET /v1/public/media/:id
- **Auth:** public. **Throttle:** 120 per 60 seconds.
- `:id` is numeric.
- Serves **binary** image bytes: push-notification pictures, and only files flagged public in the `push` bucket. It does not return JSON.
- Response headers: `Content-Type` is the file's MIME type, `Cache-Control: public, max-age=86400, immutable`, and `Content-Disposition: inline`.
- **Errors:** `404 NOT_FOUND` for a non-numeric id, a missing file, or a file that is not public.

### GET /v1/public/track/:trackingNumber
- **Auth:** public. **Throttle:** **30 per 60 seconds** per IP. **Cache:** none set explicitly.
- `:trackingNumber` is the LEOEX number, for example `LEO-2026-000040`. The lookup is lenient: case, dashes and spaces are ignored, so `leo2026000040` also works. A carrier AWB is accepted as a fallback. URL-encode the value.
- The payload is anonymous: no phone, no street address, no COD amounts. The destination position is a **city centroid**, never the house.
- **Response 200** (illustrative; the shape comes from `buildTrackPayloads`):
```json
{
  "tracking_number": "LEO-2026-000040",
  "status": "OUT_FOR_DELIVERY",
  "status_label": "Out for delivery",
  "is_complete": false,
  "estimated_delivery": "2026-09-29T00:00:00.000Z",
  "delivered_at": null,
  "delivery_attempts": 0,
  "created_at": "2026-09-26T05:12:44.000Z",
  "destination_city": "Kandy",
  "seller_name": "Kandy Fashions",
  "courier": null,
  "position": { "lat": 7.2906, "lng": 80.6337, "precision": "city", "label": "Kandy", "at": "2026-09-28T03:40:00.000Z" },
  "destination": { "lat": 7.2906, "lng": 80.6337, "city": "Kandy" },
  "timeline": [
    { "status": "OUT_FOR_DELIVERY", "label": "Out for delivery", "description": "Rider on the way", "location": "Kandy",
      "at": "2026-09-28T03:40:00.000Z", "position": { "lat": 7.2906, "lng": 80.6337, "precision": "city" } },
    { "status": "PICKED_UP", "label": "Picked up", "description": null, "location": "Colombo 03",
      "at": "2026-09-26T09:02:10.000Z", "position": null },
    { "status": "CREATED", "label": "Order created", "description": null, "location": null,
      "at": "2026-09-26T05:12:44.000Z", "position": null }
  ]
}
```
- Top-level field notes:
  - `timeline` is **newest first** and contains only customer-visible, non-superseded events.
  - `courier` is the carrier's display name, or `null` when the carrier is set not to disclose. The external AWB is never exposed.
  - `position` is the latest timeline event that has a position, or `null`.
  - `destination` is `null` if the city has no coordinates.
  - `estimated_delivery`, `delivered_at` and `created_at` are ISO timestamps or null.
- Timeline field notes:
  - `position.precision` is `"gps"` for an exact scan or `"city"` for a city centroid. Draw an area rather than a pin for `city`.
  - `description` and `location` may be `null`.
- `status` values, with their `status_label` and whether they are terminal (`is_complete`):
  `CREATED` (Order created), `CONFIRMED` (Confirmed), `PICKUP_REQUESTED` (Pickup requested), `PICKED_UP` (Picked up), `PROCESSING` (Processing), `IN_TRANSIT` (In transit), `AT_HUB` (Arrived at hub), `OUT_FOR_DELIVERY` (Out for delivery), `DELIVERY_ATTEMPTED` (Delivery attempted), `RETURN_REQUESTED` (Return requested), `RETURNING` (Returning to sender). The terminal ones are `DELIVERED` (Delivered), `RETURNED` (Returned to sender), `FAILED` (Delivery failed) and `CANCELLED` (Cancelled).
- **Errors:** `404 TRACKING_NOT_FOUND` ("We could not find a parcel with that tracking number"), `429 RATE_LIMITED`, `503 MAINTENANCE`.

---

## Customer (recipient) account
Controller: `modules/customer/customer.controller.ts`.

A customer is a parcel **recipient**, identified by a Sri Lankan mobile number (`07XXXXXXXX`). Their parcels are every shipment whose recipient or destination-contact phone matches their number, in any stored format.

- **Sign-up:** register, then enter the SMS code at `verify`, which returns tokens.
- **Sign-in and session:** use `/v1/auth/login` with `identifier` set to the phone number, plus `/refresh` and `/logout`.
- **Forgotten password:** use `/v1/auth/password/*`.

Phone rule for every customer endpoint:
- The number must canonicalise to `07` followed by 8 digits. Accepted input shapes are `0771234567`, `771234567`, `94771234567`, `+94771234567` and `0094771234567`.
- Otherwise the endpoint returns `400 INVALID_PHONE` ("Enter a Sri Lankan mobile number, e.g. 0771234567").

### POST /v1/customer/auth/register
- **Auth:** public. **Throttle:** 5 per 60 seconds. **Returns:** 200.
- **Body:**

  | field | type | req | notes |
  |---|---|---|---|
  | `name` | string ≤80 | yes | |
  | `phone` | string ≤20 | yes | A Sri Lankan mobile number. |
  | `password` | string 6–200 | yes | Customer policy: at least 6 characters and not a common or breached password. |
  | `locale` | `"en"` \| `"si"` \| `"ta"` | no | Defaults to `en`. |
- **What happens:**
  - The account is created in `PENDING` status and a 6-digit code is sent by SMS (valid 10 minutes, 5 guesses).
  - If a pending sign-up already exists for the number, its name, password and locale are updated and a fresh code is sent.
- **Response 200:**
```json
{ "pending": true, "sent": true, "hint": "••••4567", "expires_in": 600, "error": null }
```
- If the SMS gateway failed, the response is `"sent": false, "error": "We could not send the SMS right now. Try \"Resend code\" in a minute, or chat with support."`. The account still exists; offer "Resend".
- ⚠ **Anti-enumeration:** if the number already belongs to an ACTIVE customer, a seller or staff, the endpoint returns the same success-looking body (`sent: true`) but sends an SMS saying "this number already has a login" instead of a code. A subsequent `verify` then fails with `NOT_PENDING`. The app should explain: "If you already have an account, sign in or use Forgot password."
- **Errors:**
  | HTTP | code |
  |---|---|
  | 400 | `INVALID_PHONE` |
  | 400 | `WEAK_PASSWORD` (with a `details` array) |
  | 400 | `TOO_MANY_CODES` (3 codes per 15 minutes per account) |
  | 400 | `VALIDATION_FAILED` |
  | 429 | `RATE_LIMITED` |

### POST /v1/customer/auth/resend
- **Auth:** public. **Throttle:** 5 per 60 seconds. **Returns:** 200.
- **Body:** `{ "phone": string ≤20 }`.
- **Response:** the same shape as register: `{ pending, sent, hint, expires_in, error }`.
- **Errors:**
  | HTTP | code | meaning |
  |---|---|---|
  | 400 | `NOT_PENDING` | There is no pending sign-up for this number. This covers both "never registered" and "already verified". |
  | 400 | `TOO_MANY_CODES` | |
  | 400 | `INVALID_PHONE` | |
  | 429 | `RATE_LIMITED` | |
- The real app enforces a 45-second resend cooldown in the UI.

### POST /v1/customer/auth/verify
- **Auth:** public. **Throttle:** 10 per 60 seconds. **Returns:** 200.
- **Body:** `{ "phone": string ≤20, "code": string (exactly 6 characters) }`.
- **What happens:**
  - The account is activated.
  - An existing recipient record for that number is linked, so parcels sellers already sent appear immediately.
  - The user is **signed in**.
- **Response 200:** a token pair, the same as login:
```json
{ "access_token": "eyJ...", "refresh_token": "…", "expires_in": 900, "token_type": "Bearer" }
```
- **Errors:**
  | HTTP | code | meaning |
  |---|---|---|
  | 400 | `NOT_PENDING` | See `resend`. |
  | 400 | `OTP_MISSING` | No code has been sent yet. |
  | 400 | `OTP_LOCKED` | Expired, consumed or out of attempts. Resend a code. |
  | 400 | `OTP_MISMATCH` | "That code is not correct". |
  | 400 | `OTP_EXPIRED` / `OTP_CONSUMED` | Possible in theory, but the conditional attempt-spend usually turns these into `OTP_LOCKED` first. |
  | 400 | `INVALID_PHONE` | |
  | 400 | `VALIDATION_FAILED` | |
  | 429 | `RATE_LIMITED` | |

### Signed-in customer routes
All of the following are under **`/v1/customer`**.
- **Auth:** `Authorization: Bearer`, with `type` equal to `CUSTOMER`. Other types get `403 NOT_CUSTOMER_SURFACE`.
- **Throttle:** global default (300/min).
- **Common errors:**
  - `401 NO_TOKEN | INVALID_TOKEN | SESSION_REVOKED`
  - `403 ACCOUNT_INACTIVE | NOT_CUSTOMER_SURFACE`
  - `404 NO_ACCOUNT` ("Customer account not found": the user row is missing or has no phone)
  - `503 MAINTENANCE`

#### GET /v1/customer/me
```json
{
  "user_id": "412",
  "recipient_id": "9811",
  "name": "Nimali Perera",
  "phone": "0771234567",
  "email": null,
  "locale": "si",
  "parcels": 7,
  "since": "2026-09-20T10:11:12.000Z",
  "last_login_at": "2026-09-28T02:00:00.000Z"
}
```
- `parcels` is the total count of shipments addressed to this number.
- `recipient_id` may be `null`.
- `email` falls back to the linked recipient's email when the user row has none.

#### PATCH /v1/customer/me
- **Body.** All fields are optional; send only what changes:
  - `name`: string, at most 80 characters.
  - `email`: a valid email, at most 120 characters. It is lowercased. An empty string is **rejected** by `@IsEmail`, so the email cannot be cleared through this endpoint (not tested).
  - `locale`: `"en"`, `"si"` or `"ta"`.
- The phone number cannot be changed here.
- **Response 200:** the same body as `GET /v1/customer/me`, updated.
- **Errors:** `409 EMAIL_IN_USE` (another login already uses that email), `400 VALIDATION_FAILED`.

#### POST /v1/customer/password
- **Body:** `{ "current": string (required), "next": string 6–200 }`.
- **Response 200:** `{ "changed": true, "other_sessions_signed_out": 2 }`.
- **Errors:** `400 WRONG_PASSWORD`, `400 WEAK_PASSWORD` (with a `details` array), `400 VALIDATION_FAILED`.
- ⚠ **Actual behaviour differs from the intent.** The code tries to keep the current session by excluding `principal.sid`, but the principal's property is named `sessionFamily`, so `sid` is always undefined. As a result it revokes **every** session, **including the current one**, and the count includes this device.
  - The next API call gets `401 SESSION_REVOKED`.
  - The refresh after that gets `401 REFRESH_REUSE_DETECTED`.
  - The user is signed out.
  - Plan for this: after a successful change, send the user to sign in again with the new password. Better still, sign them in again silently with `/v1/auth/login`.

#### GET /v1/customer/shipments
- There are no query parameters and no pagination. The endpoint returns the **newest 100** parcels addressed to the customer's number. Parcels without a tracking number are skipped.
- Each item has exactly the same shape as the public track payload.
```json
{
  "data": [ { "tracking_number": "LEO-2026-000040", "status": "OUT_FOR_DELIVERY", "status_label": "Out for delivery", "is_complete": false, "...": "same fields as /v1/public/track" } ],
  "total": 1
}
```
- `total` is the length of `data` (at most 100). It is not a grand total; use `parcels` from `/me` for that.

#### GET /v1/customer/shipments/:trackingNumber
- Returns the same payload as `GET /v1/public/track/:trackingNumber`, but only if the parcel is addressed to this customer's number.
- **Errors:** `404 TRACKING_NOT_FOUND` if the parcel is unknown **or** belongs to someone else. The two cases are deliberately indistinguishable.
- This route has no 30/min limit; it uses the default 300/min.

---

### Quick flow summary for a customer mobile app
1. **On launch:** call `GET /v1/public/app-config?app=customer&version=<v>` and handle `maintenance.enabled` and `must_update`.
2. **Guest tracking:** call `GET /v1/public/track/{tn}`. It is rate-limited to 30 per minute.
3. **Sign-up:**
   1. `POST /v1/customer/auth/register`.
   2. `POST /v1/customer/auth/verify` returns tokens.
   3. `GET /v1/auth/me` and assert `type == "CUSTOMER"`.
   4. `GET /v1/customer/me` and `GET /v1/customer/shipments`.
4. **Sign-in:** `POST /v1/auth/login {identifier: phone, password}`. If it returns `403 ACCOUNT_INACTIVE` with a "pending" message, call `resend` and show the verify screen.
5. **Session:** on a 401, refresh once, store the new pair and retry. If refresh returns 401 or 403, sign out.
6. **Sign-out:** `POST /v1/auth/logout {refresh_token}` (it returns 204), then clear local storage.
7. **Push:** `GET /v1/public/push-config` returns the OneSignal app id.

---

# LEOEX Seller API: Part 2, Orders, Shipments, Printing, Cash, Customers

Base URL: `https://leoex.lk`. All paths below are absolute (for example `https://leoex.lk/v1/seller/quotes`).

Sources: `apps/api/src/modules/orders/orders.controller.ts`, `orders.service.ts`, `modules/seller/seller.service.ts`, `modules/customers/customers.controller.ts`, `modules/labels/print-doc.ts`, `packages/shared-types/src/{shipment-status,permissions}.ts`. The reference client is the seller Android app (`apps/seller-android/.../www/app.js` + `escpos.js`).

---

## 0. Conventions that apply to every endpoint here

### Auth and guards
- Header: `Authorization: Bearer <access_token>`. Sign-in and refresh are covered in Part 1 (`/v1/auth/...`). The reference app retries once through `POST /v1/auth/refresh` with body `{ "refresh_token": "..." }` after a 401, and stores the new `access_token` and `refresh_token`.
- Every `/v1/seller/*` route runs `AuthGuard` → `SellerSurfaceGuard` → `PermissionGuard`:
  - The login must be a **seller user** (`principal.type === 'SELLER_USER'`), or the route returns `403 NOT_SELLER_SURFACE`.
  - **Seller account status gate:** if the seller is not `APPROVED` (so `PENDING`, `REJECTED`, `SUSPENDED` or `DISABLED`), every **GET still works**. Writes are refused with `403 SELLER_NOT_ACTIVE`, with `details: { status, reason }`. Some onboarding paths are exempt: documents, bank-accounts, profile, password, tickets, notifications/read, branches, staff, devices and topups. A `DISABLED` seller cannot write anything. This means `POST /v1/seller/quotes`, `POST /v1/seller/orders` and `POST .../receipt/sms` are blocked for a non-approved seller.
  - Permission check: a missing permission returns `403 NO_PERMISSION` (message `Missing permission "x.y"`).
- **Branch scoping.** A login with the `seller_owner` role sees the whole business. A `branch_manager` or `seller_staff` login is limited to its own branch ids:
  - Shipment lists, detail, print, drafts and counter-cash are filtered to those branches.
  - Opening another branch's parcel returns `403 OUT_OF_SCOPE`.
  - Booking for another branch returns `403 BRANCH_NOT_ALLOWED`.
  - Exception: **`GET /v1/seller/cod` and `GET /v1/seller/branches` are NOT branch-filtered** (they are seller-wide, as the code reads today).
- A seller route called by an admin token (no seller context) returns `403 NOT_A_SELLER_USER`.

### Request validation (important for a client)
- Global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, enableImplicitConversion: false })`:
  - **Unknown fields in a body or query string are rejected** with `400 VALIDATION_FAILED`. Do not send extra keys.
  - Body numbers must be real JSON numbers (`"branchId": 3`, not `"3"`). No implicit conversion happens.
  - Query `page` and `per_page` are converted to numbers for you.
- JSON body limit: 2 MB.
- Global rate limit: 300 requests per minute per client (`@nestjs/throttler`, default bucket). `/v1/public/cities` has its own limit of 60 per minute.

### Money
- **Every amount is a string of minor units (LKR cents)**, for example `"47500"` = Rs. 475.00. This is verified in `common/validators.ts`: `IsMinorAmount` accepts only `^\d{1,12}$`, meaning a digits-only string with no sign, no decimals and no number type.
  - Sending a JSON number, `"-1"`, `"12.50"` or `""` gives `400 VALIDATION_FAILED`.
  - A value that slips past the decorator gives `400 INVALID_AMOUNT`.
- In responses, every `*_minor` field is also a string. Signed values (for example `balance_minor`) can start with `-`.
- The app converts `"1500.5"` to `"150050"` like this: `toMinor = whole + fraction.padEnd(2,'0').slice(0,2)`, with leading zeros stripped.

### IDs and dates
- Big integer ids (`order_id`, `shipment_id`, customer `id`, draft ids) are serialised as **strings** by a global serialiser. Small ids (`branchId`, `cityId`, `courier_id`, `service_id`) are JSON numbers.
- Dates are ISO-8601 strings in UTC.

### Tracking numbers
- Format: `<PREFIX>-<YEAR>-<zero-padded sequence>`, with an optional check digit (`-X`). The prefix is 2 to 6 letters and is configured server-side; I did not confirm the live prefix value.
- Lookups are tolerant: dashes, spaces and case are normalised, so `ABC 2026 000458` and `ABC2026000458` both resolve. Always URL-encode the value in paths.
- An unknown number returns `404 NOT_FOUND`. A malformed one may return `400 INVALID_TRACKING_NUMBER`.

### Error envelope
Every error uses this shape:
```json
{ "error": { "code": "CREDIT_LIMIT_EXCEEDED", "message": "human sentence", "details": { }, "trace_id": "..." } }
```
Branch on `error.code`, never on the message. A 5xx always has the message `"Something went wrong on our side"`. `details` is optional.

Common codes on these routes:

| Code | HTTP | When |
|---|---|---|
| `NO_TOKEN` | 401 | Missing Authorization header |
| `INVALID_TOKEN` | 401 | Token expired or invalid |
| `SESSION_REVOKED` | 401 | Session ended |
| `ACCOUNT_INACTIVE` | 403 | User disabled |
| `NOT_SELLER_SURFACE` | 403 | Token is not a seller user |
| `SELLER_NOT_ACTIVE` | 403 | Seller not approved (writes), or login not attached to an active branch |
| `NO_PERMISSION` | 403 | Missing permission |
| `OUT_OF_SCOPE` | 403 | Another seller's or another branch's parcel |
| `VALIDATION_FAILED` | 400 | DTO validation failed. `details.errors` is an array of messages |
| `INVALID_ID` | 400 | Non-numeric id in a path |
| `NOT_FOUND` | 404 | Generic not found |
| `MAINTENANCE` | 503 | Platform in maintenance mode |

---

## 1. Booking a parcel (quotes → orders)

### The flow the reference app uses
1. `GET /v1/seller/branches`: the user picks an active branch (`is_active: true`). This is the pickup origin, so its address city decides the price.
2. Sender ("customer", the person who handed the parcel over):
   - Type-ahead search: `GET /v1/seller/customers?per_page=6&q=<phone digits>`, after at least 3 characters.
   - If the user picks a match, only `{ id }` is sent. Otherwise `{ name, phone, nic?, addressLine1? }` is sent and the server creates the customer.
3. Recipient plus destination. The city is picked from `GET /v1/public/cities` (cached for 24 h on the device). If the typed town matches a city `name`, its `id` is used. If there is no match, the booking goes down the pending (draft) path (step 6).
4. Parcel: weight in grams, pieces, optional L/W/H in cm, COD in rupees, declared value in rupees, payer (SENDER or RECIPIENT), fragile flag, notes.
5. `POST /v1/seller/quotes`. The app shows `options[]` sorted as the server returned them (the first is marked "Recommended") and auto-selects the option if there is only one. It shows `excluded[]` under a collapsible "not available" list. After the user picks one, the app sends `POST /v1/seller/orders` with `courierServiceId = option.service_id` and a fresh `Idempotency-Key`.
6. **No city id (unlisted town):** the app skips quotes and calls `POST /v1/seller/orders` **without** `courierServiceId`, with `destination.city` (free text) instead of `destination.cityId`. The server parks the booking as a draft (reference `PND-<id>`).
7. On success the app goes to the "booked" screen. That screen offers print label (§3), print bill/receipt, text bill (`receipt/sms`) and share `https://leoex.lk/track/<tn>`.

The app computes these for display from the chosen quote option:
- `dueNow` = `customer_charge_minor` if the payer is SENDER, else `0`.
- `rider collects` = `codAmountMinor` + (`customer_charge_minor` if the payer is RECIPIENT).

The server does the same arithmetic (see "Delivery payer" below).

---

### `POST /v1/seller/quotes`: rate comparison
- **Permission:** `order.create`
- **Body (`QuoteDto`):**

| Field | Type | Req | Rules |
|---|---|---|---|
| `branchId` | int | **yes** | > 0. Must be this seller's active branch |
| `destCityId` | int | cond. | > 0. Required for domestic delivery |
| `destCountryId` | int | cond. | > 0. For international delivery when there is no city id |
| `weightGrams` | int | **yes** | 1 to 100000 |
| `codAmountMinor` | string (minor) | no | Default `"0"`. Goods cash to collect |
| `declaredValueMinor` | string (minor) | no | Default `"0"` |

Note: the quote does **not** take `deliveryPayer`, so the price is the same either way.

- **Response 201:**
```json
{
  "options": [
    {
      "courier_id": 2,
      "service_id": 5,
      "courier_name": "Daraz Express",
      "service_name": "Standard",
      "transit_hours": { "min": 24, "max": 72 },
      "customer_charge_minor": "45000",
      "currency": "LKR",
      "breakdown": {
        "delivery_charge_minor": "45000",
        "seller_margin_minor": "5000",
        "fees_minor": "2500"
      }
    }
  ],
  "excluded": [
    { "courierName": "Some Carrier", "reason": "Delivery city is not in this carrier network" }
  ]
}
```
  - `customer_charge_minor` is the full delivery charge (the "price"). `breakdown.delivery_charge_minor` is the same value.
  - `seller_margin_minor` is what the seller earns on this parcel, and it is **already inside** the charge.
  - `fees_minor` is **all** fee lines. This includes the COD handling fee, which is deducted from the seller's settlement and is **not** part of `customer_charge_minor`. Customer-paid fees (pickup, insurance, packaging) are inside the charge. Treat `fees_minor` as informational.
  - `excluded[]` uses camelCase keys (`courierName`), unlike the rest of the response.
  - `options` can be empty. That means nothing serves the route, and each reason is in `excluded`.
  - The carrier cost and platform margin are never exposed to sellers.
- **Errors:**
  - `404 SELLER_NOT_FOUND`
  - `400 SELLER_NOT_APPROVED`
  - `400 NO_PRICING_PLAN`
  - `404 BRANCH_NOT_FOUND`: not this seller's branch, or the branch is inactive
  - `400 BRANCH_ADDRESS_MISSING`
  - `400 CITY_NOT_FOUND`
  - `400 DESTINATION_REQUIRED`: no city and no country, or domestic with no city id
  - `400 COUNTRY_NOT_SERVED`
  - `403 SELLER_NOT_ACTIVE`
  - `VALIDATION_FAILED`
  - Carrier pricing errors never fail the request. They appear as `excluded[].reason`.
- Common reasons in `excluded[].reason`:
  - weight outside the service range
  - "This service does not support COD"
  - "COD is not allowed on this route"
  - "Pickup/Delivery city is not in this carrier network"
  - "This route is not serviced"
  - a route weight or COD cap
  - "Cash on delivery is not available for international parcels"
- A quote is pure rate-card arithmetic and does not call the carrier.

---

### `POST /v1/seller/orders`: create a booking (most important)
- **Permission:** `order.create`
- **Header `Idempotency-Key`: REQUIRED.**
  - The value must be 16 to 255 characters from `[A-Za-z0-9_.:-]`. A UUID v4 works; the reference app uses `crypto.randomUUID()`.
  - Missing header: `400 IDEMPOTENCY_KEY_REQUIRED`. Invalid format: `400 IDEMPOTENCY_KEY_INVALID`.
  - Keys are stored per user and endpoint for 24 h:
    - Same key + same body (compared by canonical hash, so key order does not matter) **replays the original response** with the original status.
    - Same key + different body: `409 IDEMPOTENCY_CONFLICT`.
    - Same key while the first request is still running: `409 IDEMPOTENCY_IN_FLIGHT`. Wait and retry with the same key.
    - After a failed first attempt, a retry with the same key runs again.
  - **Best practice:** make one key per "Confirm" tap and reuse it for network retries of that same tap.
  - Note: the reference app makes a new key on every tap, so a double-tap after a timeout could double-book. Do better than that.
- **Body (`CreateOrderDto`):**

| Field | Type | Req | Rules and meaning |
|---|---|---|---|
| `branchId` | int | **yes** | > 0. The pickup branch. Must be this seller's active branch, and within a branch-staff login's scope |
| `courierServiceId` | int | no* | > 0. Equals `options[].service_id` from the quote. *Leave it out only for an unpriceable route (see drafts below). |
| `recipient` | object | no** | The person the parcel is delivered **to** (see below). **Always send it.** |
| `customer` | object | no | The sender who handed the parcel over (see below). Its meaning changes if `recipient` is absent. |
| `destination` | object | **yes** | Delivery address (see below) |
| `parcel` | object | **yes** | See below |
| `codAmountMinor` | string (minor) | no | Default `"0"`. **Goods value** to collect at the door. Excludes the delivery charge. |
| `deliveryPayer` | `"SENDER"` \| `"RECIPIENT"` | no | Who pays the delivery charge. Default comes from the seller's terms (see below) |
| `sellerReference` | string | no | Max 64 characters. The shop's own order number. **Unique per seller** |
| `notes` | string | no | Max 500 characters. Handling notes (printed on the receipt) |

`recipient` (`RecipientDto`):

| Field | Type | Req | Rules |
|---|---|---|---|
| `name` | string | yes | Non-empty, max 120 |
| `phone` | string | yes | Non-empty, max 20. Sri Lankan formats are normalised to `07XXXXXXXX` (`+94 77…`, `9477…`, `77…` all accepted). Unrecognised formats are kept as typed. |
| `email` | string | no | Max 160 |

`customer` (`OrderCustomerDto`), the **sender**. Every field is optional, but give either `id` **or** both `name` and `phone`:

| Field | Type | Rules |
|---|---|---|
| `id` | numeric **string** | An existing customer id from `/v1/seller/customers`. Must belong to this seller |
| `name` | string | Max 120 |
| `phone` | string | Max 20. Normalised the same way as the recipient phone. This is the unique key per seller |
| `email` | string | Max 160 |
| `nic` | string | Max 30 |
| `addressLine1` | string | Max 200 |
| `cityId` | int | > 0 |

- If you give `id`, that row is used. `404 CUSTOMER_NOT_FOUND` if it is not yours. `400 CUSTOMER_BLOCKED` if it is blocked.
- If you give `name` + `phone`, the server looks the customer up by phone. If there is no match, it **creates** the customer. If there is a match, it **only fills blank fields** on the existing row (it never overwrites). A blocked match returns `400 CUSTOMER_BLOCKED`. `name` without `phone` (or the reverse) returns `400 CUSTOMER_REQUIRED`.
- If `customer` is left out, or has none of `id`, `name` or `phone`, the order is created with no sender customer. The receipt then shows the seller's business as the sender.

**Recipient vs customer split (`partiesOf`):**
- **`recipient` present:** `recipient` is the receiver and `customer` is the sender. This is the current contract.
- **`recipient` ABSENT (legacy mode):** `customer.name` and `customer.phone` are treated as the **recipient**, and no sender is recorded. If either is missing you get `400 RECIPIENT_REQUIRED`. This mode exists only for app builds from before 2026-09. New clients should always send `recipient`.

`destination` (`DestinationDto`):

| Field | Type | Req | Rules |
|---|---|---|---|
| `line1` | string | **yes** | Non-empty, max 200 |
| `line2` | string | no | Max 200 |
| `cityId` | int | domestic | > 0. The `id` from `/v1/public/cities`. Needed for a priced domestic booking |
| `countryId` | int | intl | > 0. International: `countryId` + `city` (from `/v1/public/countries`) |
| `city` | string | no | Max 120. Free-text city. Used for international delivery, or for a draft when the town is not in the list |
| `postalCode` | string | no | Max 20 |
| `landmark` | string | no | Max 200. **Accepted but not stored.** The create path does not write it to the address; verified in `orders.service.ts` |
| `latitude` | number | no | -90 to 90 |
| `longitude` | number | no | -180 to 180 |

`parcel` (`ParcelDto`):

| Field | Type | Req | Rules |
|---|---|---|---|
| `weightGrams` | int | **yes** | 1 to 100000. Drives the price |
| `lengthCm`, `widthCm`, `heightCm` | int | no | 1 to 1000 each |
| `pieces` | int | no | 1 to 50, default 1. (The app's input allows up to 99, but the server caps at 50.) |
| `declaredValueMinor` | string (minor) | no | Default `"0"`. May add an insurance fee |
| `description` | string | no | Max 200. **Accepted but not stored** on the shipment by the create path, as far as I can see |
| `isFragile` | boolean | no | Default false |

**Delivery payer and COD arithmetic** (server-side, in `orders.service.ts#create`):
- If `deliveryPayer` is left out, the server decides from the seller's terms: `RECIPIENT` when the seller's `codMode` is `COD_INCLUSIVE` **and** `codAmountMinor > 0`, otherwise `SENDER`.
  - `GET /v1/seller/account` returns `default_payer` for pre-filling the form. That value is `RECIPIENT` for `COD_INCLUSIVE` sellers regardless of COD, so a form default can differ from an omitted field when COD is 0. **Always send `deliveryPayer` explicitly.**
- The rider's collect amount (stored as the shipment `codAmountMinor`):
  - `RECIPIENT`: `codAmountMinor + customer_charge_minor`. Goods plus delivery are collected at the door.
  - `SENDER`: `codAmountMinor` only. The delivery charge is paid at the counter and netted against the seller's account.
- A COD transaction row is created when the collect amount is greater than 0.

**Credit limit:** the full delivery charge counts against the seller's credit limit, whoever pays it. A credit limit of `0` means unlimited.

**Response 201 (booked):**
```json
{
  "order_id": "1234",
  "tracking_number": "ABC-2026-000458",
  "shipment_id": "5678",
  "courier": "Daraz Express",
  "service": "Standard",
  "customer_charge": { "amount_minor": "45000", "currency": "LKR" },
  "estimated_delivery": "2026-10-01T08:30:00.000Z",
  "booking_state": "PENDING"
}
```
- `booking_state` is always `PENDING` at creation. An API carrier is booked just after commit, in the background. A manual carrier gets a staff task. The seller already has a usable tracking number either way.
- The shipment starts in status `CONFIRMED`.
- `estimated_delivery` = now + the service's max transit hours.

**Response 201 (parked as a draft / pending):** this is returned instead of an error when the route cannot be priced **or** the account is over its credit limit:
```json
{
  "pending": true,
  "draft_id": "91",
  "reason_code": "CREDIT_LIMIT_EXCEEDED",
  "reason": "This account owes Rs. ... against a Rs. ... credit limit, and this parcel would take it to Rs. ...",
  "message": "Saved as pending — reference PND-91. Nothing you typed is lost. ..."
}
```
- **Your client MUST check `pending === true` before reading `tracking_number`.** A draft has no tracking number and no price.
  - Show `PND-<draft_id>` and `message` to the user.
  - Drafts are listed at `GET /v1/seller/order-drafts`.
  - Staff finish or discard drafts. There is no seller endpoint to convert one.
  - The reference app only handles the pending response on its "no city" path. On the normal path it would read an undefined tracking number, which is a known client gap.
- Reasons that park a booking instead of failing it (`DRAFTABLE_CODES`):
  - `CITY_NOT_FOUND`
  - `DESTINATION_REQUIRED`
  - `SERVICE_UNAVAILABLE_FOR_ROUTE`
  - `COUNTRY_NOT_SERVED`
  - `NO_PRICING_PLAN`
  - `BRANCH_ADDRESS_MISSING`
  - `CREDIT_LIMIT_EXCEEDED`
- When `courierServiceId` is **left out**, the server first re-quotes. If any option exists it **refuses** with `400 ROUTE_IS_BOOKABLE` (`details: [{ service_id, courier }]`), so you must pick a service. It parks only when nothing prices the route.
- **Warning:** because `SERVICE_UNAVAILABLE_FOR_ROUTE` and `CREDIT_LIMIT_EXCEEDED` are draftable, `POST /orders` normally returns a 201 draft for them rather than the errors listed below. The errors are still thrown internally.

**Errors that are NOT parked (the user must fix them):**
- `400 VALIDATION_FAILED`
- `400 RECIPIENT_REQUIRED`
- `403 BRANCH_NOT_ALLOWED`
- `404 BRANCH_NOT_FOUND`
- `400 SELLER_NOT_APPROVED`
- `404 SELLER_NOT_FOUND`
- `409 REFERENCE_TAKEN`: `sellerReference` is already used. `details: { reference, tracking_number }`
- `404 CUSTOMER_NOT_FOUND`
- `400 CUSTOMER_BLOCKED`
- `400 CUSTOMER_REQUIRED`
- `400 INVALID_AMOUNT`
- `400 / 409 IDEMPOTENCY_*`
- `403 SELLER_NOT_ACTIVE`
- `409 DUPLICATE`: a generic unique-index clash (should be rare)

These are thrown internally and become drafts rather than errors:
- `SERVICE_UNAVAILABLE_FOR_ROUTE` (`details` = the `excluded[]` list)
- `CREDIT_LIMIT_EXCEEDED` (`details: { outstanding_minor, credit_limit_minor, would_be_minor, charge_minor }`)

**Example body (what the reference app sends on a priced booking):**
```json
{
  "branchId": 3,
  "courierServiceId": 5,
  "recipient": { "name": "Nimal Perera", "phone": "0771234567" },
  "customer": { "name": "Kamal Stores", "phone": "0712345678", "nic": "901234567V", "addressLine1": "12 Main St" },
  "destination": { "line1": "45 Temple Rd", "cityId": 812, "postalCode": "10230" },
  "parcel": { "weightGrams": 1000, "pieces": 1, "declaredValueMinor": "0", "isFragile": false },
  "codAmountMinor": "250000",
  "deliveryPayer": "RECIPIENT",
  "sellerReference": "ORD-1042",
  "notes": "Call before delivery"
}
```
Existing sender: `"customer": { "id": "77" }`.

Unlisted town (draft path): leave out `courierServiceId` and send `"destination": { "line1": "...", "city": "Typed Town" }`.

---

### `GET /v1/seller/account`: credit/balance (shown on the booking form)
- **Permission:** `shipment.read`. Query: none.
- **Response 200:**
```json
{
  "currency": "LKR",
  "default_payer": "RECIPIENT",
  "balance_minor": "-125000",
  "outstanding_minor": "125000",
  "credit_limit_minor": "500000",
  "available_minor": "375000",
  "has_limit": true,
  "blocked": false,
  "counter_cash": { "collected_minor": "90000", "yours_minor": "10000", "owed_minor": "80000" },
  "breakdown": {
    "delivery_charges_minor": "...",
    "seller_margin_minor": "...",
    "service_fees_minor": "...",
    "cod_collected_minor": "...",
    "adjustments_minor": "...",
    "carry_forward_minor": "..."
  }
}
```
- `balance_minor`: **positive means LEOEX owes the seller; negative means the seller owes LEOEX.**
- `outstanding_minor` = max(0, −balance).
- `has_limit` is false when the credit limit is 0 (unlimited). In that case `available_minor` is `null`.
- `blocked` = the seller has a limit and no credit left, so bookings will be parked with `CREDIT_LIMIT_EXCEEDED`.
- `counter_cash`: delivery charges the shop took over the counter (sender-paid parcels). `yours_minor` is the shop's margin in that cash. `owed_minor` is held for LEOEX.
- `breakdown.carry_forward_minor` is negative when a previous statement could not be paid in full.
- `default_payer` is described under "Delivery payer" above.

### `GET /v1/public/cities`: city picker (reference only)
- Public, so no auth is needed. Cached for 1 h. Limited to 60 per minute.
- Returns a bare array of active cities, sorted by district then name (about 2,200 rows):
```json
[ { "id": 812, "name": "Maharagama", "district": "Colombo" } ]
```
- The app shows `name — district` and matches on `name` (case-insensitive) to get `cityId`. Cache it for 24 h.
- International: `GET /v1/public/countries` returns `[{ id, iso2, name, dialCode }]`, with LK first.

---

## 2. Shipments

### `GET /v1/seller/shipments`: list
- **Permission:** `shipment.read`
- **Query (`ShipmentsQuery`)**. Any other query key is rejected.

| Param | Type | Rules |
|---|---|---|
| `page` | int | ≥ 1, default 1 |
| `per_page` | int | 1 to 200, default 25. **Over 200 returns 400** |
| `q` | string | Max 120 characters (trimmed to 80, with `%` and `_` stripped). Matches the tracking number (normalised, contains), the recipient phone or name, the sender customer phone or name, or `sellerReference` (case-insensitive, contains) |
| `status` | enum | One exact `SHIPMENT_STATUSES` value (see §6). One status per request |

- There are no date, courier or branch filters. Branch scoping is automatic.
- Sort order: `createdAt` descending (newest first).
- **Response 200:**
```json
{
  "data": [
    {
      "tracking_number": "ABC-2026-000458",
      "status": "CONFIRMED",
      "status_label": "Confirmed",
      "recipient": "Nimal Perera",
      "recipient_phone": "0771234567",
      "destination": "Maharagama",
      "courier": "Daraz Express",
      "cod_minor": "295000",
      "my_margin_minor": "5000",
      "reference": "ORD-1042",
      "label_ready": true,
      "cancel_requested": false,
      "created_at": "2026-09-28T05:12:00.000Z",
      "eta_at": "2026-10-01T05:12:00.000Z"
    }
  ],
  "meta": { "page": 1, "per_page": 25, "total": 312, "total_pages": 13 }
}
```
  - `cod_minor` is what the rider collects (goods, plus delivery if the recipient pays).
  - `label_ready: false` means the carrier's AWB has not been recorded yet, so the label endpoints would return `AWB_PENDING`. Hide the Print button when it is false.
- The reference app uses:
  - `?per_page=100[&q=...]` for the Shipments tab. It groups the tabs client-side from `status`: pending = CREATED/CONFIRMED; pickup = PICKUP_REQUESTED/PICKED_UP; transit = PROCESSING/IN_TRANSIT/AT_HUB/OUT_FOR_DELIVERY; delivered; failed = DELIVERY_ATTEMPTED/FAILED; returns = RETURN_*/RETURNED.
  - `?per_page=8` on the home screen.

### `GET /v1/seller/shipments/:trackingNumber`: detail
- **Permission:** `shipment.read`
- **Errors:** `404 NOT_FOUND`, `403 OUT_OF_SCOPE`, possibly `400 INVALID_TRACKING_NUMBER`.
- **Response 200:**
```json
{
  "tracking_number": "ABC-2026-000458",
  "status": "IN_TRANSIT",
  "status_label": "In transit",
  "booking_state": "BOOKED",
  "created_at": "...", "eta_at": "...", "delivered_at": null,
  "attempts": 0,
  "courier": "Daraz Express",
  "service": "Standard",
  "external_awb": "DEX123456789",
  "label_ready": true,
  "label_pending_reason": null,
  "carrier_waybill": { "awb": "DEX123456789", "routing_code": "CMB-03", "uploaded_at": "..." },
  "cancel_request": {
    "id": "12", "status": "REQUESTED", "reason": "...",
    "requested_at": "...", "decided_at": null, "decision_note": null
  },
  "customer": { "id": "77", "name": "Kamal Stores", "phone": "0712345678", "nic": null, "address": null },
  "recipient": { "name": "Nimal Perera", "phone": "0771234567", "address": "45 Temple Rd, Maharagama, 10230" },
  "parcel": {
    "weight_grams": 1000, "pieces": 1,
    "dimensions_cm": { "l": 30, "w": 20, "h": null },
    "declared_value_minor": "0",
    "is_fragile": false,
    "cod_minor": "295000",
    "goods_minor": "250000",
    "delivery_at_door_minor": "45000",
    "delivery_charge_minor": "45000",
    "paid_at_counter_minor": "0",
    "your_margin_minor": "5000"
  },
  "delivery_payer": "RECIPIENT",
  "customer_charge_minor": "45000",
  "charges": [
    { "type": "SELLER_MARGIN", "amount_minor": "5000", "payer": "CUSTOMER", "payee": "SELLER", "description": "Seller margin" },
    { "type": "COD_FEE", "amount_minor": "2500", "payer": "SELLER", "payee": "PLATFORM", "description": "COD handling (PERCENT)" }
  ],
  "cod": { "expected_minor": "295000", "status": "PENDING" },
  "timeline": [
    { "status": "CONFIRMED", "label": "Confirmed", "description": "Order confirmed and ready for pickup", "location": null, "at": "..." }
  ]
}
```
- Nullable fields:
  - `customer`: null for orders booked without a sender.
  - `carrier_waybill`: null until staff upload the carrier's PDF.
  - `cancel_request`: holds the latest request only, or null.
  - `dimensions_cm`: null when nothing was measured.
  - `external_awb`: null when no AWB exists.
- `booking_state` is `PENDING` right after creation. I have only seen `PENDING` in this code path; other values (for example booked or failed) are set by the carrier gateway, and I did not enumerate them.
- `charges[]` lists only lines where the seller is payer or payee. The carrier cost and platform margin are hidden and only included in `customer_charge_minor`.
- `timeline` is newest first. `label` comes from `STATUS_META`.
- Money parts of `parcel`:
  - `goods_minor`: the shop's sale value.
  - `delivery_at_door_minor`: the part of `cod_minor` that is the delivery charge (0 when the sender pays).
  - `paid_at_counter_minor`: the delivery charge when the sender pays, otherwise 0.
- The app's detail screen uses `label_ready`, `carrier_waybill`, `cancel_request` and `timeline`.
- Related routes in another controller (not documented here): `POST /v1/seller/shipments/:tn/cancel-request` with body `{ reason }`, and `POST .../cancel-request/withdraw`.

### `GET /v1/seller/dashboard`
- **Permission:** `order.read`
- **Response 200:**
```json
{
  "today": { "created": 4 },
  "pipeline": {
    "awaiting_pickup": 10, "in_transit": 22, "out_for_delivery": 3,
    "delivered": 480, "failed": 6, "returned": 12
  },
  "money": {
    "cod_pending_minor": "1250000", "cod_pending_count": 14,
    "cod_settled_minor": "9800000",
    "margin_this_month_minor": "54000",
    "earned_this_month_minor": "54000",
    "commission_this_month_minor": "60000",
    "costs_this_month_minor": "6000",
    "delivered_this_month": 120,
    "on_the_way_minor": "11000",
    "on_the_way_parcels": 35
  },
  "action_required": { "open_returns": 2 },
  "by_status": [ { "status": "DELIVERED", "label": "Delivered", "count": 480 } ]
}
```
- Day and month boundaries use Sri Lanka time.
- `margin_this_month_minor` is a legacy alias of `earned_this_month_minor`.
- `pipeline` groups:
  - awaiting_pickup = CREATED + CONFIRMED + PICKUP_REQUESTED
  - in_transit = PICKED_UP + PROCESSING + IN_TRANSIT + AT_HUB
  - failed = FAILED + DELIVERY_ATTEMPTED
  - returned = RETURNED + RETURNING + RETURN_REQUESTED
- Note: the dashboard is **not branch-scoped**; it covers the whole seller.

### `GET /v1/seller/order-drafts`: parked (pending) bookings
- **Permission:** `shipment.read`. Branch-scoped. Returns at most 50, newest first.
- Contents: all `OPEN` drafts, plus `CONVERTED` drafts resolved in the last 7 days.
- **Response 200 (bare array):**
```json
[
  {
    "id": "91", "reference": "PND-91", "status": "OPEN",
    "note": "Our team is confirming the delivery charge for this town.",
    "recipient_name": "Nimal Perera", "recipient_phone": "0771234567",
    "city_label": "Typed Town", "branch": "Main Branch",
    "weight_grams": 1000, "cod_minor": "250000",
    "tracking_number": null,
    "created_at": "..."
  }
]
```
- For a converted draft, `status` is `"CONVERTED"`, `tracking_number` is set, and `note` is `"Booked as <tn>"`.

---

## 3. Labels, receipts & printing

There are two families of print endpoints:
- **HTML** (`/label`, `/receipt`): a full HTML page to open or print through the system print dialog. The response is `text/html`, so fetch it as text.
- **Print-doc JSON** (`/label/print`, `/receipt/print`, `/waybill/print`): printer-independent blocks that the app encodes to ESC/POS for a Bluetooth roll printer (58 or 80 mm).

Plus the carrier's own waybill **PDF** (`/waybill`).

**Label gate (AWB):** for carriers flagged `requireAwbForLabel` (for example Daraz Express), `/label` and `/label/print` return `400 AWB_PENDING` until staff record the carrier's AWB. Check `label_ready` first. Receipts have no such gate.

Every label print (HTML or doc) increments a server-side print counter.

### `GET /v1/seller/shipments/:tn/label`: HTML label (4x6 layout)
- **Permission:** `label.print`. Query: none.
- **Response:** `200 text/html; charset=utf-8`.
- **Errors:** `AWB_PENDING`, `NOT_FOUND`, `OUT_OF_SCOPE`. Errors are JSON even on this route.

### `GET /v1/seller/shipments/:tn/receipt`: HTML counter receipt
- **Permission:** `shipment.read`
- **Query:** `reprint` = `"0"` | `"1"` (optional). `1` stamps the document as a reprint.
- **Response:** `200 text/html` (works for 80 mm and A4).
- The reference app auto-prints it via `window.Android.printHtml(html, title)` or a print window.

### `GET /v1/seller/shipments/:tn/receipt/print`: receipt as print-doc
- **Permission:** `shipment.read`
- **Query (`PrintDocQuery`):**
  - `width` = `"58"` | `"80"`. Default 58. Any other value returns 400.
  - `reprint` = `"0"` | `"1"`.
- **Response:** `200` JSON `PrintDoc` (see the format below).

### `GET /v1/seller/shipments/:tn/label/print`: label as print-doc
- **Permission:** `label.print`
- **Query:** `width` = `58` | `80`. `reprint` is accepted by the validator but **ignored** for labels.
- **Errors:** `AWB_PENDING` and the usual scope errors.
- The label's barcode encodes the carrier AWB if one exists, otherwise the tracking number.

### `GET /v1/seller/shipments/:tn/waybill`: carrier waybill PDF
- **Permission:** `label.print`
- **Response:** `200 application/pdf`, sent as an attachment named `<tn>-waybill.pdf`. It uses `Cache-Control: private, no-store` and a sandbox CSP. Download it as a blob or bytes.
- **Errors:** `404 NO_WAYBILL` (not uploaded yet), `404 FILE_MISSING`.
- The app opens it in the phone's PDF viewer, or downloads it on the web. Use this for 100 mm label printers.

### `GET /v1/seller/shipments/:tn/waybill/print`: carrier waybill as print-doc
- **Permission:** `label.print`
- **Query:** `width` = `58` | `80`.
- **Errors:** `404 NO_WAYBILL`.
- Built from fields extracted when the carrier PDF was uploaded. The document includes:
  - the LEOEX logo as a `raster` block
  - the courier name, a large inverted routing code, and the receiver block in double size
  - a COD or prepaid instruction, and the "Return to" sender block
  - the carrier's barcode/QR as rasters (on 58 mm paper, the AWB barcode is printed rotated sideways as a raster so it fits)
- `kind` = `"waybill"`.

### `POST /v1/seller/shipments/:tn/receipt/sms`: text the receipt to the sender
- **Permission:** `shipment.read`
- **Body (`ReceiptSmsDto`):** `{ "to"?: string (max 20) }`. This overrides the target number for this message only and is never saved. The app sends `{}`.
- Target number: `to`, otherwise the sender customer's phone, otherwise the seller's phone.
- **Response 201:** `{ "sent": true, "to": "0712345678", "error": null }`. The gateway can refuse the message, in which case you get `sent: false` and an `error` string.
- **Errors:** `400 NO_PHONE_NUMBER`, plus the scope errors.
- The SMS contains the company name, tracking number, recipient name, amount due now, COD, and the track URL.

### PrintDoc format (from `modules/labels/print-doc.ts`)
```ts
interface PrintDoc {
  title: string;                 // print job name / toast
  kind: 'receipt' | 'label' | 'waybill';
  widthMm: number;               // 58 or 80
  cols: number;                  // chars per line, font A: 58mm → 32, 80mm → 48
  dots: number;                  // printable width in dots: 58mm → 384, 80mm → 576 (203 dpi)
  blocks: PrintBlock[];
  complexScript: boolean;        // true if any text has non-ASCII (Sinhala/Tamil) → render as bitmap
}
```
The server has already wrapped every line to `cols`, so print lines as given. Block types:

| `kind` | Fields | Meaning / how the reference encoder prints it |
|---|---|---|
| `text` | `lines: string[]`, `align?: 'left'\|'center'\|'right'`, `bold?`, `size?: 1\|2`, `invert?`, `small?` | Pre-wrapped lines. `size: 2` is double width and height, so each line holds only `cols/2` characters. `invert` is white-on-black; pad the line to its full width so it reads as a bar. `small` is a hint for smaller text (image mode) |
| `heading` | `text` | Section title. Text mode prints it as a dash-ruled title across the width; image mode draws a rule |
| `row` | `left`, `right`, `bold?`, `indent?` | Label on the left, amount flush right across `cols`. `indent` adds 2 spaces. Wrap `left` if needed so `right` stays on the last line |
| `rule` | none | Horizontal line (`-` × cols) |
| `feed` | `lines: number` | Blank line feeds |
| `barcode` | `value`, `height?` (dots, default 60), `hri?` (print human-readable text), `module?` (bar width 1 to 6 dots) | Code 128, code set B (ESC/POS `GS k 73` with `{B` prefix). **Use the server's `module`**, because printers refuse barcodes wider than the head |
| `qr` | `value`, `scale?` (module size 1 to 16) | QR model 2, error correction M (`GS ( k`). Normally the tracking URL `https://leoex.lk/track/<tn>` |
| `raster` | `width`, `height` (dots), `data` (base64) | 1-bit bitmap, rows packed MSB-first, `ceil(width/8)` bytes per row. Send it as `GS v 0`; the reference app sends bands of 128 rows. Used for the logo and the carrier waybill parts |
| `cut` | none | Paper cut (`GS V 66 0`) if the printer supports it |

Encoding modes in the reference app (`escpos.js`):
- **text** mode uses the printer font, ASCII only; characters it cannot print are transliterated or dropped.
- **image** mode draws the text blocks on a canvas using the phone's fonts and sends them as a raster.
- **auto** mode picks image mode when `complexScript` is true.
- Barcode, QR and raster blocks are always sent as native commands in both modes.
- The app sets `width` from the printer settings (58 or 80).
- If Bluetooth printing fails, the app falls back to the HTML route plus the system print dialog.

Receipt document order:
1. company name (size 2), branch, address and phone
2. "REPRINT - NOT A SECOND PARCEL" (only when `reprint=1`)
3. barcode, tracking number, timestamp
4. Sender, then Deliver to, then Parcel sections
5. Charges rows, a rule, then "Total payable now" or "Paid at counter"
6. "RIDER COLLECTS AT THE DOOR" with the amount
7. note, QR code, track URL, footer, feed, cut

---

## 4. Cash & COD

### `GET /v1/seller/cod`: COD transactions
- **Permission:** `cod.read`. Note: `seller_staff` does NOT hold this permission by default.
- **Query:**
  - `page`, `per_page` (≤ 200).
  - `q` is accepted by validation but **ignored**.
- **Not branch-scoped.**
- Sort order: `createdAt` descending.
- **Response 200:**
```json
{
  "data": [
    {
      "tracking_number": "ABC-2026-000458",
      "recipient": "Nimal Perera",
      "courier": "Daraz Express",
      "expected_minor": "295000",
      "collected_minor": "0",
      "status": "PENDING",
      "collected_at": null,
      "remitted_at": null
    }
  ],
  "meta": { "page": 1, "per_page": 25, "total": 40, "total_pages": 2 },
  "summary": [
    { "status": "PENDING", "count": 14, "expected_minor": "1250000", "collected_minor": "0" }
  ]
}
```
- COD `status` values seen in code: `PENDING`, `COLLECTED`, `IN_REMITTANCE`, `DISPUTED`, `REMITTED`, `SETTLED`, `WRITTEN_OFF`. The dashboard counts the first four as "pending" and the last three as "settled". I did not verify the full Prisma enum.
- Money becomes payable to the seller only after the carrier remits it and it is reconciled.

### `GET /v1/seller/counter-cash`: parcels behind the counter-cash figure
- **Permission:** `shipment.read`. Branch-scoped. Returns up to 100 rows, newest first.
- Which parcels it includes:
  - sender-paid (`deliveryPayer = SENDER`)
  - not yet in a non-failed settlement
  - either not cancelled, or cancelled after pickup (charge still standing)
- **Response 200 (bare array):**
```json
[
  {
    "tracking_number": "ABC-2026-000458",
    "status": "DELIVERED",
    "recipient": "Nimal Perera",
    "sender": "Kamal Stores",
    "city": "Maharagama",
    "collected_minor": "45000",
    "yours_minor": "5000",
    "owed_minor": "40000",
    "currency": "LKR",
    "created_at": "..."
  }
]
```
- `collected_minor` is the delivery charge the shop took. `yours_minor` is the shop's margin. `owed_minor` is what the settlement will reclaim.
- For a parcel that came back, only the outbound-leg share is owed.
- The totals tie to `GET /v1/seller/account → counter_cash`. The app shows both on its "Till" screen.

(For wallet, top-ups, settlements, statements and earnings, see the other parts; they are not in this controller.)

---

## 5. Branches & sender customers

### `GET /v1/seller/branches`
- **Permission:** `shipment.read`
- Returns all non-deleted branches of the seller, including inactive ones, sorted by name. **Not branch-scoped.**
- **Response 200 (bare array):**
```json
[
  {
    "id": 3, "name": "Main Branch", "code": "MB", "phone": "0112345678",
    "is_active": true,
    "address": "12 Main St, Colombo 03",
    "city_id": 5,
    "orders": 812, "staff": 4
  }
]
```
- Only book from `is_active: true` branches that have an address. A branch without an address city gives `BRANCH_ADDRESS_MISSING`.
- Creating and editing branches (`POST /v1/seller/branches`, `PATCH /v1/seller/branches/:id`) is in a different controller.

### Sender customers: `v1/seller/customers`
"Customers" are the people and shops who **hand parcels to** the seller (senders). They are not recipients.
- The list is private to each seller.
- It holds one row per (seller, phone). Phones are normalised to `07XXXXXXXX`.
- Bookings can create or fill these rows automatically (see `customer` in `POST /orders`).

#### `GET /v1/seller/customers`
- **Permission:** `customer.read`
- **Query:**
  - `page`, `per_page` (≤ 200, default 25).
  - `q`: matches phone, altPhone, name, nic or code (contains; name/nic/code are case-insensitive).
  - `sellerId`: accepted by the DTO but **ignored** on the seller route, which always uses your own seller.
- Sort order: name ascending.
- **Response 200:**
```json
{
  "data": [
    {
      "id": "77", "seller_id": 12,
      "name": "Kamal Stores", "phone": "0712345678", "alt_phone": null,
      "email": null, "nic": null, "code": null,
      "address": "12 Main St", "city_id": 5,
      "notes": null, "blocked": false, "created_at": "...",
      "city": "Colombo 03", "seller": "My Shop", "orders": 23
    }
  ],
  "meta": { "page": 1, "per_page": 25, "total": 1, "total_pages": 1 }
}
```

#### `GET /v1/seller/customers/:id`
- **Permission:** `customer.read`. `:id` must be digits, otherwise `400 INVALID_ID`. A customer that is not yours gives `404 NOT_FOUND`.
- **Response 200:** the same object as a list row (without `orders`), plus `shipments` covering the last 50 orders:
```json
{
  "id": "77", "seller_id": 12, "name": "Kamal Stores", "phone": "0712345678",
  "alt_phone": null, "email": null, "nic": null, "code": null,
  "address": "12 Main St", "city_id": 5, "notes": null, "blocked": false,
  "created_at": "...", "city": "Colombo 03", "seller": "My Shop",
  "shipments": [
    {
      "tracking_number": "ABC-2026-000458",
      "recipient": "Nimal Perera", "recipient_phone": "0771234567",
      "destination": "Maharagama", "courier": "Daraz Express",
      "status": "DELIVERED", "status_label": "Delivered",
      "cod_minor": "295000", "created_at": "..."
    }
  ]
}
```

#### `POST /v1/seller/customers`
- **Permission:** `customer.write`
- **Body (`CustomerDto`):**

| Field | Type | Req | Rules |
|---|---|---|---|
| `name` | string | **yes** | 2 to 120 characters |
| `phone` | string | **yes** | 6 to 20 characters. Normalised |
| `altPhone` | string | no | Max 20 |
| `email` | string | no | Max 160. Stored lower-case |
| `nic` | string | no | Max 30 |
| `code` | string | no | Max 64. Your own customer code |
| `addressLine1` | string | no | Max 200 |
| `cityId` | int | no | > 0 |
| `notes` | string | no | Max 500 |

- **Response 201:** the customer object with the same fields as a list row, but without `city`, `seller` and `orders`.
- **Errors:** `400 CUSTOMER_EXISTS`, which includes `details: { id }` of the existing row so you can reuse it. Also `VALIDATION_FAILED`.

#### `PATCH /v1/seller/customers/:id`
- **Permission:** `customer.write`
- **Body:** any subset of the create fields (same rules), plus `blocked?: boolean`. `true` blocks the customer, and a blocked customer cannot be booked against.
  - Sending an empty string for an optional text field clears it.
  - `cityId` cannot be cleared, because it must be > 0.
- **Response 200:** the updated customer object.
- **Errors:**
  - `404 NOT_FOUND`
  - `400 CUSTOMER_EXISTS` (the new phone clashes with another customer)
  - `INVALID_ID`
  - `VALIDATION_FAILED`

---

## 6. Status reference

`SHIPMENT_STATUSES` (from `packages/shared-types/src/shipment-status.ts`). Rank is monotonic progress: a lower-rank event never moves a shipment backwards.

| Status | Label (`status_label`) | Rank | Terminal | Meaning |
|---|---|---|---|---|
| `CREATED` | Order created | 10 | no | Created (rarely seen; bookings start at CONFIRMED) |
| `CONFIRMED` | Confirmed | 20 | no | Booked, tracking number issued, waiting for pickup. **Initial status of every new booking** |
| `PICKUP_REQUESTED` | Pickup requested | 30 | no | A rider pickup has been requested |
| `PICKED_UP` | Picked up | 40 | no | The carrier has the parcel |
| `PROCESSING` | Processing | 50 | no | Being processed at the carrier |
| `IN_TRANSIT` | In transit | 60 | no | Moving between facilities |
| `AT_HUB` | Arrived at hub | 65 | no | At a sorting hub |
| `OUT_FOR_DELIVERY` | Out for delivery | 80 | no | With the delivery rider |
| `DELIVERY_ATTEMPTED` | Delivery attempted | 85 | no | Attempt failed; will retry, or needs a seller decision |
| `RETURN_REQUESTED` | Return requested | 86 | no | Return to sender requested |
| `RETURNING` | Returning to sender | 90 | no | On the way back |
| `DELIVERED` | Delivered | 100 | **yes** | Delivered |
| `RETURNED` | Returned to sender | 100 | **yes** | Back with the seller |
| `FAILED` | Delivery failed | 100 | **yes*** | Failed. *Can still move to RETURN_REQUESTED or RETURNING |
| `CANCELLED` | Cancelled | 100 | **yes** | Cancelled |

Allowed transitions (normal flow):
- CONFIRMED → PICKUP_REQUESTED, PICKED_UP, CANCELLED or FAILED
- PICKED_UP onwards → PROCESSING, IN_TRANSIT, AT_HUB, OUT_FOR_DELIVERY, RETURN_REQUESTED or FAILED
- OUT_FOR_DELIVERY → DELIVERED, DELIVERY_ATTEMPTED, AT_HUB, RETURN_REQUESTED or FAILED

The reference app treats CREATED, CONFIRMED and PICKUP_REQUESTED as "cancellable" (a cancel request is allowed), and DELIVERED, RETURNED, FAILED and CANCELLED as "done".

Other enums seen here:
- `booking_state` is `PENDING` at creation. The later values are set by the carrier gateway and I did not enumerate them.
- `deliveryPayer`: `SENDER` or `RECIPIENT`.
- Draft `status`: `OPEN`, `CONVERTED` or `DISCARDED`.
- COD `status`: see §4.
- Charge line `type` values seen:
  - `SELLER_MARGIN`, `PLATFORM_MARGIN`, `COD_FEE`
  - `PICKUP_FEE`, `INSURANCE_FEE`, `PACKAGING_FEE`, `REATTEMPT_FEE`
  - `TAX`, `DISCOUNT`, `COURIER_COST`, `COURIER_RETURN_COST`
  - Sellers only see lines where they are payer or payee.
- Charge line `payer` and `payee` are `Party` values, such as `CUSTOMER`, `SELLER` and `PLATFORM`.

---

## 7. Permission reference

### Permissions required by the endpoints in this document

| Endpoint | Permission |
|---|---|
| `POST /v1/seller/quotes` | `order.create` |
| `POST /v1/seller/orders` | `order.create` (+ `Idempotency-Key` header) |
| `GET /v1/seller/account` | `shipment.read` |
| `GET /v1/seller/dashboard` | `order.read` |
| `GET /v1/seller/shipments` | `shipment.read` |
| `GET /v1/seller/shipments/:tn` | `shipment.read` |
| `GET /v1/seller/shipments/:tn/label` | `label.print` |
| `GET /v1/seller/shipments/:tn/label/print` | `label.print` |
| `GET /v1/seller/shipments/:tn/receipt` | `shipment.read` |
| `GET /v1/seller/shipments/:tn/receipt/print` | `shipment.read` |
| `POST /v1/seller/shipments/:tn/receipt/sms` | `shipment.read` |
| `GET /v1/seller/shipments/:tn/waybill` | `label.print` |
| `GET /v1/seller/shipments/:tn/waybill/print` | `label.print` |
| `GET /v1/seller/order-drafts` | `shipment.read` |
| `GET /v1/seller/counter-cash` | `shipment.read` |
| `GET /v1/seller/branches` | `shipment.read` |
| `GET /v1/seller/cod` | `cod.read` |
| `GET /v1/seller/customers`, `GET /v1/seller/customers/:id` | `customer.read` |
| `POST /v1/seller/customers`, `PATCH /v1/seller/customers/:id` | `customer.write` |
| `GET /v1/public/cities`, `GET /v1/public/countries` | none (public) |

### Default seller roles (`DEFAULT_ROLE_PERMISSIONS`)
Custom roles and per-user ALLOW/DENY overrides exist in the platform, so a given login may differ from these defaults.

- **`seller_owner`** (whole business, scope SELLER):
  - `order.create`, `order.read`, `order.update`, `order.cancel`, `order.cancel_request`
  - `customer.read`, `customer.write`
  - `shipment.read`, `label.print`, `pickup.manage`
  - `branch.manage`, `staff.manage`
  - `pricing.view`, `cod.read`, `settlement.read`, `wallet.manage`
  - `return.read`, `return.manage`
  - `report.view`, `report.export`
- **`branch_manager`** (own branches, scope BRANCH):
  - `order.create`, `order.read`, `order.update`, `order.cancel`, `order.cancel_request`
  - `customer.read`, `customer.write`
  - `shipment.read`, `label.print`, `pickup.manage`, `staff.manage`
  - `pricing.view`, `cod.read`
  - `return.read`, `return.manage`, `report.view`
- **`seller_staff`** (own branch, scope BRANCH):
  - `order.create`, `order.read`, `order.cancel_request`
  - `shipment.read`, `label.print`, `pickup.manage`
  - `customer.read`, `customer.write`
  - It has no `cod.read`, so `/cod` returns 403 `NO_PERMISSION`.

### All seller-relevant permission strings
`order.create`, `order.read`, `order.update`, `order.cancel`, `order.cancel_request`, `shipment.read`, `label.print`, `pickup.manage`, `customer.read`, `customer.write`, `branch.manage`, `staff.manage`, `pricing.view`, `cod.read`, `settlement.read`, `wallet.manage`, `return.read`, `return.manage`, `report.view`, `report.export`.

The full platform list also includes admin-only keys, for example `shipment.status.update`, `shipment.assign_awb`, `finance.view` and `settlement.run`. Seller logins never hold those.

To show or hide features, read the current user's effective permissions from the sign-in / me response (Part 1). Otherwise, handle `403 NO_PERMISSION` gracefully.

---

## 8. Things I am unsure about / caveats
- **Live tracking-number prefix:** the prefix is configured server-side and I did not read its value.
- **`booking_state` values beyond `PENDING`:** set by the carrier gateway; not enumerated here.
- **Full COD status enum:** the list in §4 comes from code usage, not from the Prisma schema.
- **Accepted but not persisted:** `parcel.description` and `destination.landmark` pass validation, but the create path does not store them.
- **Default payer mismatch:** the `default_payer` from `/account` is not exactly what the server applies when `deliveryPayer` is left out (it differs when COD is 0 for `COD_INCLUSIVE` sellers). Always send `deliveryPayer`.
- **Pending responses on the normal path:** because of the draftable codes, `POST /orders` with a `courierServiceId` can still come back as `{ pending: true, ... }` (for example when over the credit limit). Always check `pending` first.

---

# LEOEX Seller API: Part 3, seller operations

Base URL: `https://leoex.lk`. Every path below sits under `/v1/seller/`.

This part covers three controllers: `SellerOpsController`, `SellerOnboardingController` and `SellerTopupsController` (source is `apps/api/src/modules/seller/`). It also covers the push-notification wiring. Everything here comes from reading the source. Anything I'm unsure about is marked **Unsure**.

---

## 0. Conventions that apply to every endpoint here

### Auth and guards
- Send `Authorization: Bearer <access_token>` on every request. You get the token from the auth endpoints, which are documented in another part. The official app also sends `X-App-Version: <version>`. The server doesn't need it.
- Three guards run on every route, in this order:
  1. **AuthGuard**: rejects a missing or invalid token with `401`.
  2. **SellerSurfaceGuard**: the login must have type `SELLER_USER`. Otherwise you get `403 NOT_SELLER_SURFACE`. The login must also be attached to a seller. Otherwise you get `403 SELLER_NOT_ACTIVE`.
  3. **PermissionGuard**: the login must hold the permission listed for the route. Otherwise you get `403 NO_PERMISSION` with a message like `Missing permission "settlement.read"`.
- **What each seller account status can do** (from `common/seller-access.ts`):
  - `APPROVED`: everything.
  - `PENDING`, `REJECTED`, `SUSPENDED`:
    - All `GET` requests are allowed.
    - Writes are allowed only on `documents*`, `bank-accounts*`, `profile`, `password`, `tickets*`, `notifications/read`, `branches*`, `staff*`, `devices*` and `topups*`.
    - Every other write returns `403 SELLER_NOT_ACTIVE`. That includes return decisions, cancel, cancel-request, withdraw and pickups. The error carries `details: { status, reason }` and a human message, for example "Your account is waiting for approval…".
  - `DISABLED`: `GET` requests only. Every write returns `403 SELLER_NOT_ACTIVE` ("This account has been closed.").
- A login can be limited to certain branches: branch managers and counter staff are scoped to their own branches. For those logins, list queries return only those branches. An explicit branch id outside that set returns `403 BRANCH_NOT_ALLOWED` ("Your login is limited to your own branch").

### Default permissions by role
These come from `packages/shared-types/src/permissions.ts`. Admins can also add or remove individual permissions for a single user, so **always read `GET /v1/seller/profile` → `me.permissions`** to decide what to show. Don't infer permissions from the role.

| Permission | seller_owner | branch_manager | seller_staff |
|---|---|---|---|
| order.read | yes | yes | yes |
| order.cancel | yes | yes | – |
| order.cancel_request | yes | yes | yes |
| pickup.manage | yes | yes | yes |
| branch.manage | yes | – | – |
| staff.manage | yes | yes | – |
| return.read / return.manage | yes | yes | – |
| report.view | yes | yes | – |
| settlement.read | yes | – | – |
| wallet.manage | yes | – | – |

### Request validation
- JSON bodies go through a global `ValidationPipe` with `whitelist: true, forbidNonWhitelisted: true, transform: true`.
  - **Sending a field the endpoint doesn't declare returns 400.** For example, sending `isActive` to `POST /branches` fails. This applies to multipart text fields too.
  - Implicit type conversion is **off**. Send JSON numbers as numbers and booleans as booleans.
- When validation fails, you get `400` with `code: "VALIDATION_FAILED"`. `message` holds the first problem and `details.errors` holds all of them.

### Error envelope
Every error has this shape:
```json
{ "error": { "code": "NOT_FOUND", "message": "Shipment not found", "details": null, "trace_id": "…" } }
```
- `details` is left out when there are none.
- A 5xx always says "Something went wrong on our side". Quote the `trace_id` to support.
- A `503` with code `MAINTENANCE` means the platform is in maintenance mode. `message` holds the admin's text.
- Rate limit: 300 requests per minute per client (global bucket). Going over returns `429 RATE_LIMITED`.

### Money
- **Every amount is a string of minor units (LKR cents)**, and field names end in `_minor`. For example, `"47500"` means Rs 475.00. Parse with a BigInt or decimal type, never a float.
- Signed values (balances, running totals, statement lines) can start with `-`.
- Amounts you send use the same format: digits only, no sign, at most 12 digits.
- Currency is given separately as `currency`, normally `"LKR"`.

### IDs
- Most ids are returned as **strings** because they're BigInts: settlement, ticket, staff, document, top-up and notification ids.
- Some ids are **numbers**: branch, city, courier, zone and slab ids (`intId`).
- Path ids must match `^\d{1,18}$`. Otherwise you get `400 INVALID_ID`.

### Dates and times
- Timestamps in responses are ISO-8601 UTC strings, for example `"2026-09-28T04:12:00.000Z"`.
- "Day" parameters are `YYYY-MM-DD` and mean a **Colombo calendar day (Asia/Colombo, UTC+05:30)**. A range is inclusive at both ends.

### Tracking numbers in paths
- Use the tracking number shown to the user, for example `AVC-2026-000458`. The prefix is configurable.
- The server normalises it by uppercasing and removing anything that isn't A–Z or 0–9, so dashed and undashed forms both work. URL-encode it anyway.
- A shipment that doesn't exist or doesn't belong to this seller or branch returns `404 NOT_FOUND` ("Shipment not found").

### Caching
Every `/v1/*` response except `/v1/public/*` is sent with `Cache-Control: no-store`, and ETags are removed. Don't depend on 304 responses.

---

## Profile, account & staff

### GET `/v1/seller/profile`
- **Permission:** `order.read`
- **Query:** none
- **Response 200:**
```json
{
  "business": {
    "name": "Kandy Books", "owner": "N. Perera", "phone": "0771234567", "email": "shop@example.lk",
    "status": "APPROVED", "registration_no": "PV12345",
    "selection_strategy": "CHEAPEST", "settlement_cycle": "WEEKLY", "cod_mode": "COD_INCLUSIVE",
    "plan": "Standard"
  },
  "me": {
    "name": "N. Perera", "email": "owner@example.lk", "phone": "0771234567", "locale": "en",
    "roles": ["seller_owner"],
    "permissions": ["order.create", "order.read", "settlement.read", "..."]
  },
  "bank_accounts": [
    { "id": "3", "bank": "Commercial Bank", "branch": "Kandy", "last4": "4321", "holder": "N. Perera", "is_primary": true, "verified": false }
  ]
}
```
- **Field values:**
  - `status`: `PENDING | APPROVED | REJECTED | SUSPENDED | DISABLED`
  - `selection_strategy`: `MANUAL | CHEAPEST | FASTEST | RECOMMENDED | PRIORITY`
  - `settlement_cycle`: `DAILY | WEEKLY | BIWEEKLY | MONTHLY | ON_DEMAND | THRESHOLD`
  - `cod_mode`: `COD_INCLUSIVE | SELLER_PAID`
  - `plan`: can be `null`
- **Notes:**
  - Use `me.permissions` to hide menu items the login can't use. For example, a counter clerk has no `report.view` or `settlement.read`.
  - The response doesn't include the user id. The app gets `user_id` from the login response. `POST /devices` also returns it as `external_id`.

### PATCH `/v1/seller/profile`
- **Permission:** `order.read` (every seller login)
- **Body:** JSON. Every field is optional.

| field | type | rules |
|---|---|---|
| name | string | max 120 |
| phone | string | max 40 |
| email | string | max 160. The format isn't validated, and the value is lower-cased. |
| selectionStrategy | string | one of `MANUAL, CHEAPEST, FASTEST, RECOMMENDED, PRIORITY`. **Applied only if the login has the `seller_owner` role. For any other login it's silently ignored.** Changes the seller-level default carrier choice. |
| locale | string | `en`, `si` or `ta` |

- **Response 200:** `{ "saved": true }`
- **Notes:**
  - `name`, `phone`, `email` and `locale` update the **logged-in user**, not the business record.
  - There's no uniqueness check on the email in this handler. **Unsure** whether a database unique constraint then returns a 409.

### POST `/v1/seller/password`
- **Permission:** `order.read`
- **Body:**
  - `current`: string, required
  - `next`: string, required, 10 to 200 characters
- **Password policy:** at least 10 characters, and not on the common-password blocklist. Mixed case, digits and symbols aren't required.
- **Response 200:** `{ "changed": true, "other_sessions_ended": 2 }`
- **Errors:**
  - `400 WRONG_PASSWORD`
  - `400 WEAK_PASSWORD`: `message` is the first problem and `details` lists them all
  - `400 VALIDATION_FAILED`
- **Note:** every refresh session for the user is revoked, including the current one's refresh token. The current access token keeps working until it expires. After that the app must log in again.

### POST `/v1/seller/bank-accounts`
- **Permission:** `wallet.manage` (owner only by default)
- **Body:**

| field | type | rules |
|---|---|---|
| bankName | string | required, 2–120 |
| branchName | string | optional, max 120 |
| accountNumber | string | required, 6–40. Non-digits are stripped, and at least 6 digits must remain. |
| holderName | string | required, 2–120 |

- **Response 201:**
```json
{ "id": "7", "last4": "4321", "is_primary": true, "verified": false, "note": "We verify new accounts before the first payout." }
```
- **Errors:** `400 INVALID_ACCOUNT` (fewer than 6 digits), `400 VALIDATION_FAILED`
- **Notes:**
  - The first account added becomes primary. The full number is stored encrypted and is never returned.
  - There's **no GET, PATCH or DELETE** for bank accounts in this controller. List them through `GET /profile` → `bank_accounts`, or `GET /onboarding` → `checklist.bank`.
  - Staff verify accounts. `verified` flips to `true` later.
  - Allowed while the seller is PENDING, REJECTED or SUSPENDED.

### POST `/v1/seller/branches`
- **Permission:** `branch.manage` (owner)
- **Body:**

| field | type | rules |
|---|---|---|
| name | string | required, 2–120 |
| code | string | optional, max 20. Stored upper-cased. |
| phone | string | optional, max 40 |
| line1 | string | required, 3–200 (street address) |
| cityId | integer | required (a city id from the city list, documented in another part) |
| postalCode | string | optional, max 20 |

- **Response 201:** `{ "id": 12, "name": "Kandy counter" }`
- **Errors:** `400 CITY_NOT_FOUND`, `400 VALIDATION_FAILED`
- **Note:** also creates the branch address and a "Main pickup" pickup location.

### PATCH `/v1/seller/branches/:id`
- **Permission:** `branch.manage`
- **Path:** `id` is the numeric branch id
- **Body:** any subset of the `POST /branches` fields, plus `isActive` (boolean, optional).
- **Response 200:** `{ "id": 12, "name": "Kandy counter", "is_active": true }`
- **Errors:** `404 NOT_FOUND` ("Branch not found"), `403 BRANCH_NOT_ALLOWED`, `400 INVALID_ID`
- **Notes:**
  - The address is updated only when `line1` or `cityId` is present.
  - An unknown `cityId` on update is **not** rejected. It's ignored, and the city fields stay as they were. **Unsure** whether that's intended.
- **Listing branches:** there's no `GET /branches` in this controller. The app calls `GET /v1/seller/branches`, which is served elsewhere and documented in another part.

### GET `/v1/seller/staff`
- **Permission:** `staff.manage`
- **Response 200:** an array, newest first.
```json
[
  { "id": "44", "name": "Kamal", "email": "kamal@example.lk", "phone": "0770000000",
    "branch": "Kandy counter", "role": "Seller staff", "is_active": true,
    "last_login_at": "2026-09-27T09:10:00.000Z", "is_me": false }
]
```
- `role` is the role's display name.
- **Note:** this list isn't narrowed to a branch manager's own branches, so managers see staff across the seller. Only writes check the branch.

### POST `/v1/seller/staff`
- **Permission:** `staff.manage`
- **Body:**

| field | type | rules |
|---|---|---|
| branchId | integer | required, must belong to this seller (and be in scope for a branch manager) |
| name | string | required, 2–120 |
| email | string | required, max 160. Lower-cased. Must be unique across the platform. |
| phone | string | optional, max 40 |
| password | string | required, 10–200, same policy as above |
| roleSlug | string | `branch_manager` or `seller_staff` |

- **Response 201:** `{ "id": "88", "email": "kamal@example.lk", "role": "Seller staff", "branch": "Kandy counter" }`
- **Errors:** `400 WEAK_PASSWORD`, `400 BRANCH_NOT_FOUND`, `400 EMAIL_TAKEN`, `403 BRANCH_NOT_ALLOWED`, `400 VALIDATION_FAILED`

### PATCH `/v1/seller/staff/:id`
- **Permission:** `staff.manage`
- **Path:** `id` is the staff row id (the `id` from `GET /staff`, as a string)
- **Body:** `{ "isActive": false }`. Boolean, required.
- **Response 200:** `{ "id": "44", "is_active": false }`
- **Errors:** `404 NOT_FOUND`, `400 CANNOT_DISABLE_SELF`, `403 BRANCH_NOT_ALLOWED`, `400 INVALID_ID`
- **Note:** disabling a staff member revokes all their sessions.

---

## Onboarding & documents

### GET `/v1/seller/onboarding`
- **Permission:** `order.read`
- Works in every account status. Use it to drive the "complete your account" screen.
- **Response 200:**
```json
{
  "status": "PENDING",
  "reason": null,
  "business": "Kandy Books",
  "applied_at": "2026-09-20T05:00:00.000Z",
  "approved_at": null,
  "plan": null,
  "checklist": {
    "identity": { "done": false, "hint": "A business registration, or both sides of the owner NIC" },
    "bank": { "done": true, "verified": false, "hint": "Where COD and settlements are paid" },
    "pickup_address": { "done": true, "hint": "At least one branch with a city we can pick up from" }
  },
  "documents": [
    { "type": "BUSINESS_REGISTRATION", "label": "Business registration (BR)", "status": "MISSING", "reject_reason": null, "uploaded_at": null },
    { "type": "NIC_FRONT", "label": "Owner NIC — front", "status": "PENDING", "reject_reason": null, "uploaded_at": "…" },
    { "type": "NIC_BACK", "label": "Owner NIC — back", "status": "REJECTED", "reject_reason": "Blurry", "uploaded_at": "…" }
  ],
  "history": [ { "id": "5", "type": "NIC_BACK", "status": "REJECTED", "reject_reason": "Blurry", "uploaded_at": "…" } ]
}
```
- **Field values:**
  - `documents[].status`: `MISSING | PENDING | APPROVED | REJECTED`. Only the latest upload of each type counts.
  - `history` lists every upload, newest first.
  - `reason` is the seller status reason, for example why the application was rejected.
- **Identity rule:** `identity.done` is true when BUSINESS_REGISTRATION is PENDING or APPROVED, **or** when both NIC_FRONT and NIC_BACK are PENDING or APPROVED.

### GET `/v1/seller/documents`
- **Permission:** `order.read`
- **Response 200:** an array, newest first.
  `[{ "id": "5", "type": "NIC_FRONT", "status": "PENDING", "reject_reason": null, "uploaded_at": "…" }]`

### POST `/v1/seller/documents`: upload a KYC document (multipart)
- **Permission:** `order.read`. Allowed while PENDING, REJECTED or SUSPENDED. Refused when DISABLED.
- **Content-Type:** `multipart/form-data`. Let the HTTP client set the boundary, and don't force `application/json`.
- **Fields:**

| field | kind | rules |
|---|---|---|
| `file` | file part | **required**, exactly one file, field name must be `file` |
| `type` | text | required: `BUSINESS_REGISTRATION`, `NIC_FRONT`, `NIC_BACK`, `BANK_PROOF`, `ADDRESS_PROOF` or `OTHER` |
| `note` | text | optional, max 200. Accepted but **not stored** by the current code. |

- **Allowed types:** `image/jpeg`, `image/png`, `image/webp`, `application/pdf`.
  - The server reads the file's magic bytes. The part's declared Content-Type **must match** the real format.
  - Send JPEGs as `image/jpeg`. HEIC isn't accepted, so convert it on the device first.
- **Size limit:** 8 MB (8 × 1024 × 1024 bytes).
- **Response 201:** `{ "id": "9", "type": "NIC_FRONT", "status": "PENDING", "uploaded_at": "…" }`
- **Errors:**
  - `400 FILE_REQUIRED` ("Attach a file")
  - `400 UNSUPPORTED_FILE` ("Upload a JPG, PNG, WEBP or PDF", or the file isn't readable as one)
  - `400 FILE_TYPE_MISMATCH` (declared type differs from the actual content)
  - `400 FILE_TOO_LARGE`
  - Multer's own limit error: an oversize file can come back as HTTP **413** with code `ERROR`, or a wrong or extra file field as `400 BAD_REQUEST` "Unexpected field". **Unsure** of the exact messages.
  - `403 SELLER_NOT_ACTIVE`
  - `400 VALIDATION_FAILED` (bad `type`, or an extra text field)
- **Example:**
  ```
  curl -H "Authorization: Bearer $T" -F type=NIC_FRONT -F "file=@nic.jpg;type=image/jpeg" https://leoex.lk/v1/seller/documents
  ```
- **Note:** the official app doesn't currently call this route. The web portal does.

### GET `/v1/seller/documents/:id/file`
- **Permission:** `order.read`
- **Response:** the raw bytes. Not JSON.
- **Headers:**
  - `Content-Type`: the stored mime type
  - `Content-Length`
  - `Content-Disposition`: `attachment` for PDFs, `inline` for images
  - `Cache-Control: private, no-store`
  - A sandboxing CSP
- **Errors (JSON):** `404 NOT_FOUND` ("Document not found"), `404 FILE_MISSING`, `400 INVALID_ID`

### POST `/v1/seller/devices`: register this phone for push
- **Permission:** `order.read`. Allowed in every status except DISABLED.
- **Body (JSON):**

| field | type | rules |
|---|---|---|
| token | string | **required**, max 300. **The OneSignal push *subscription id*** of this install (`OneSignal.User.pushSubscription.id`). This is **not** the FCM or APNs token. |
| platform | string | **required**: `android`, `ios` or `web` |
| app | string | optional, max 40. Defaults to `"seller"`. **Send `"seller"`.** The server's fallback delivery path filters devices by `app`. |

- **Response 201:** `{ "id": "31", "external_id": "57" }`. `external_id` is **this user's id as a string**. It's the value you pass to `OneSignal.login()`.
- **Errors:**
  - `409 TOKEN_IN_USE`: the subscription id is active under a different user. Tell the user "This device is registered to another account. Sign out of that account first."
  - `400 VALIDATION_FAILED`
- **Notes:**
  - The call is an upsert keyed on `token`. Calling it on every app start is safe. The official app calls it at login, on launch, 4 s after launch, and whenever the native subscription id changes.
  - There's **no unregister endpoint** here. On sign-out the app calls `OneSignal.logout()` natively. **Unsure** whether logout on the auth side deactivates device rows.

### GET `/v1/seller/rates`: see "Rates & couriers" below.

---

## Returns, cancellations & pickups

### GET `/v1/seller/returns`
- **Permission:** `return.read`. Branch-scoped logins see only their own branches.
- **Response 200:**
```json
{
  "needs_decision": [
    { "tracking_number": "AVC-2026-000458", "status": "DELIVERY_ATTEMPTED", "status_label": "Delivery attempted",
      "recipient": "S. Silva", "phone": "0771234567", "address": "12 Temple Rd, Kandy",
      "attempts": 1, "reason": "Customer not reachable", "cod_minor": "250000",
      "last_event_at": "2026-09-27T08:00:00.000Z" }
  ],
  "returns": [
    { "id": "14", "tracking_number": "AVC-2026-000400", "origin": "FAILED_DELIVERY", "status": "REQUESTED",
      "reason": "SELLER_ACCEPTED", "fee_minor": "0", "fee_waived": false,
      "requested_at": "…", "received_at": null }
  ]
}
```
- **Field values:**
  - `needs_decision` holds shipments in status `DELIVERY_ATTEMPTED` or `FAILED`.
  - `reason` is the latest failed or attempted event's description, or `null`.
  - `returns[].origin`: `FAILED_DELIVERY | CUSTOMER_REQUEST | SELLER_RECALL | CARRIER_INITIATED`
  - `returns[].status`: `REQUESTED | ACCEPTED | RETURNING | RECEIVED | REJECTED | CANCELLED`
  - `returns[].reason` is the free text if there is any, otherwise the reason code.
- There's no pagination. Both lists are returned in full.

### POST `/v1/seller/returns/:trackingNumber/decision`
- **Permission:** `return.manage`. The account must be APPROVED.
- **Body:**

| field | type | rules |
|---|---|---|
| action | string | **required**: `REATTEMPT`, `CORRECT_ADDRESS` or `RETURN` |
| line1 | string | optional, max 200. New street address, used with CORRECT_ADDRESS. |
| cityId | integer | optional. New city, used with CORRECT_ADDRESS. |
| phone | string | optional, max 40. New contact phone for this delivery, used with CORRECT_ADDRESS. |
| note | string | optional, max 400 |

- **What each action does:**
  - `REATTEMPT`: reopens the parcel for redelivery.
  - `CORRECT_ADDRESS`: updates this delivery's address (not the recipient's saved record), then reopens it for redelivery.
  - `RETURN`: creates a return request and moves the shipment to `RETURN_REQUESTED`.
- **Response 201:** `{ "tracking_number": "AVC-2026-000458", "action": "REATTEMPT" }`
- **Errors:**
  - `404 NOT_FOUND`
  - `400 NOT_FAILED` ("This parcel is not awaiting a decision")
  - `409 ALREADY_DECIDED` (a race: refresh)
  - `403 SELLER_NOT_ACTIVE`
  - `400 VALIDATION_FAILED`
- **Note:** a return charge may apply according to the return policy. The API doesn't return the fee here.

### POST `/v1/seller/shipments/:trackingNumber/cancel`: cancel immediately (before pickup)
- **Permission:** `order.cancel` (owner and branch manager, not counter staff). The account must be APPROVED.
- **Body:** `{ "reason": "Customer changed mind" }`. `reason` is optional, max 300, and defaults to "Cancelled by seller". Send `{}` if you have no reason.
- **Response 201:**
```json
{ "tracking_number": "AVC-2026-000458", "status": "CANCELLED", "charges": "No delivery charge — cancelled before pickup." }
```
- **Errors:**
  - `404 NOT_FOUND`
  - `400 ALREADY_TERMINAL` ("This parcel is already delivered" and similar)
  - `400 ALREADY_DISPATCHED`: the carrier has collected it, so ask for a return instead
  - `409 STATUS_CHANGED`: reload and try again
  - `403 SELLER_NOT_ACTIVE`
- **Notes:**
  - Statuses a seller may cancel from: `CREATED`, `CONFIRMED`, `PICKUP_REQUESTED`. The official app uses the same list.
  - Any charge lines are reversed. The carrier is told asynchronously after the fact.
  - **How the official app behaves:** it uses **cancel-request** (below) rather than this endpoint. **Unsure** why. Probably because a parcel already booked with the carrier needs staff to call the carrier. Offer direct cancel only if `me.permissions` contains `order.cancel`.

### POST `/v1/seller/shipments/:trackingNumber/cancel-request`: ask staff to cancel
- **Permission:** `order.cancel_request` (all seller roles). The account must be APPROVED.
- **Body:** `{ "reason": "Duplicate order" }`. `reason` is **required**, 3–300 characters.
- **Response 201:**
```json
{ "id": "21", "tracking_number": "AVC-2026-000458", "status": "REQUESTED",
  "note": "Our team will confirm shortly. Keep the parcel until then — the delivery charge is only dropped once the cancellation is approved." }
```
- **Errors:**
  - `404 NOT_FOUND`
  - `400 ALREADY_TERMINAL`
  - `400 ALREADY_DISPATCHED` ("The carrier has already collected this parcel. Ask for it to be sent back from the Returns screen instead.")
  - `400 ALREADY_REQUESTED`
  - `403 SELLER_NOT_ACTIVE`
  - `400 VALIDATION_FAILED`
- **Outcome:** staff approve or reject the request. The seller then gets an in-app notification with event `shipment.cancel_request_approved` or `shipment.cancel_request_rejected`, plus a push if a PUSH template exists for that event.

### POST `/v1/seller/shipments/:trackingNumber/cancel-request/withdraw`
- **Permission:** `order.cancel_request`. The account must be APPROVED.
- **Body:** none. Send `{}` or nothing.
- **Response 201:** `{ "tracking_number": "AVC-2026-000458", "status": "WITHDRAWN" }`
- **Errors:** `404 NOT_FOUND`, `400 NOT_REQUESTED` (no open request)

### GET `/v1/seller/pickups`
- **Permission:** `pickup.manage`. Branch-scoped.
- **Response 200:** an array, latest window first.
```json
[ { "id": "9", "status": "REQUESTED", "branch": "Kandy counter", "courier": "Daraz Express", "parcels": 12,
    "window_from": "2026-09-28T04:30:00.000Z", "window_to": "2026-09-28T08:30:00.000Z",
    "courier_ref": null, "rider": null, "rider_phone": null } ]
```
- `status`: `REQUESTED | SCHEDULED | COMPLETED | CANCELLED | FAILED`

### GET `/v1/seller/pickups/ready`
- **Permission:** `pickup.manage`
- **Query:** `branch_id`, optional integer. A non-integer returns `400 BAD_REQUEST` ("Validation failed (numeric string is expected)").
- **What's returned:** parcels in `CONFIRMED` that aren't already on an open (REQUESTED or SCHEDULED) pickup.
- **Response 200:**
```json
[ { "tracking_number": "AVC-2026-000458", "courier_id": 2, "courier": "Daraz Express", "branch_id": 12,
    "recipient": "S. Silva", "destination": "Kandy", "weight_grams": 500, "cod_minor": "250000" } ]
```
- **Error:** `403 BRANCH_NOT_ALLOWED`

### POST `/v1/seller/pickups`: create a pickup request (manifest)
- **Permission:** `pickup.manage`. The account must be APPROVED.
- **Body:**

| field | type | rules |
|---|---|---|
| branchId | integer | required, owned by this seller and in scope |
| courierId | integer | required |
| windowFrom | string | required, ISO-8601 date-time (e.g. `new Date(...).toISOString()`) |
| windowTo | string | required, ISO-8601, must be after `windowFrom` |
| trackingNumbers | string[] | required, 1–500 items, each max 40 characters |
| notes | string | optional, max 300 |

- **Which parcels are taken:** only those that are this branch's, on this courier, `CONFIRMED`, and not already on an open pickup. The rest are skipped silently and counted in `skipped`.
- **Response 201:** `{ "id": "10", "parcels": 11, "skipped": 1 }`
- **Errors:**
  - `400 BRANCH_NOT_FOUND`
  - `403 BRANCH_NOT_ALLOWED`
  - `400 INVALID_WINDOW`
  - `400 NO_PARCELS` ("None of those parcels are with that carrier and ready for pickup")
  - `403 SELLER_NOT_ACTIVE`
- **Notes:**
  - The chosen parcels move to `PICKUP_REQUESTED`.
  - Parcels from different branches need separate requests. The app enforces this, and the server filters on `branchId`.
  - Group the `/pickups/ready` rows by `courier_id` and `branch_id` before you submit.

---

## Money: day book, statements, earnings, payout, settlements, top-ups

### GET `/v1/seller/day-book`
- **Permission:** `report.view` (owner and branch manager)
- **Query:**

| param | type | rules |
|---|---|---|
| from | `YYYY-MM-DD` | optional. Defaults to `to`. |
| to | `YYYY-MM-DD` | optional. Defaults to today in Colombo. |
| branch_id | integer | optional. Otherwise the login's branch scope applies. |

- **Range rules:** inclusive at both ends, in Colombo days. `from > to` returns `400 BAD_RANGE`. More than 92 days returns `400 RANGE_TOO_LONG`. A bad date format returns `400 VALIDATION_FAILED` ("from must be YYYY-MM-DD").
- **Response 200:**
```json
{
  "from": "2026-09-01", "to": "2026-09-28", "currency": "LKR", "timezone": "Asia/Colombo",
  "totals": { "date": "", "booked": { …BookedTotals }, "delivered": { "parcels": 40, "cod_collected_minor": "9800000" } },
  "days": [ { "date": "2026-09-28", "booked": { … }, "delivered": { … } } ],
  "by_branch": [ { "id": "12", "name": "Kandy counter", "date": "", "booked": { … }, "delivered": { … } } ],
  "by_staff":  [ { "id": "57", "name": "Kamal", "date": "", "booked": { … }, "delivered": { … } } ]
}
```
- **`BookedTotals` fields:**
  - Counts (numbers): `parcels`, `delivered`, `failed`, `returned`, `cancelled`
  - Amounts (strings): `goods_minor` (the shop's own sales), `delivery_at_door_minor`, `cod_expected_minor`, `delivery_charges_minor`, `margin_minor` (the seller's cut of the charge), `counter_cash_minor` (charges the sender paid at the counter), `counter_cash_owed_minor`
- **Notes:**
  - `days` is zero-filled and sorted newest first.
  - `booked.*` is keyed on the booking day. `delivered.*` is keyed on the delivery day. The two clocks are kept apart on purpose.
  - In `by_branch` and `by_staff`, an `id` of `null` means no branch, or the booking user wasn't recorded.

### GET `/v1/seller/statement`: running-balance account statement
- **Permission:** `settlement.read` (owner)
- **Query:**
  - `from`, `to`: optional.
  - `YYYY-MM-DD` is read as a Colombo day. `from` is the start of that day, and `to` is the end of that day.
  - Any other string that `new Date()` can parse (an ISO date-time) is used as-is.
  - Unparseable values are **ignored**. No `from` means from the beginning. No `to` means now.
- **Response 200:**
```json
{
  "currency": "LKR", "from": null, "to": "2026-09-28T06:00:00.000Z",
  "opening_minor": "0", "closing_minor": "-165700", "in_flight_minor": "-704300", "in_flight_parcels": 9,
  "balance_minor": "-870000", "drift_minor": "0", "ties": true, "current": true,
  "seller_name": "Kandy Books",
  "totals": { "credits_minor": "1200000", "debits_minor": "1365700" },
  "lines": [
    { "at": "2026-09-27T10:00:00.000Z", "kind": "COD_COLLECTED", "label": "COD collected on your parcel",
      "ref": "AVC-2026-000458", "amount_minor": "250000", "running_minor": "84300", "source": "LEDGER" }
  ]
}
```
- **Sign convention:** positive means LEOEX owes the seller, negative means the seller owes LEOEX.
- **`kind` values:** `COD_COLLECTED`, `DELIVERY_CHARGE`, `PLATFORM_FEE`, `RETURN_FEE`, `RETURN_FEE_WAIVED`, `FREIGHT_UNDELIVERED`, `PAYOUT`, `CASH_HANDED_OVER`, `ADJUSTMENT_CREDIT`, `ADJUSTMENT_DEBIT`, `REVERSAL`, `OTHER`
- **`source` values:** `LEDGER | ADJUSTMENT`
- **`ref`:** a tracking number, `"Statement #<id>"` or `null`.
- **How the figures relate:**
  - `balance_minor = closing_minor + in_flight_minor` when `ties` is true.
  - `drift_minor` is shown, never hidden, when they don't tie.
  - `current` is true when `to` is now or later. Drift is only computed then.

### GET `/v1/seller/statement/print`
- Same permission and query as `/statement`.
- **Returns:** `text/html; charset=utf-8`, a self-contained printable page with no scripts.
- The official app fetches it with the bearer token and hands the HTML to the native print function. It **doesn't** open the URL in a browser, because the endpoint needs the Authorization header.

### GET `/v1/seller/earnings`
- **Permission:** `settlement.read`
- **Query:**

| param | type | rules |
|---|---|---|
| from | `YYYY-MM-DD` | optional. Defaults to the 1st of the month 5 months before `to`, so about 6 months. |
| to | `YYYY-MM-DD` | optional. Defaults to today in Colombo. |
| group | string | `day` or `month`, optional. Defaults to `day` when the range is 62 days or less, otherwise `month`. |

- **Range rules:** `from > to` returns `400 BAD_RANGE`. More than 400 days returns `400 RANGE_TOO_LONG`. A bad format returns `400 VALIDATION_FAILED` or `BAD_RANGE`.
- **Response 200:**
```json
{
  "from": "2026-04-01", "to": "2026-09-28", "group": "month", "currency": "LKR", "timezone": "Asia/Colombo",
  "totals": { "period": "", "delivered": 120, "returned": 6, "sales_minor": "…", "cod_collected_minor": "…",
              "commission_minor": "…", "cod_fees_minor": "…", "return_costs_minor": "…", "adjustments_minor": "…",
              "net_minor": "…", "paid_to_you_minor": "…", "cash_you_handed_minor": "…" },
  "series": [ { "period": "2026-09", "...": "same fields as totals" } ],
  "on_the_way": { "parcels": 9, "commission_minor": "…", "sales_minor": "…" },
  "per_parcel_minor": "…",
  "return_rate_pct": 4.8,
  "rows": [ { "tracking_number": "AVC-2026-000458", "date": "2026-09-27", "outcome": "DELIVERED", "status": "DELIVERED",
              "payer": "RECIPIENT", "sales_minor": "…", "delivery_charge_minor": "…", "commission_minor": "…",
              "costs_minor": "…", "net_minor": "…" } ],
  "seller_name": "Kandy Books",
  "position": { "balance_minor": "-870000", "to_pay_minor": "0", "to_collect_minor": "165700", "in_transit_minor": "704300" }
}
```
- **Notes:**
  - `net = commission − cod_fees − return_costs + adjustments`.
  - `rows[].outcome`: `DELIVERED | CAME_BACK`. `payer`: `SENDER | RECIPIENT`.
  - **Unsure** of the exact format of `period` (probably `YYYY-MM-DD` for day grouping and `YYYY-MM` for month grouping). Check a live response.

### GET `/v1/seller/earnings/print`
- Same permission and query as `/earnings`.
- **Returns:** `text/html`, a printable page.

### GET `/v1/seller/orders-statement`: one line per order
- **Permission:** `settlement.read`
- **Query:** same as `/earnings`. `from` and `to` are **booking** days. `group` is accepted but not used.
- **Response 200:**
```json
{
  "from": "2026-04-01", "to": "2026-09-28", "currency": "LKR", "timezone": "Asia/Colombo",
  "earned":   { "parcels": 0, "delivered": 0, "came_back": 0, "on_the_way": 0, "cancelled": 0,
                "goods_minor": "…", "cod_collected_minor": "…", "charge_minor": "…", "seller_share_minor": "…",
                "cod_fee_minor": "…", "return_fee_minor": "…", "seller_net_minor": "…", "unsettled_minor": "…" },
  "expected": { "...": "same shape — parcels still moving" },
  "rows": [ { "shipment_id": "991", "tracking_number": "AVC-2026-000458", "reference": "INV-22",
              "booked_on": "2026-09-20", "finished_on": "2026-09-22", "stage": "DELIVERED", "status": "DELIVERED",
              "recipient": "S. Silva", "city": "Kandy", "payer": "RECIPIENT",
              "goods_minor": "…", "cod_collected_minor": "…", "cod_status": "REMITTED", "charge_minor": "…",
              "seller_share_minor": "…", "cod_fee_minor": "…", "return_fee_minor": "…", "seller_net_minor": "…",
              "settlement": { "id": "40", "status": "PAID", "paid_on": "2026-09-25" } } ]
}
```
- **Notes:**
  - `stage`: `DELIVERED | CAME_BACK | ON_THE_WAY | CANCELLED`
  - `settlement` can be `null`.
  - Carrier cost and the platform's margin are deliberately removed from this view.
  - The server stops at 20,000 parcels and **gives no truncation flag** in this view. Use a shorter range for big shops.
  - **Unsure** which exact values `cod_status` can take (the COD transaction status).

### GET `/v1/seller/orders-statement/print`
- Same permission and query. Returns `text/html`, a printable page.

### GET `/v1/seller/orders-statement/csv`
- Same permission and query. Returns `text/csv; charset=utf-8`.
- **Columns:** `booked_on, finished_on, tracking_number, reference, recipient, city, stage, status, payer, cod_value, cod_collected, delivery_charge, cod_fee, return_fee, commission, net_to_you, settlement`
- **Amounts in the CSV are decimal rupees, not minor units.** For example, `2500.00`.

### GET `/v1/seller/payout`: which way the account runs
- **Permission:** `settlement.read`
- **Response 200:**
```json
{
  "currency": "LKR",
  "direction": "YOU_HOLD_OUR_CASH",
  "amount_minor": "165700",
  "in_your_till_minor": "165700",
  "charges_in_transit_minor": "704300",
  "credit_used_minor": "870000",
  "balance_minor": "-870000",
  "schedule": { "cycle": "WEEKLY", "label": "Every Monday", "next_payout_on": "2026-09-29",
                "covers_from": "2026-09-22", "covers_to": "2026-09-28", "hold_days": 2 },
  "counter_cash": { "collected_minor": "…", "yours_minor": "…", "owed_minor": "165700" },
  "breakdown": { "cod_collected_minor": "…", "seller_margin_minor": "…", "delivery_charges_minor": "…",
                 "service_fees_minor": "…", "adjustments_minor": "…", "carry_forward_minor": "…", "awaiting_payout_minor": "…" },
  "not_yet_payable": { "awaiting_carrier_minor": "…", "awaiting_carrier_count": 4, "undelivered_parcels": 9 },
  "in_progress": [ { "id": "41", "status": "PENDING_APPROVAL", "period_from": "…", "period_to": "…", "net_minor": "…" } ],
  "bank": { "name": "Commercial Bank", "last4": "4321", "verified": true },
  "last_paid": { "at": "…", "amount_minor": "…", "reference": "TRX123" },
  "last_collected": { "at": "…", "amount_minor": "…" }
}
```
- **`direction`, the headline of the screen:**
  - `WE_OWE_YOU`: `amount_minor` is the positive balance.
  - `YOU_HOLD_OUR_CASH`: `amount_minor` is the cash in the seller's till.
  - `CHARGES_RUNNING`: the seller owes, but only on parcels still in transit.
  - `SQUARE`: nothing owed either way.
- **Other notes:**
  - `schedule.next_payout_on`, `covers_from` and `covers_to` are `YYYY-MM-DD` Colombo days. They're `null` for `ON_DEMAND` and `THRESHOLD` cycles.
  - `bank`, `last_paid` and `last_collected` can be `null`.

### GET `/v1/seller/payout/detail`: itemised next (or last due) payout
- **Permission:** `settlement.read`
- **Response 200:**
```json
{
  "schedule": { "payout_on": "2026-09-29", "from": "2026-09-22", "to": "2026-09-28", "label": "Every Monday" },
  "hold_days": 2,
  "currency": "LKR", "period_from": "…", "period_to": "…",
  "totals": { "gross_minor": "…", "deductions_minor": "…", "adjustments_minor": "…", "carry_forward_in_minor": "…",
              "net_minor": "…", "carry_forward_out_minor": "…", "parcels": 14 },
  "parcels": [ { "tracking_number": "AVC-2026-000458", "delivered_at": "…", "goods_minor": "…",
                 "delivery_at_door_minor": "…", "cod_collected_minor": "…", "seller_margin_minor": "…",
                 "delivery_charge_minor": "…", "cod_fee_minor": "…", "return_fee_minor": "…", "net_minor": "…" } ],
  "adjustments": [ { "type": "…", "description": "…", "amount_minor": "…" } ],
  "held": [ { "tracking_number": "…", "reason": "…" } ],
  "held_summary": [ { "reason": "…", "count": 2 } ]
}
```
- **Notes:**
  - `schedule` can be `null`. The window is the last payout that fell due, or else the next one. An on-demand seller's window runs from the beginning of time up to now.
  - `parcels` is sorted with the largest `net_minor` first.

### GET `/v1/seller/settlements`
- **Permission:** `settlement.read`
- **Query:**
  - `page`: integer ≥ 1, default 1
  - `per_page`: integer 1–200, default 25. **More than 200 returns 400.**
  - `q`: accepted, max 120, but ignored
- **Returns:** statements newest first. Drafts are excluded.
- **Response 200 (paged envelope):**
```json
{
  "data": [ { "id": "40", "cycle": "WEEKLY", "period_from": "…", "period_to": "…",
              "gross_minor": "…", "deductions_minor": "…", "adjustments_minor": "…", "net_minor": "…",
              "carry_forward_minor": "…", "status": "PAID", "paid_at": "…", "payment_reference": "TRX123", "items": 14 } ],
  "meta": { "page": 1, "per_page": 25, "total": 31, "total_pages": 2 }
}
```
- `status`: `PENDING_APPROVAL | APPROVED | PROCESSING | PAID | FAILED | ADJUSTED`

### GET `/v1/seller/settlements/:id`
- **Permission:** `settlement.read`
- **Response 200:**
```json
{ "id": "40", "cycle": "WEEKLY", "period_from": "…", "period_to": "…", "status": "PAID",
  "gross_minor": "…", "deductions_minor": "…", "adjustments_minor": "…", "net_minor": "…", "carry_forward_minor": "…",
  "paid_at": "…", "payment_reference": "TRX123",
  "lines": [ { "tracking_number": "AVC-2026-000458", "type": "COD_COLLECTED", "amount_minor": "250000", "description": "…" } ] }
```
- `lines[].type` is a free string. Values seen in code: `COD_COLLECTED`, `SELLER_MARGIN`, `DELIVERY_CHARGE`, `COD_FEE`, `RETURN_FEE`, plus adjustment types. **Unsure** whether that list is complete.
- **Errors:** `404 NOT_FOUND` ("Statement not found"), `400 INVALID_ID`

### GET `/v1/seller/topups`: "Pay LEOEX" screen
- **Permission:** `settlement.read`. Allowed in every status except DISABLED, so a suspended shop can still pay.
- **Response 200:**
```json
{
  "currency": "LKR",
  "balance_minor": "-870000",
  "due_minor": "870000",
  "pending_minor": "100000",
  "left_to_pay_minor": "770000",
  "in_your_till_minor": "165700",
  "credit_limit_minor": "5000000",
  "available_minor": "4130000",
  "blocked": false,
  "pending_count": 1,
  "pay_to": "Commercial Bank, A/C 1234567890, LEOEX (Pvt) Ltd",
  "methods": ["BANK_TRANSFER", "BANK_DEPOSIT", "ONLINE", "CHEQUE"],
  "items": [ { "id": "12", "amount_minor": "100000", "currency": "LKR", "method": "BANK_TRANSFER", "reference": "FT123",
               "paid_on": "2026-09-27T00:00:00.000Z", "note": null, "status": "PENDING",
               "approved_minor": null, "reject_reason": null, "reviewed_at": null, "submitted_at": "…" } ]
}
```
- **Notes:**
  - `pay_to` is free text set by admins, or `null`. Show it with a copy button.
  - `available_minor` can be `null`.
  - `items` holds the 50 newest slips.
  - Item `status`: `PENDING | APPROVED | REJECTED | CANCELLED`
  - `approved_minor` is what the reviewer actually credited.

### POST `/v1/seller/topups`: submit a payment slip (multipart)
- **Permission:** `settlement.read`
- **Content-Type:** `multipart/form-data`. Don't set `application/json`.
- **Fields:**

| field | kind | rules |
|---|---|---|
| `file` | file part | **required**. One file named `file`. JPG, PNG, WEBP or PDF, 8 MB maximum. The magic bytes must match the declared type, same as documents. |
| `amountMinor` | text | **required**. Cents as a digit string, e.g. `"100000"` for Rs 1,000.00. Must be greater than 0 and at most `1000000000` (Rs 10 M). |
| `method` | text | **required**: `BANK_TRANSFER`, `BANK_DEPOSIT`, `ONLINE` or `CHEQUE` |
| `paidOn` | text | **required**, an ISO-8601 date such as `2026-09-27`. It can't be more than 1 day in the future or more than 120 days in the past. |
| `reference` | text | optional, max 80 (bank reference) |
| `note` | text | optional, max 300 |

- **Response 201:** a single top-up object with the same shape as `items[]` above.
- **Errors:**
  - `400 INVALID_AMOUNT`
  - `400 INVALID_DATE` ("The payment date is in the future" or "…more than 120 days old — contact LEOEX support instead")
  - `400 FILE_REQUIRED`, `UNSUPPORTED_FILE`, `FILE_TYPE_MISMATCH`, `FILE_TOO_LARGE`
  - `409 DUPLICATE_SLIP`: the same file bytes (SHA-256) are already PENDING or APPROVED for this seller
  - `403 SELLER_NOT_ACTIVE` (DISABLED)
  - `400 VALIDATION_FAILED` (bad `method`, missing `paidOn`, or an extra field)
- **Notes:**
  - The balance moves only when an admin approves the slip.
  - When staff approve or reject it, the seller owner gets an in-app notification and a push with event `seller_topup.approved` or `seller_topup.rejected`, and `data.link = "#/topup"`.
- **Example (the official app does exactly this):**
  ```js
  const fd = new FormData();
  fd.append('amountMinor', '100000'); fd.append('method', 'BANK_TRANSFER');
  fd.append('paidOn', '2026-09-27'); fd.append('reference', 'FT123'); fd.append('file', blob, 'slip.jpg');
  fetch('https://leoex.lk/v1/seller/topups', { method: 'POST', headers: { Authorization: 'Bearer …' }, body: fd });
  ```

### GET `/v1/seller/topups/:id/file`
- **Permission:** `settlement.read`
- **Returns:** the slip's bytes, with the same headers as the document file endpoint.
- **Errors:** `404 NOT_FOUND` ("Payment not found"), `404 FILE_MISSING`, `400 INVALID_ID`

### POST `/v1/seller/topups/:id/cancel`
- **Permission:** `settlement.read`
- **Body:** none
- **What it does:** withdraws a slip that is still `PENDING`.
- **Response 201:** `{ "id": "12", "status": "CANCELLED" }`
- **Errors:** `409 NOT_PENDING`, `400 INVALID_ID`
  - Note: an id that doesn't exist or belongs to another seller also returns `409 NOT_PENDING`, not 404.

---

## Support tickets & notifications

### GET `/v1/seller/tickets`
- **Permission:** `order.read`
- **Response 200:** an array of up to 100 tickets, newest first.
```json
[ { "id": "7", "reference": "TKT-2026-00007", "subject": "COD not received", "category": "COD_ISSUE",
    "priority": "NORMAL", "status": "OPEN", "created_at": "…", "resolved_at": null } ]
```
- `status`: `OPEN | IN_PROGRESS | WAITING_ON_USER | RESOLVED | CLOSED`
- `priority`: `LOW | NORMAL | HIGH | URGENT`

### GET `/v1/seller/tickets/:id`
- **Permission:** `order.read`
- **Response 200:**
```json
{ "id": "7", "reference": "TKT-2026-00007", "subject": "…", "body": "…", "category": "COD_ISSUE", "status": "OPEN",
  "created_at": "…",
  "messages": [ { "id": "30", "author": "LEOEX Support", "body": "…", "created_at": "…", "mine": false } ] }
```
- Internal staff notes are excluded. `mine` is true when the logged-in user wrote the message.
- **Errors:** `404 NOT_FOUND` ("Ticket not found"), `400 INVALID_ID`

### POST `/v1/seller/tickets`
- **Permission:** `order.read`
- **Body:**

| field | type | rules |
|---|---|---|
| category | string | required: `DELIVERY_ISSUE`, `COURIER_ISSUE`, `PAYMENT_ISSUE`, `COD_ISSUE`, `TECHNICAL_ISSUE` or `OTHER` |
| subject | string | required, 3–200 |
| body | string | required, 3–4000 |
| trackingNumber | string | optional, max 40. Linked only if it belongs to this seller. Otherwise it's ignored silently. |

- **Response 201:** `{ "id": "8", "reference": "TKT-2026-00008" }`
- **Error:** `400 VALIDATION_FAILED`

### POST `/v1/seller/tickets/:id/reply`
- **Permission:** `order.read`
- **Body:** `{ "body": "…" }`. Required, 1–4000 characters.
- **Response 201:** `{ "id": "31" }` (the message id)
- **Notes:**
  - If the ticket was `WAITING_ON_USER`, it moves to `IN_PROGRESS`.
  - Replying to a `RESOLVED` or `CLOSED` ticket is **not** blocked, and the status doesn't change.
- **Errors:** `404 NOT_FOUND`, `400 INVALID_ID`

### GET `/v1/seller/notifications`: in-app inbox
- **Permission:** `order.read`
- **What's returned:** the latest 50 `IN_APP` notifications for **this user**.
- **Response 200:**
```json
{
  "unread": 3,
  "data": [ { "id": "501", "event": "shipment.delivered", "subject": "Delivered — AVC-2026-000458",
              "body": "AVC-2026-000458 to S. Silva: Delivered · COD Rs. 2,500.00 collected",
              "read": false, "created_at": "…", "link": "/seller/shipments/AVC-2026-000458",
              "tracking_number": "AVC-2026-000458", "image": null } ]
}
```
- **How `link` is filled:**
  1. `payload.link` if present. This can be a web path such as `/seller/shipments/…` or `/seller/shipments`, or an app hash such as `#/topup`.
  2. Otherwise, if the notification has a tracking number, `/seller/shipments/<tn>`.
  3. Otherwise, for `seller.*` events, `/seller/onboarding`.
  4. Otherwise `null`.
- **How the official app maps links:**
  - `tracking_number` present → the shipment screen
  - a link containing `onboarding` → the account screen
  - a link matching `#/word` → that screen
  - anything else → no link
- `image` is an https URL, set on admin broadcasts.
- There's no pagination. The official app polls this endpoint to show the unread dot.

### POST `/v1/seller/notifications/read`
- **Permission:** `order.read`
- **Body:** `{}`
- **What it does:** marks **all** of this user's unread in-app notifications as read. There's no endpoint to mark a single notification.
- **Response 201:** `{ "marked": 3 }`

---

## Push notifications

### Provider
OneSignal. The **OneSignal App ID is `cd95a153-b771-43fe-9a14-e761a175b8bb`**. It's public: hard-coded in `MainActivity.kt` and also served by push-config. **Never** embed a OneSignal REST API key in the app. Only the server sends pushes.

### GET `/v1/public/push-config`
- No auth. Cached for 5 minutes. Limited to 60 requests per minute.
- **Response:**
  ```json
  { "provider": "onesignal", "app_id": "cd95a153-…" , "enabled": true }
  ```
  - `app_id` can be `null` if it isn't configured.
  - `enabled: false` means the server currently isn't sending pushes.

### How a device is linked (what the official Android app does)
1. **At app start (native):**
   - `OneSignal.initWithContext(context, ONESIGNAL_APP_ID)`
   - On Android 13 and later, request `POST_NOTIFICATIONS`.
2. **After sign-in, on every launch while signed in, and whenever the subscription id changes:**
   - **`OneSignal.login(String(userId))`**. The **OneSignal external id is the LEOEX user id** as a decimal string. That's `user_id` from the login response, and it equals `external_id` returned by `POST /devices`.
   - `POST /v1/seller/devices` with the following body. The subscription id is `OneSignal.User.pushSubscription.id`. It's empty until the SDK registers, so retry later.
     ```json
     { "token": "<OneSignal subscription id>", "platform": "android" | "ios", "app": "seller" }
     ```
3. **On sign-out:** `OneSignal.logout()`. Also `POST /v1/auth/logout` with the refresh token, which is covered in the auth part.

### How the server sends
- It targets `include_aliases: { external_id: [userId…] }` with `target_channel: "push"`.
- If OneSignal answers "not subscribed" or "no recipients", it falls back to the subscription ids registered through `/devices` for `app = "seller"`. That's why step 2 sends both the login and the device registration.
- **What arrives on the device:**
  - `headings.en` is the title and `contents.en` is the body.
  - `url` is an https link such as `https://leoex.lk/seller/shipments/<TN>`. It's present for shipment events, and `https://leoex.lk/seller/onboarding` for seller status events.
  - `big_picture` and `ios_attachments.picture` carry an image on broadcasts.
  - **`additionalData`** (OneSignal `data`), per event type:
    - Shipment status events: `{ "event": "shipment.delivered", "tracking_number": "AVC-…", "status": "DELIVERED", "link": "/seller/shipments/AVC-…" }`
    - `order.created`: `{ "event": "order.created", "tracking_number": "…", "link": "/seller/shipments/…" }`
    - Seller status events: `{ "event": "seller.approved", "status": "APPROVED" }`
    - Waybill ready and cancel-request decisions: `{ "event": "…", "tracking_number": "…", "link": "/seller/shipments/…", "awb"?: "…" }`
    - Top-up decisions: `{ "link": "#/topup" }`. There's **no** `event` key in `data` for these.
    - Admin broadcast: `{ "event": "admin.broadcast", "image"?: "https://…" }`
  - For deep links, read `data.tracking_number` first, then `data.link`.
  - The official Android shell registers **no** click handler, so a tap simply opens the app. **Unsure** whether OneSignal also opens `url` in a browser in that setup.

### Events that reach a seller
Delivery is controlled by database rules and templates. **A push is sent only if a PUSH rule is enabled and an active PUSH template exists for that event.** In-app rows (the inbox above) are written regardless of that.

| event | when | in-app | push (seeded rule and template) |
|---|---|---|---|
| `order.created` | a parcel is booked | yes | yes (seed-notifications) |
| `shipment.picked_up` | carrier collected it | yes | yes |
| `shipment.in_transit` | in transit | yes | rule exists for CUSTOMER only, so **no seller push** by default |
| `shipment.out_for_delivery` | out for delivery | yes | yes |
| `shipment.delivery_attempted` | failed attempt | yes | yes |
| `shipment.delivered` | delivered | yes | yes |
| `shipment.failed` | delivery failed | yes | yes (seed-notifications) |
| `return.initiated` | status RETURNING | yes | yes |
| `shipment.awb_recorded` | carrier waybill assigned, so the label can be printed | yes | only if an admin adds a template |
| `shipment.cancel_request_approved` / `shipment.cancel_request_rejected` | staff decided a cancel-request | yes | only if a template exists |
| `order.pending_review` | a booking couldn't be priced and is parked (`PND-<id>`) | yes (link `/seller/shipments`) | no |
| `seller.approved` / `seller.rejected` / `seller.suspended` / `seller.disabled` | account status change | yes | approved, rejected and suspended are seeded; disabled only with a template |
| `seller_topup.approved` / `seller_topup.rejected` | payment slip decision (owners only) | yes | **always attempted**: sent directly, no template needed |
| `admin.broadcast` | admin announcement, may carry an `image` | yes | **always attempted** |
| `cod.remitted` | rule seeded | **Unsure**: I found no code that sends this event | – |

- **Who receives them:** seller events go to every user with a SELLER-scoped role for that seller, plus every active branch staff member. Top-up decisions go only to SELLER-scoped users (owners).
- **Throttle:** seeded PUSH rules carry a 300 s throttle. **Unsure** whether that's enforced on the push path, since it's only visibly applied to SMS.
- Whether pushes are sent at all depends on the server's `push.enabled` setting. Check `GET /v1/public/push-config`.

---

## Rates & couriers

### GET `/v1/seller/rates`: the seller's effective rate card
- **Permission:** `order.read`
- **Response 200:**
```json
{
  "plan": { "name": "Standard", "description": "…" },
  "currency": "LKR",
  "zones": [ { "id": 1, "code": "Z1", "name": "Colombo", "cities": 52 } ],
  "slabs": [ { "id": 1, "label": "0–1 kg", "from_grams": 0, "to_grams": 1000 } ],
  "cards": [ { "courier_id": 2, "courier": "Daraz Express", "service": "Standard",
               "cells": [ { "zone_id": 1, "weight_slab_id": 1, "customer_charge_minor": "35000", "seller_profit_minor": "5000", "reason": null } ] } ],
  "international": [ { "courier_id": 5, "courier": "…", "service": "…",
                       "countries": [ { "id": 9, "iso2": "IN", "name": "India" } ],
                       "cells": [ { "country_id": 9, "weight_slab_id": 1, "customer_charge_minor": "…" } ] } ],
  "cod_fee":    { "mode": "PERCENT", "flat_minor": "0", "percent_bp": 100, "min_minor": null, "max_minor": null,
                  "example_on_minor": "500000", "example_fee_minor": "5000" },
  "return_fee": { "...": "same shape, or null" },
  "note": "Prices are what your customer pays for delivery, before any COD handling fee …"
}
```
- **Notes:**
  - Every cell is a real quote at the top of its slab, with no COD. When a cell can't be priced, `customer_charge_minor` and `seller_profit_minor` are `null` and `reason` holds a pricing error code, for example `NO_RATE`, or `UNAVAILABLE`.
  - `percent_bp` is in basis points: 100 = 1%.
  - Fee `mode`: `FLAT | PERCENT | HYBRID | SLAB`. The official app handles these four.
  - `cod_fee` and `return_fee` can be `null`.
- **Error:** `400 NO_PRICING_PLAN` ("No pricing plan has been assigned yet — rates appear once your account is approved"). Expect this for PENDING sellers.
- **Note:** this is slow to compute, because it runs one quote per courier × zone × slab. Cache it on the client.

### GET `/v1/seller/couriers`
- **Permission:** `order.read`
- **Returns:** active, non-archived carriers in priority order.
- **Response 200:** `[ { "id": 2, "name": "Daraz Express" } ]`. Only `id` and `name`.
- Use it for the courier picker, for example when creating a pickup (`courierId`).

---

## Appendix: endpoints the official app calls that are outside this part
`/v1/seller/shipments*` (list, detail, receipt, label and waybill print), `/v1/seller/orders`, `/v1/seller/quotes`, `/v1/seller/order-drafts`, `/v1/seller/dashboard`, `/v1/seller/account`, `/v1/seller/counter-cash`, `/v1/seller/cod`, `/v1/seller/customers`, `GET /v1/seller/branches`, and `/v1/auth/*`. These are documented in the other parts.

The app **doesn't** currently call:
- `onboarding`, `documents*`
- `couriers`
- `orders-statement*`
- `shipments/:tn/cancel` (it uses cancel-request)

All of them are still available to a new client. (It does call `POST /bank-accounts`, from the account screen.)
