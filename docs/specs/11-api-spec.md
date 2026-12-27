# 11 — API Specification (contract guide)

The OpenAPI 3.1 document `packages/api-contract/openapi.json` is **generated** from the zod-openapi route definitions in `apps/api` (`pnpm api:generate`; CI job `api-contract` fails on drift, P19-02). The zod schemas on the routes are the single definition of request and response types; the typed client is generated from the document. This file defines the conventions and the endpoint catalogue the routes must implement; never hand-write request types twice.

## 1. Conventions
- Base paths: `/v1/public/*` (no auth, tenant from Host), `/v1/me/*` and `/v1/customer/*` (customer token), `/v1/tenant/*` (tenant staff; tenant from token), `/v1/platform/*` (platform staff), `/v1/webhooks/{provider}` (provider signatures), `/v1/internal/*` (cluster-internal only, health/metrics).
- JSON, `camelCase`. Money as `{ "amountMinor": "50300", "currency": "GBP" }` — **amountMinor is a string** (bigint safe). Rates as decimal strings.
- Timestamps ISO-8601 UTC (`2026-11-25T14:48:17Z`).
- IDs: UUID strings; human refs (`NX-261125-7KQ2MZ`) accepted where noted.
- Pagination: cursor-based `?limit=50&cursor=…` → `{ data: [], nextCursor }`. Max limit 200.
- Filtering: `?status=ON_HOLD&createdFrom=…&createdTo=…&q=…`. Sorting `?sort=-createdAt`.
- Idempotency: `Idempotency-Key` header **required** on every POST that creates or moves money (transfers, payments, refunds, wallet ops, recipients, approvals, adjustments); optional elsewhere.
- Concurrency: mutable resources return `ETag` (version); updates require `If-Match` → 412 on mismatch.
- Step-up: endpoints marked 🔐 return `403 { code: "STEP_UP_REQUIRED", challengeId, methods[] }`; client completes `POST /v1/me/step-up/{challengeId}/verify` and retries with header `X-Step-Up-Token`.
- Versioning: URL major version; additive changes only within v1.
- Rate limits: `429` with `Retry-After`.
- Correlation: `X-Request-Id` echoed; trace id in logs.

## 2. Auth
- Customer & staff obtain tokens from **Supabase Auth**. Customer sign-up/login go through `/v1/me/signup` and `/v1/me/login` (BFF maps tenant + email to the tenant-scoped auth identity, 08 §9); staff sign in with Supabase Auth directly (PKCE) then MFA to AAL2. The API accepts `Authorization: Bearer <Supabase JWT>`, verifies it and loads permissions from DB. Access token TTL ≤ 15 min, refresh rotation.
- Tenant context: customers → `tenant_id` claim must equal Host-resolved tenant (mismatch → 401). Staff → `tenant_id` claim (tenant staff) or none (platform staff).
- Webhooks: provider-specific signature verification (HMAC/JWS), plus IP allow-list where providers publish ranges.

## 3. Endpoint catalogue

### 3.1 Public (`/v1/public`)
| Method | Path | Purpose |
|--------|------|---------|
| GET | `/tenant-config` | Branding, features, legal links, support contacts, principal disclosure (by Host) |
| GET | `/corridors` | Enabled corridors for tenant |
| POST | `/quotes/indicative` | Calculator quote (rate-limited by IP) |
| GET | `/content/articles`, `/content/articles/{slug}` | Help centre |
| GET | `/legal/{type}` | Current legal doc |
| GET | `/signup-options` | Sign-up page: the countries a customer may live in (enabled sending countries), the Terms and Privacy notice in force, `passwordMinLength` and `resendSeconds` (C2-01, OQ-151, OQ-155) |
| GET | `/app-config` | Mobile min version, feature flags (mobile) |
| POST | `/tenant-lookup` | Mobile: resolve tenant by code/email domain/invite token |

### 3.2 Customer (`/v1/me`, `/v1/customer`)
| Method | Path | Notes |
|--------|------|-------|
| POST | `/me/signup` | Creates tenant-scoped auth user + customer (type) → OTPs |
| POST | `/me/verify-otp` | email/phone |
| POST | `/me/otp/resend` | New sign-up code (BR-SE-02: after 60 s, 5 an hour); 202 also for an unknown sign-up (C2-01) |
| GET/PATCH | `/me/profile` | PATCH sensitive fields 🔐 |
| GET | `/me/limits` | Tier, used, remaining |
| POST | `/me/step-up/{id}/verify` | |
| GET/DELETE | `/me/devices`, `/me/sessions` | |
| POST | `/me/push-token` | Mobile |
| GET/PATCH | `/me/notification-preferences` | |
| POST | `/me/consents` | Marketing, legal acceptance |
| POST | `/me/close` | 🔐 |
| POST | `/me/data-requests` | DSAR |
| **KYC** | | |
| GET | `/customer/kyc` | Status, steps, tasks |
| PUT | `/customer/kyc/steps/{step}` | personal/address/purpose |
| POST | `/customer/kyc/sdk-token` | Provider SDK token |
| POST | `/customer/kyc/submit` | |
| POST | `/customer/kyc/upgrade-requests` | Tier upgrade |
| **KYB** | | |
| POST | `/customer/business/registry-search` | |
| PUT | `/customer/business` | Details |
| GET/POST/PATCH/DELETE | `/customer/business/parties[/{id}]` | Directors/UBOs; `POST …/{id}/invite` |
| POST | `/customer/business/submit` | |
| GET/POST/PATCH/DELETE | `/customer/business/users[/{id}]` | Invite/role |
| PUT | `/customer/business/approval-policy` | 🔐 owner |
| **Documents** | | |
| POST | `/customer/documents/upload-url` | Presigned PUT (docType, ownerType, ownerId) |
| POST | `/customer/documents/{id}/complete` | Triggers scan |
| GET | `/customer/documents` | |
| **Recipients** | | |
| GET | `/customer/recipients` | |
| POST | `/customer/recipients` 🔐 | Creates + name enquiry (sync up to 8 s, else async status) |
| GET/PATCH/DELETE | `/customer/recipients/{id}` | PATCH creates new version 🔐 |
| POST | `/customer/recipients/name-enquiry` | Pre-check (bank, account) → name |
| GET | `/customer/banks?country=NG&q=` | Directory |
| **Quotes & transfers** | | |
| POST | `/customer/quotes/indicative` | |
| POST | `/customer/transfers` | Body: `{ indicativeQuoteId or pricingInput, recipientId, purpose, purposeDetail, reference, payInMethod, sourceOfFunds?, documentIds? }` → locks quote; returns transfer with `lockExpiresAt` |
| GET | `/customer/transfers`, `/customer/transfers/{id}` | timeline included |
| POST | `/customer/transfers/{id}/payment` 🔐 | Starts pay-in: OB (bankId) → `redirectUrl`; card (token or hosted session) → `clientSecret`/3DS; wallet → executes |
| POST | `/customer/transfers/{id}/cancel` | |
| POST | `/customer/transfers/{id}/requote` / `/requote/accept` | REQUOTE_REQUIRED |
| POST | `/customer/transfers/{id}/refund-choice` | `{ choice: REFUND|TOP_UP|CORRECT_RECIPIENT, recipientId? }` |
| GET | `/customer/transfers/{id}/receipt` | **Added** (C11-03, M16): the receipt data of a delivered transfer (quote snapshot amounts, fee, rate, reference; paid from the ledger); 404 for any other transfer (rule 12) |
| GET | `/customer/transfers/{id}/receipt.pdf` | Not built yet (OQ-100) |
| POST | `/customer/transfers/{id}/approve` / `/reject` | Business approver 🔐 |
| GET | `/customer/approvals` | Pending items for approver |
| **Payments** | | |
| GET/DELETE | `/customer/cards[/{id}]` | |
| GET | `/customer/ob-banks?country=GB` | Provider bank list |
| **Wallet** | | |
| GET | `/customer/wallets` | |
| POST | `/customer/wallets/{ccy}/top-ups` 🔐 | Idempotency-Key. `{amount, method: CARD, card, returnUrl}` → `{walletTxId, status, redirectUrl?}`. Cap checked before any payment: 422 `WALLET_CAP_EXCEEDED {allowedMax, currency}`; 503 `MODULE_DISABLED` while wallets are off (EC-WL-07); `OPEN_BANKING` answers `PAYMENT_METHOD_UNAVAILABLE` until the OB pay-in (OQ-283). Free (C9-08). The wallet is credited when the payment settles (P-11) | C9-02 |
| POST | `/customer/wallets/convert` 🔐 | quote + execute |
| POST | `/customer/wallets/{ccy}/withdrawals` 🔐 | |
| GET | `/customer/wallets/{ccy}/transactions?cursor&limit` | C9-05: ledger movements, newest first |
| **Statements/notifications/support** | | |
| GET | `/customer/statements?month=2026-11&format=json\|csv` | C9-05, C12-01: from the ledger, London month; PDF not built (OQ-270) |
| GET/POST | `/customer/notifications`, `/customer/notifications/{id}/read` | |
| GET/POST | `/customer/tickets`, `/customer/tickets/{id}/messages` | |
| POST | `/customer/complaints` | |
| POST | `/customer/analytics/events` | batched |

### 3.3 Tenant console (`/v1/tenant`)
`GET /dashboard` · `GET /attention` · customers: `GET /customers`, `GET /customers/{id}` (360), `POST /customers/{id}/freeze|unfreeze|reset-mfa`, `PUT /customers/{id}/limits`, `GET|POST /customers/{id}/notes`, `POST /customers/{id}/messages` · transfers: `GET /transfers`, `GET /transfers/{id}`, `POST /transfers/{id}/actions/{action}` (cancel, retry-payout, request-refund, resend-receipt, escalate, approve-manual), `GET|POST /transfers/{id}/notes` · compliance: `GET /compliance/cases`, `GET /compliance/cases/{id}`, `POST /compliance/cases/{id}/decision`, `POST /compliance/cases/{id}/info-request`, `POST /compliance/cases/{id}/escalate`, `GET /compliance/screening-matches`, `POST /compliance/screening-matches/{id}/decision` · documents: `GET /documents/{id}/view-url` (logs access) · pricing: `GET /pricing`, `PUT /pricing/corridors/{corridorId}`, `POST /pricing/simulate`, `GET /pricing/history` · corridors: `GET /corridors`, `PUT /corridors/{id}` · promos: CRUD `/promos` · ledger: `GET /ledger/summary`, `GET /ledger/entries` · reports: `POST /reports/{type}/runs`, `GET /reports/runs/{id}` · support: `/tickets…`, `/complaints…` · team: `/staff…`, `/roles…` · audit: `GET /audit-events` · settings: `GET|PUT /branding` (draft), `POST /branding/publish`, `GET|POST /domains`, `GET|PUT /legal`, `GET|PUT /templates`, `GET|PUT /features` · billing: `GET /billing/plan`, `GET /billing/usage`, `GET /billing/invoices`, `GET /billing/statements`.

### 3.4 Platform (`/v1/platform`)
Dashboard: `GET /dashboard`, `GET /revenue?groupBy=tenant|corridor|stream&from&to`, `GET /revenue/transfers/{id}/split` · tenants: CRUD `/tenants`, `POST /tenants/{id}/submit-go-live`, `POST /tenants/{id}/approve-go-live`, `POST /tenants/{id}/suspend|reactivate|offboard`, `GET /tenants/{id}/checklist`, `PUT /tenants/{id}/features`, `POST /tenants/{id}/impersonation-sessions` · plans/billing: CRUD `/plans`, `PUT /tenants/{id}/subscription`, `GET /usage`, `/invoices` (generate, issue, payments, credit-notes), `/commission-statements` (generate, approve, mark-paid) · pricing: `GET /pricing`, `POST /pricing/change-requests`, `POST /pricing/change-requests/{id}/approve|reject`, `GET /rates/live`, `POST /corridors/{id}/pause|resume`, `PUT /rate-sources/{pair}` · corridors & providers: CRUD `/countries`, `/currencies`, `/corridors`, `/banks`, `/holidays`, `/connectors` (config, mode, credentials write-only, health) · compliance: `/cases` (all tenants), `/cases/{id}/decision` (MLRO), `/sars` (MLRO only), `/rules` (versions, activate), `/screening-config`, `/risk-model`, `/tenants/{id}/compliance-mode` · treasury: `GET /ledger/trial-balance`, `GET /ledger/accounts`, `GET /ledger/journals`, `POST /ledger/adjustments` + approve, `GET /treasury/positions`, `GET /safeguarding/recon`, `POST /safeguarding/recon/{id}/resolve`, `/recon/sources`, `/recon/breaks` (assign, resolve), `POST /recon/imports` · transfers ops: `GET /transfers`, `POST /transfers/{id}/actions/{action}` (incl. confirm-payout-not-found, force-status with maker-checker) · reports: `/regulatory/{type}/exports` · support: `/escalations`, `/announcements` · staff: `/staff`, `/audit-events`, `/break-glass` · settings: `/settings`, `/legal-templates`, `/notification-templates`, `/feature-flags`, `/principal-entities`, `/help-articles` · health: `GET /system-health`.

### 3.5 Webhooks in (`/v1/webhooks/{provider}`)
`truelayer`, `yapily`, `card-acquirer`, `airwallex`, `paystack`, `flutterwave`, `aza`, `modulr`, `sumsub`, `dojah`, `complyadvantage`, `twilio` (delivery), `postmark` (v2: replaces `ses`), `ses` (SNS bounces), `documenso`. All: verify → persist `provider_event` → 200 within 2 s.

### 3.6 Endpoints added from the finalized mockups (v2.0)
**Customer (`/v1/me`)**
| Method | Path | Notes | Story |
|---|---|---|---|
| GET/PUT | `/me/notification-preferences` | Always-on categories returned with `locked: true` | C14-06 |
| GET | `/me/inbox?cursor` · POST `/me/inbox/{id}/read` · POST `/me/inbox/read-all` | 12-month window | C14-03/06 |
| GET/POST/DELETE | `/me/rate-alerts`, `/me/rate-alerts/{id}` | Max 5 active | C14-05 |
| GET | `/public/help/articles?q&category` · GET `/public/help/articles/{slug}` | No auth (pre-login help); logs search | C15-01 |
| POST | `/me/chat/conversations` · GET `/me/chat/conversations/{id}` · POST `/me/chat/conversations/{id}/messages` · POST `/…/handover` · POST `/…/messages/{mid}/feedback` | Realtime channel returned in create response | C15-04..07 |
| GET | `/me/wallet/limits?currency=GBP` | `{cap, balance, pending, headroom, canTopUp}`: the tier cap, the ledger balance, top-ups still being paid, what can still be added, and whether top-ups are open (EC-WL-07) | C9-08 |
| POST | `/me/wallet/pay` (🔐, Idempotency-Key) | `{transferId}` → `{status: PAID, walletTxId, balanceBefore, balanceAfter}` or `{status: SHORTFALL, balanceBefore, shortfall}` (nothing held or moved). One transaction: P-02 hold (`WALLET_HOLD:{transferId}`), `walletDebited` → FUNDS_RECEIVED, capture (`WALLET_SPEND:{transferId}`), wallet_tx SPEND. 422 `INSUFFICIENT_FUNDS` when another payment took the money first (EC-WL-01); 409 for a transfer not waiting for payment or a wallet not ACTIVE; 410 `QUOTE_EXPIRED`. Allowed while top-ups are off (EC-WL-07) | C9-07 |
| GET | `/me/business/{id}/application` · POST `/…/people/{pid}/invite` · POST `/…/documents` (signed upload) · GET `/…/todos` | B01–B04 | C4-10..13 |
| GET | `/me/business/{id}/documents?folder` · GET `/…/documents/{docId}/versions` · POST `/…/documents/{docId}/download` (logged) · PUT `/…/document-access/{memberId}` | B05 | C4-14 |
Card declines return `CARD_DECLINED` (generic) and, when blocked, `CARD_TEMPORARILY_BLOCKED` with `retryAfter`.

**Tenant (`/v1/tenant`)**
| Method | Path | Notes | Story |
|---|---|---|---|
| GET | `/finance/summary?period` | Admin/Finance only; tenant share only | T1-05 |
| GET | `/businesses?status` · GET `/businesses/{id}` · POST `/businesses/{id}/request-info` · POST `/businesses/{id}/propose-approval` · POST `/approvals/{id}/approve|reject` · POST `/businesses/{id}/decline` | Two-person | T4-07/08 |
| GET | `/documents?type&expiringBefore&q` · GET `/documents/{id}` · POST `/documents/{id}/view-url` · POST `/documents/{id}/download` (reason required, watermark) · GET `/documents/{id}/access-log` | Finance blocked from ID types | T16 |
| GET | `/notifications` · GET/PUT `/notification-settings` | Locked alerts | T17 |
| GET/POST/PUT | `/help/articles`, `/help/articles/{id}/versions`, POST `/help/articles/{id}/publish` · GET `/help/insights` | Nexus articles read-only | T18 |
| GET | `/chats?status` · POST `/chats/{id}/claim` · POST `/chats/{id}/messages` · POST `/chats/{id}/close` · POST `/chats/{id}/convert-to-ticket` | | T15 |

**Platform (`/v1/platform`)**
| Method | Path | Notes | Story |
|---|---|---|---|
| GET | `/settings?category&q` · PUT `/settings/{key}` (INSTANT/CONFIRM) · POST `/settings/{key}/changes` (TWO_PERSON: reason, scheduledFor) · POST `/setting-changes/{id}/approve|reject|withdraw` | LOCKED → 409 `SETTING_LOCKED`; PLANNED → 409 `SETTING_PLANNED` | S14-08/09 |
| GET | `/integrations?category` · GET `/integrations/{id}` · PUT `/integrations/{id}/credentials/{name}` (write-only) · POST `/integrations/{id}/credentials/{name}/rotate` · POST `/integrations/{id}/webhooks/test` · PUT `/routing/{category}` (two-person) · GET `/integrations/{id}/activity` · POST `/provider-events/{id}/replay` · POST `/integrations/{id}/go-live|switch-off` (two-person) | Responses never include secret values | S16 |
| GET/PUT | `/assistant/config` · GET `/assistant/metrics` | Model, prompt version, spend cap | S16-07 |
| POST | `/internal/jobs/drain` · POST `/internal/jobs/{name}` | Job token only, not in public OpenAPI | P22-03 |
New error codes: `MODULE_DISABLED`, `SETTING_LOCKED`, `SETTING_PLANNED`, `APPROVAL_REQUIRED`, `SELF_APPROVAL_FORBIDDEN`, `TENANT_READ_ONLY`, `MAINTENANCE_MODE`, `CARD_DECLINED`, `CARD_TEMPORARILY_BLOCKED`, `WALLET_CAP_EXCEEDED`, `DOCUMENT_ACCESS_DENIED`, `REASON_REQUIRED`.

## 4. Error model (RFC 7807)
```json
{ "type": "https://errors.nexus/STEP_UP_REQUIRED", "title": "Additional verification required",
  "status": 403, "code": "STEP_UP_REQUIRED", "detail": "…", "requestId": "…", "fields": [{"path":"amount","code":"BELOW_MIN"}] }
```
Stable codes (non-exhaustive; extend in `packages/core/src/errors.ts`):
`VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT_VERSION`, `IDEMPOTENCY_KEY_REUSED`, `RATE_LIMITED`, `STEP_UP_REQUIRED`, `TENANT_NOT_LIVE`, `CUSTOMER_NOT_ACTIVE`, `CUSTOMER_FROZEN`, `KYC_TIER_INSUFFICIENT`, `LIMIT_EXCEEDED` (with `limitWindow`, `remainingMinor`), `LIMIT_NOT_CONFIGURED` (no tier cap in the transfer's currency, OQ-182), `AMOUNT_BELOW_MIN`, `AMOUNT_ABOVE_MAX`, `CORRIDOR_DISABLED`, `CORRIDOR_PAUSED`, `RATES_UNAVAILABLE`, `QUOTE_EXPIRED`, `REQUOTE_CHANGED` (with `newReceiveMinor`, `newReceiveCurrency`, `newRate`), `QUOTE_ALREADY_USED`, `EXPOSURE_CAP_REACHED`, `PROMO_INVALID`, `PROMO_EXHAUSTED`, `RECIPIENT_NOT_VERIFIED`, `RECIPIENT_BLOCKED`, `NAME_MISMATCH`, `INVALID_ACCOUNT_NUMBER`, `BANK_DISABLED`, `INSUFFICIENT_FUNDS`, `PAYMENT_METHOD_UNAVAILABLE`, `INVALID_STATE_TRANSITION`, `SELF_APPROVAL_FORBIDDEN`, `MAKER_CHECKER_REQUIRED`, `PRICING_OUT_OF_BOUNDS`, `FEATURE_NOT_ENABLED`, `IMPERSONATION_READ_ONLY`, `PLAN_LIMIT_REACHED`, `DOCUMENT_REJECTED`, `PROVIDER_UNAVAILABLE`.
Customer-facing messages never reveal compliance reasons (`CUSTOMER_FROZEN` → "Your account needs attention — contact support").

## 5. Key payload shapes (abbreviated)
```ts
Quote { id, type, corridorCode, send: Money, receive: Money, fee: Money, total: Money,
        customerRate: string, rateDisplay: string, deliveryEstimate: { text, latestAt },
        lockedAt?, expiresAt?, promo?: { code, discount: Money } }
Transfer { id, ref, status, customerStatus, statusLabel, quote: Quote, recipient: RecipientSnapshot,
        purpose, payInMethod, timeline: TimelineItem[], actions: ('CANCEL'|'PAY'|'ACCEPT_REQUOTE'|'TOP_UP'|'CORRECT_RECIPIENT'|'REFUND'|'APPROVE'|'REJECT')[],
        lockExpiresAt?, createdAt, completedAt? }
TimelineItem { key: 'CREATED'|'PAID'|'CHECKS'|'CONVERTED'|'SENT'|'DELIVERED'|..., state: 'DONE'|'CURRENT'|'PENDING'|'FAILED', at? }
TenantTransferView extends Transfer { customer: {id, name}, tenantRevenue: Money, clientRevenue?: Money, payoutAttempts[], compliance: { status, caseId? } }
```
The `actions` array is computed server-side from state + permissions; clients render buttons from it (never re-implement state logic in UI).

## 6. Outbound events (internal now, partner webhooks later P20)
`transfer.created|funds_received|on_hold|released|fx_booked|payout_submitted|completed|failed|returned|refunded|expired|cancelled`, `customer.kyc_approved|kyc_rejected|frozen`, `recipient.verified`, `wallet.credited|debited`, `tenant.live|suspended`, `invoice.issued`, `statement.approved`.
Envelope: `{ id, type, occurredAt, tenantId, data, version: 1 }`.
