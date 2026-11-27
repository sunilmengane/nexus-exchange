# 23 — UI Screen Inventory, Screen-to-Story Map and Design System Rules

> v2.0, 26 Nov 2026. **The finalized mockups are the visual and behavioural baseline** (answers OQ-31): `mockups/customer-app.html` (28 screens), `web-portal.html` (13), `tenant-console.html` (15 + T01b + T12b), `super-admin.html` (15), with PNGs in `mockups/screens/`. 71 screens in total. Each mockup screen carries a "note", "rules" and "refs"; the rules are folded into [06 §16](06-business-rules.md) and the settings into [25](25-platform-settings-catalogue.md).

**Screen codes vs story ids.** Screen codes have a letter and two digits (`M11`, `T11`, `S15`). Story ids have epic-dash-number (`C7-03`, `T11-01`). They are not the same: screen **T11 Businesses** belongs to stories T4-07/T4-08 (epic T11 is Team), screen **S15 Integrations** belongs to epic S16 (epic S15 is System health). **Mockup "refs" for the newest screens use old epic numbers** (they cite C13 for notifications and C14 for help/chat); the spec ids in the tables below are authoritative.

## 0. Screen-to-story map (all 71 screens)

### 0.1 Customer app (iOS/Android, Expo) — M01–M28
| Code | Screen | Route (app) | Stories | Key rules |
|---|---|---|---|---|
| M01 | Welcome (live indicative quote) | `/(public)/welcome` | C1-01, C2-01, C16-01 | BR-QT-01; quote refresh 30 s; tenant theme loads |
| M02 | Create account | `/(public)/signup` | C2-01, C2-02 | Password ≥ 12 + breached check; email unique per tenant |
| M03 | Code check (OTP) | `/(public)/verify` | C2-01 AC2, C2-07 | BR-SE-02 |
| M04 | Log in (returning, biometrics) | `/(public)/login` | C2-03, C2-04, C2-06 | BR-SE-02 |
| M05 | ID check: choose document | `/onboarding/kyc/document` | C3-01 | |
| M06 | ID check: camera | `/onboarding/kyc/capture` | C3-01, C16-04 | Sumsub SDK |
| M07 | Home while ID is checked | `/home` (state KYC_PENDING_REVIEW) | C5-01, C5-02, C3-01 | |
| M08 | Home | `/home` | C5-01, C9-01, C13-02, C7-10 | |
| M09 | Choose recipient | `/send/recipient` | C7-01, C6-01 | |
| M10 | New recipient and bank | `/recipients/new` | C6-02, C7-02, C7-04, C7-05 | BR-RC-01..04, BR-NG-03, BR-SE-03 |
| M11 | Amount | `/send/amount` | C7-03, C7-06, C14-05 | BR-FX-01..05, min £2 (fix copy "£10", CF-23) |
| M12 | Review and pay | `/send/review` | C7-07, C7-08 | BR-TX-01, BR-QT-02/06 |
| M13 | Pay by bank | `/send/pay/bank` | C8-01, C8-04 | |
| M14 | Confirm with Face ID | modal | C7-08, C16-02 | SCA (13 §3) |
| M15 | Track transfer | `/transfers/[id]` | C11-02, C14-01 | Realtime status |
| M16 | Delivered and receipt | `/transfers/[id]/receipt` | C11-03, C7-10 | BR-TX-02 |
| M17 | Activity | `/activity` | C11-01 | |
| M18 | Account name does not match | `/recipients/new?mismatch` | C6-02 AC2, C7-05 | BR-RC-03, BR-RC-09 |
| M19 | Rate lock ran out | `/send/expired` | C7-09, C11-04 | BR-QT-06, BR-TR-12 |
| M20 | Transfer failed at the bank | `/transfers/[id]?failed` | C11-04 | PAYOUT_FAILED, BR-RF-02 |
| M21 | Wallet | `/wallet` | C9-01, C9-05, C9-08 | BR-WL-10/11; flag `modules.wallet` |
| M22 | Add money | `/wallet/add` | C9-02, C9-08, C8-01, C8-02 | BR-PI-07, BR-WL-11, first-party |
| M23 | Pay from wallet | `/send/pay/wallet` | C9-07 | BR-WL-12 |
| M24 | Pay by debit card | `/send/pay/card` | C8-02, C8-06 | BR-PI-07/08/09 |
| M25 | Card declined | `/send/pay/card?declined` | C8-05 | BR-PI-10 |
| M26 | Notifications | `/notifications` | C14-03, C14-06 | BR-NT-01..03 |
| M27 | Help centre | `/help` | C15-01 | BR-HC-01/02 |
| M28 | Support chat | `/chat` | C15-04..07 | BR-CH-01..04, [26](26-ai-support-assistant.md) |

### 0.2 Customer web portal — W01–W08 (personal) and B01–B05 (business)
| Code | Screen | Route (`customer-web`) | Stories | Key rules |
|---|---|---|---|---|
| W01 | Home | `/home` | C5-01, C9-01, C11-01, C2-08 | 15-min idle sign-out (BR-SE-01) |
| W02 | Send money (one page) | `/send` | C7-01..C7-08 | Lock 15 min; no card surcharge |
| W03 | Recipients | `/recipients` | C6-01..C6-03 | BR-RC-09, BR-SE-03 |
| W04 | Activity | `/transfers` | C11-01, C11-02, C11-06 | CSV up to 12 months |
| W05 | Wallet | `/wallet` | C9-01..C9-08 | BR-WL-10/11 |
| W06 | Pay by card | `/send/pay/card` | C8-02, C8-06 | SAQ A hosted fields |
| W07 | Notifications | `/notifications` | C14-03, C14-06, C13-05 | BR-NT-01 |
| W08 | Help and chat | `/help`, chat dock on every page | C15-01, C15-04..07 | BR-CH-01/03 |
| B01 | Business sign-up | `/business/apply/company` | C4-01, C4-02, C4-10 | BR-KYB-06/07/08 |
| B02 | Directors and owners | `/business/apply/people` | C4-03, C4-11 | BR-KYB-09 |
| B03 | Business documents | `/business/apply/documents` | C4-04, C4-12 | BR-KYB-10 |
| B04 | Application status | `/business/status` | C4-05, C4-13 | BR-KYB-11 |
| B05 | Document library | `/business/documents` | C4-14 | BR-DOC-01..06 |

### 0.3 Tenant console — T01–T15 (+ T01b, T12b)
| Code | Screen | Route (`/t/{slug}`) | Stories | Key rules |
|---|---|---|---|---|
| T01 | Overview | `/overview` | T1-01..T1-04 | Tenant share only; KYC tile only if first-line on |
| T01b | Overview with finance | `/overview/finance` | T1-05 | **CF-18**: remove card-surcharge line; commercial model OQ-43 |
| T02 | Transactions | `/transactions` | T3-01..T3-05 | |
| T03 | Customers | `/customers` | T2-01 | |
| T04 | Customer 360 | `/customers/{id}` | T2-02..T2-07 | |
| T05 | Compliance | `/compliance/*` | T4-01..T4-06 | CF-08 first-line |
| T06 | Pricing | `/pricing` | T5-01..T5-06 | BR-FX-01, BR-QT-04 |
| T07 | Support | `/support/*` | T10-01, T10-02 | BR-CP-01..03 |
| T08 | Team and roles | `/team` | T11-01..T11-03 | |
| T09 | Branding | `/settings/branding` | T13-01, T13-03 | |
| T10 | Audit log | `/audit` | T12-01, T12-02 | |
| T11 | Businesses (KYB) | `/businesses` | T4-02, T4-07, T4-08 | BR-KYB-12 two-person |
| T12 | Documents (+ T12b detail) | `/documents`, `/documents/{id}` | T16-01..T16-04 | BR-DOC-01..05 |
| T13 | Notifications | `/notifications` | T17-01..T17-03 | BR-NT-04 |
| T14 | Help centre | `/help-centre` | T18-01..T18-03 | BR-HC-01..03 |
| T15 | Live chat | `/chat` | T15-01..T15-03 | BR-CH-01..04 |

### 0.4 Super admin — S01–S15
| Code | Screen | Route (`/admin`) | Stories | Key rules |
|---|---|---|---|---|
| S01 | Overview | `/dashboard` | S1-01..S1-05, S2-01 | |
| S02 | Tenants | `/tenants` | S3-01, S3-03 | |
| S03 | Tenant 360 | `/tenants/{id}` | S3-02..S3-05, S3-07 | |
| S04 | Create tenant | `/tenants/new` | S4-01..S4-05 | |
| S05 | Revenue and commission | `/revenue` | S2-01..S2-03 | |
| S06 | Plans and billing | `/plans` | S5-01..S5-05 | |
| S07 | Pricing and live rates | `/pricing` | S6-01..S6-06 | **CF-20**: fix formula help text; breaker 200 bps |
| S08 | Corridors and providers | `/corridors` | S7-01..S7-05 | |
| S09 | Features and white-label | `/tenants/{id}/features` | S3-04, S14-03 | BR-ST-01 |
| S10 | Compliance oversight | `/compliance/*` | S9-01..S9-07 | |
| S11 | Treasury and safeguarding | `/treasury/*` | S10-01..S10-05 | CF-21 bank |
| S12 | System health | `/system-health` | S15-01, S15-02, S12-03 | |
| S13 | Staff and audit | `/staff`, `/audit` | S13-01..S13-03 | |
| S14 | Platform settings | `/settings/platform` | S14-08, S14-09 | [25](25-platform-settings-catalogue.md) |
| S15 | Integrations | `/integrations` | S16-01..S16-07 | [12 §9](12-integrations.md) |

### 0.5 Copy fixes required in the mockups before they are used as UI reference
1. T01b: remove "Card surcharge" income (BR-PI-07) and "wallet and conversion fees on top-ups"; settlement cadence per OQ-15.
2. S07: replace the customer-rate formula text with BR-FX-01; breaker "2%" → setting value.
3. M11: minimum "£10" → setting `limits.min` (default £2).
4. B05, T12, M28, T15: "kept 5 years" → render `comp.retain` (default 6 years).
5. S15: Stripe, Barclays, AWS S3, Grafana/CloudWatch entries → see [12 §9](12-integrations.md) notes.
6. S14: `payout.mwallet` default Off (CF-22).

## 1. Design system rules
- Tokens only (colour, spacing 4-pt scale, radius, typography, elevation); tenant theme overrides colour/typography tokens at runtime.
- Components: shadcn/ui primitives (web) wrapped in `packages/ui`; mirrored in `packages/ui-native`.
- Required shared components: `MoneyInput` (with currency, minor units, locale), `RateDisplay`, `QuoteBreakdown`, `CountdownTimer`, `StatusChip` (uses customer labels), `Timeline`, `MaskedValue` (reveal with audit), `DataTable` (cursor pagination, filters, export), `ApprovalBar` (maker-checker), `DocumentViewer` (watermark), `EmptyState`, `ErrorState`, `KPI tile`, `Chart` wrappers, `StepWizard`, `OtpInput`, `BankPicker`, `CountryPicker`, `PhoneInput`, `AddressLookup`, `FileUpload`, `ConfirmDialog` (with reason).
- States for every data view: loading (skeleton), empty, error (retry), partial (stale data banner), permission-denied.
- Light & dark modes; AA contrast; focus rings; reduced motion.

## 2. Customer web / mobile routes
```
/                         landing + calculator (public)
/legal/{type}             legal docs
/help, /help/{slug}       help centre
/signup, /login, /forgot-password, /verify
/onboarding/kyc/{step}    personal | address | purpose | identity | selfie | review
/onboarding/business/{step} company | details | parties | documents | review
/home                     dashboard
/send                     wizard: recipient → country → amount → bank/account → purpose → review → pay → done
/transfers, /transfers/{id}
/recipients, /recipients/new, /recipients/{id}
/wallet, /wallet/{ccy}, /wallet/add, /wallet/convert, /wallet/withdraw
/approvals                (business approvers)
/requests                 (Post)
/statements
/notifications
/profile, /profile/security, /profile/limits, /profile/documents, /profile/preferences
/business/users, /business/policy
/support, /support/{ticketId}, /complaints/new
/help, /help/{slug}, /chat          (v2.0: help + chat docked, W08)
/rate-alerts                         (v2.0, C14-05)
/business/apply/{company|people|documents}, /business/status, /business/documents   (v2.0: B01–B05)
```

## 3. Tenant console routes (`/t/{tenantSlug}`)
```
/overview
/customers, /customers/{id} (tabs: profile, kyc, transfers, wallets, recipients, documents, devices, notes, timeline, tickets)
/transactions, /transactions/{id}
/compliance/kyc, /compliance/kyb, /compliance/holds, /compliance/screening, /compliance/rules, /compliance/cases/{id}
/pricing, /pricing/simulator, /pricing/history
/corridors
/marketing/promos
/ledger, /ledger/entries, /ledger/statements
/reports
/support/tickets, /support/complaints
/team, /team/roles
/audit
/settings/branding, /settings/domain, /settings/legal, /settings/templates, /settings/features
/billing, /billing/invoices, /billing/statements
/overview/finance                    (v2.0: T01b)
/businesses, /businesses/{id}         (v2.0: T11 screen, KYB)
/documents, /documents/{id}           (v2.0: T12/T12b)
/notifications                       (v2.0: T13)
/help-centre, /help-centre/{id}       (v2.0: T14)
/chat, /chat/{conversationId}         (v2.0: T15)
```

## 4. Super admin routes (`/admin`)
```
/dashboard
/revenue, /revenue/statements, /revenue/transfers/{id}
/tenants, /tenants/new (wizard), /tenants/{id} (tabs: overview, compliance, plan & billing, pricing, corridors, features, branding, staff, audit, documents, checklist)
/plans, /invoices, /usage
/pricing, /pricing/requests, /pricing/live-rates, /pricing/rate-sources
/corridors, /countries, /currencies, /banks, /calendars
/providers, /providers/{id}
/analytics/engagement, /analytics/funnel, /analytics/league
/compliance/queues, /compliance/cases/{id}, /compliance/sars (MLRO), /compliance/rules, /compliance/screening, /compliance/risk
/treasury/trial-balance, /treasury/accounts, /treasury/journals, /treasury/positions, /treasury/safeguarding, /treasury/reconciliation, /treasury/adjustments
/transfers (ops), /transfers/{id}
/regulatory
/support/escalations, /announcements, /status
/staff, /audit, /break-glass
/settings (general, legal templates, notification templates, feature flags, principal entities, help content, retention)
/system-health
/settings/platform                   (v2.0: S14 screen, 25)
/integrations, /integrations/{id}     (v2.0: S15 screen; tabs overview|keys|webhooks|routing|activity)
```

## 5. Screen-to-story trace
Every route maps to stories in 04a–04c by epic code (e.g. `/admin/tenants` → S3-01). Claude Code must add a `// story: S3-01 · screen: S02` comment at the top of each page component to keep traceability.
