# 25 — Platform Settings Catalogue (S14)

> New in v2.0. Generated from the finalized super admin mockup (screen **S14 Platform settings**, 55 settings in 10 categories) and reconciled with the specs. This is the **seed for `platform.setting`** and the single place for default values. Claude Code must read values from settings, never hard-code them (G-CC-07).

## 1. How settings work (rules)
- **BR-ST-01** A platform switch that is **Off overrides** any tenant switch that is On (tenant Features, S09/T09). Effective value = `platform AND plan entitlement AND tenant`.
- **BR-ST-02** Risk levels: **Instant** applies at once and is audit-logged; **Confirm** shows a confirmation with scope and before/after; **Reason + 2nd approver** creates a `setting_change` in `PENDING_APPROVAL` that a *different* platform staff member with `platform.settings.approve` approves (optional scheduled time); **Locked** cannot be changed in the UI or API (changing it needs a code change + compliance sign-off); **Planned** is shown but disabled.
- **BR-ST-03** Every change writes `audit.event` (who, before, after, reason, approver) and an outbox event `setting.changed`; caches refresh within 30 s.
- **BR-ST-04** Number settings have min/max guard rails stored with the setting (e.g. quote lock 5–30 min; tenant cap 0–300 bps) and validation errors are shown inline.
- **BR-ST-05** Turning off a money module (send, a pay-in method, a payout method) affects **new** quotes/transfers only; transfers already in flight continue.
- **BR-ST-06** Maintenance mode shows the maintenance message on every customer app and site; consoles stay open; webhooks and jobs keep running.
- **BR-ST-07** Values marked **Placeholder** need MLRO/Client confirmation before go-live (OQ-27, OQ-45).
- **BR-ST-08** The **Default** column is the value in the finalized mockup and the staging seed. Where Spec notes say "Default OFF in prod" (money requests, mobile-wallet payouts, tenant webhooks, assistant), the production seed uses Off until the linked OQ is answered (D-23).

## 1a. Data model
`platform.setting(key pk, category, label, description, type, value jsonb, default jsonb, risk, scope_text, min, max, options jsonb, locked_reason, overrides_tenant bool, placeholder bool, owner, updated_at, updated_by)` and `platform.setting_change(id, key, from jsonb, to jsonb, reason, proposed_by, proposed_at, scheduled_for, status PENDING_APPROVAL|APPROVED|REJECTED|WITHDRAWN|APPLIED, approved_by, approved_at)`. Constraint: `approved_by <> proposed_by`.

**Decided 30 Nov 2026 (P21-03, D-21):** two-person setting changes are `platform.approval_request` rows of kind `SETTING_CHANGE` (target = the setting key; payload = from/to; `scheduled_for`), decided through the one approval service (BR-AP-01/02). `platform.setting_change` is not used and is dropped by a later contract migration. Pending requests expire after `platform.approval_ttl_hours` (72).

**Owner** (CLAUDE.md rule 10, decided 30 Nov 2026), by category: `comp`, `kyc` → **MLRO**; `security` → **Tech lead**; `limits`, `payin`, `payout` → **Client (Product/Finance)**; `platform`, `modules`, `notify`, `integ`, `transfer`, `payments` → **Client (Product/Ops)**. The owner decides a setting's value and confirms Placeholder values (BR-ST-07); stored as `MLRO`, `TECH_LEAD`, `CLIENT_PRODUCT_FINANCE`, `CLIENT_PRODUCT_OPS`. API in [11 §3.6](11-api-spec.md).

## 2. Catalogue

### 2.1 Platform and maintenance (`platform`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `platform.maint` | Maintenance mode | bool | Off | Reason + 2nd approver | All tenants and customers | Shows maintenance page; in-flight transfers continue; consoles open. RB-07 |
| `platform.maintmsg` | Maintenance message | text | We're making improvements. Sending will be back by 06:00 UK time. | Instant | All customers |  |
| `platform.signup` | New tenant sign-ups | bool | On | Confirm | Platform |  |
| `platform.demo` | Demo tenant | bool | On | Instant | Platform | SUP-01; `is_demo` tenant excluded from revenue |
| `platform.tro` | Tenant consoles read-only | bool | Off | Reason + 2nd approver | All tenants | Console write endpoints return 423 `TENANT_READ_ONLY`; RB-10 |
| `platform.status` | Public status page | bool | On | Instant | All tenants | Hosted status page per platform domain |
| `platform.approval_ttl_hours` | Pending approvals expire after (hours) | int | 72 | Reason + 2nd approver | All two-person approvals | **Added** with P21-03: BR-AP-02 "72 h [CONFIG]"; min 1, max 720 |

### 2.2 Customer app modules (`modules`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `modules.send` | Sending money | bool | On | Reason + 2nd approver | Overrides tenant switches | Kill switch: blocks POST /quotes and /transfers on every tenant (G-OPS-08) |
| `modules.wallet` | Multi-currency wallets | bool | On | Confirm | Overrides tenant switches | Also gated by OQ-03 (principal must allow e-money). Currencies GBP, EUR (OQ-49) |
| `modules.req` | Money requests | bool | On | Confirm | Overrides tenant switches | **New scope**: money requests were `Post` (C10-02); mockup shows ON. Default OFF in prod until OQ-37 answered |
| `modules.biz` | Business accounts | bool | On | Confirm | Overrides tenant switches | Ltd + LLP at launch, sole traders later (BR-KYB-06) |
| `modules.alerts` | Rate alerts | bool | On | Instant | Overrides tenant switches | **New scope** C14-05 rate alerts |
| `modules.refer` | Refer a friend | bool | Off | Instant | Overrides tenant switches | Not in scope; setting kept, feature `Post` |
| `modules.chat` | In-app chat with support | bool | On | Instant | Overrides tenant switches | Support chat + assistant ([26](26-ai-support-assistant.md)); assistant has its own switch `modules.assistant` (added) |
| `modules.assistant` | AI assistant answers first in chat | bool | Off (prod) / On (staging) | Reason + 2nd approver | Overrides tenant switches | **Added**: lets the Client run human-only chat if the assistant is not approved (OQ-37) |

### 2.3 Payment methods (`payin`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `payin.ob` | Pay by bank (Open Banking) | bool | On | Reason + 2nd approver | All tenants | C8-01 |
| `payin.card` | Debit cards (3-D Secure) | bool | On | Reason + 2nd approver | All tenants with card funding | Debit only; consumer surcharge hard-off (CF-12). Card acquirer TBC (OQ-39) |
| `payin.walletpay` | Pay from wallet balance | bool | On | Confirm | All tenants with wallets | C9-07 |
| `payin.apple` | Apple Pay and Google Pay | bool | Off | Planned (not built) | All tenants | Planned |
| `payin.credit` | Credit cards | bool — Policy: not allowed | Off | Locked | All tenants | Hard rule BR-PI-03 |

### 2.4 Payout methods (`payout`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `payout.bank` | Bank account payouts | bool | On | Reason + 2nd approver | All corridors | Bank payouts via Paystack (1) / Flutterwave (2) |
| `payout.mwallet` | Mobile wallet payouts | bool | On | Confirm | GBP to NGN | **Conflict CF-22**: launch rule is bank-only and CBN requires bank account above $200. Default **OFF** in prod until Client/principal confirm (OQ-40) |
| `payout.cash` | Cash pickup | bool | Off | Planned (not built) | All corridors | Planned |
| `payout.call_timeout_seconds` | Longest wait for the payout partner before the answer counts as unknown | int (seconds, 5 to 120) | 30 **Placeholder** | Confirm | All tenants | **Added** (P4-04): BR-TR-24, rule 7; invented value (OQ-88). A timeout is never a reason to send again |
| `payout.late_watch_hours` | How long a payout reference replaced after "not found" is still watched for a late payment | int (hours, 1 to 720) | 72 **Placeholder** | Confirm | All tenants | **Added** (P4-04 review): BR-TR-24, rule 7; invented value (OQ-88 g). A late SUCCEEDED or PENDING answer alerts Ops; nothing is posted or sent |

### 2.5 Onboarding and ID checks (`kyc`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `kyc.idfirst` | ID check before the first transfer | bool — Required by the Money Laundering Regulations | On | Locked | All customers | BR-KYC-01 |
| `kyc.live` | Liveness (selfie video) check | bool | On | Reason + 2nd approver | All customers | BR-KYC-03 |
| `kyc.poa` | Proof of address from tier 2 | bool | On | Confirm | All customers | BR-KYC tier 2 |
| `kyc.auto` | Auto-approve low-risk ID checks | bool | On | Reason + 2nd approver | All tenants | Auto-approve when every automatic check is green and risk = LOW |
| `kyc.tier1` | Tier 1 monthly limit | int | £1,000 | Reason + 2nd approver | All customers | **Placeholder** for MLRO (OQ-27). Replaces 06 §6.1 Tier 1 value |
| `kyc.tier2` | Tier 2 monthly limit | int | £15,000 | Reason + 2nd approver | All customers | **Placeholder** for MLRO (OQ-27) |
| `kyc.tier1_per_transfer` | Tier 1 limit per transfer | int | £1,000 | Reason + 2nd approver | All customers | **Added** (P9-04): 06 §6.1. **Placeholder** for MLRO (OQ-27, OQ-180) |
| `kyc.tier1_yearly` | Tier 1 rolling 365-day limit | int | £12,000 | Reason + 2nd approver | All customers | **Added** (P9-04): 06 §6.1. **Placeholder** for MLRO (OQ-27, OQ-180) |
| `kyc.tier2_per_transfer` | Tier 2 limit per transfer | int | £15,000 | Reason + 2nd approver | All customers | **Added** (P9-04): 06 §6.1. **Placeholder** for MLRO (OQ-27, OQ-180) |
| `kyc.tier2_yearly` | Tier 2 rolling 365-day limit | int | £100,000 | Reason + 2nd approver | All customers | **Added** (P9-04): 06 §6.1. **Placeholder** for MLRO (OQ-27, OQ-180) |
| `kyc.tier3_per_transfer` | Tier 3 limit per transfer | int | £25,000 | Reason + 2nd approver | All customers | **Added** (P9-04): 06 §6.1; `limits.max` still applies. **Placeholder** for MLRO (OQ-27, OQ-180) |
| `kyc.tier3_monthly` | Tier 3 monthly limit | int | £60,000 | Reason + 2nd approver | All customers | **Added** (P9-04): 06 §6.1 rolling 30 days. **Placeholder** for MLRO (OQ-27, OQ-180) |
| `kyc.tier3_yearly` | Tier 3 rolling 365-day limit | int | £500,000 | Reason + 2nd approver | All customers | **Added** (P9-04): 06 §6.1. **Placeholder** for MLRO (OQ-27, OQ-180) |
| `kyc.kyb_decision_days` | Business account decision target (business days) | int | 2 | Confirm | All tenants | **Added** with C4-13: BR-KYB-11 [CONFIG]; SLA timer on T11, date on B04 |
| `kyc.max_attempts` | ID check attempts before onboarding is rejected | int (1–10) | 3 | Reason + 2nd approver | All customers | **Placeholder** for MLRO. **Added** with C3-01: BR-KYC-07 "3 [CONFIG]" |
| `kyc.address_history_years` | Years of address history | years (0–10) | 3 | Confirm | All customers | **Placeholder** for MLRO. **Added** with C3-01: previous address if < 3 years [CONFIG] |

### 2.6 Limits and defaults (`limits`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `limits.min` | Smallest transfer | int | £2 | Confirm | All tenants | **Conflict CF-23**: M11 copy says £10; spec default now £2 from S14 |
| `limits.max` | Largest transfer | int | £25,000 | Reason + 2nd approver | All tenants | **Conflict CF-23**: v1 spec said £50,000; now £25,000 "before extra checks" (EDD above) |
| `limits.lock` | Quote lock | enum (10 minutes / 15 minutes / 30 minutes) | 15 minutes | Confirm | All tenants | D-09; per-corridor override allowed, max 30 |
| `limits.cap` | Tenant margin cap | int | 100 bps | Reason + 2nd approver | All tenants | BR-FX-03 tenant margin cap; per-corridor override in S07 |
| `limits.cur` | Default customer currency | enum (GBP / EUR) | GBP | Instant | New customers |  |
| `limits.wallet_max_t1` | Max wallet balance, Tier 1 | int | £10,000 **Placeholder** | Reason + 2nd approver | All customers | **Added** from M21/W05. **CF-23**: above the Tier 1 monthly send limit; MLRO to confirm |
| `limits.wallet_max_t2` | Max wallet balance, Tier 2 | money | £10,000 **Placeholder** | Reason + 2nd approver | All customers | **Added** (C9-02): BR-WL-11 caps the balance per tier and only Tier 1 was listed. Placeholder at the Tier 1 value until MLRO/Finance set it (OQ-280) |
| `limits.wallet_max_t3` | Max wallet balance, Tier 3 | money | £10,000 **Placeholder** | Reason + 2nd approver | All customers | **Added** (C9-02): as Tier 2 (OQ-280) |
| `limits.biz_monthly` | Business tier monthly limit | int | £60,000 **Placeholder** | Reason + 2nd approver | Business customers | **Added** from change log (OQ-47) |
| `limits.circuit_breaker_bps` | Corridor circuit breaker (rate move in 5 min) | int | 200 bps | Reason + 2nd approver | All corridors | **Added**: S07 shows 2%; v1 spec said 150 bps. Config, default 200 (CF-20) |
| `limits.card_declines_block` | Card declines before 24 h block | int | 3 | Confirm | All customers | **Added** from M25 (BR-PI-10) |
| `limits.requote_tolerance_bps` | Late-funds tolerance: honour the quoted rate if the current rate is worse by no more than this | int (bps, 0 to 500) | 25 bps **Placeholder** | Reason + 2nd approver | All tenants | **Added** (C7-09): BR-TR-12, OQ-16. The default is the spec's 25 bps, still to be confirmed by Finance |

### 2.7 Security (`security`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `security.staff2fa` | Two-step login for staff | bool — Required by our security policy | On | Locked | All staff | AAL2 required for all console APIs |
| `security.cust2fa` | Two-step login for customers | enum (Required / Optional) | Required | Reason + 2nd approver | All customers | Required: new-device sign-in + every transfer (SCA) |
| `security.ipallow` | IP allow-list for platform staff | bool | On | Reason + 2nd approver | Platform staff | Vercel Firewall rule on `admin.` host; list in `platform.ip_allowlist` |
| `security.sessstaff` | Staff session timeout | enum (5 minutes / 15 minutes / 30 minutes / 60 minutes) | 15 minutes | Confirm | All staff | Idle timeout; JWT 15 min + refresh |
| `security.sesscust` | Customer app session timeout | enum (2 minutes / 5 minutes / 10 minutes) | 5 minutes | Confirm | All customers | **CF-25**: app 5 min (this), web 15 min (W01). v1 spec said 10 min; superseded. Web has its own key `security.sesscust_web` (added, default 15) |
| `security.newdev` | Approve new devices | bool | On | Reason + 2nd approver | All customers | C2-07 |
| `security.pwd` | Minimum password length | int | 12 characters | Confirm | Everyone | Plus breached-password check |
| `security.sesscust_web` | Customer web session timeout | enum (5/15/30 minutes) | 15 minutes | Confirm | All customers | **Added** from W01 rule |
| `security.stepup_ttl_seconds` | Step-up code and token life | int (seconds, 60 to 900) | 300 | Confirm | Everyone | **Added** (P1-03): 11 §3, 13 §2; the code and the token it yields each live this long |
| `security.stepup_max_attempts` | Wrong step-up codes before the challenge ends | int (3 to 10) | 5 | Confirm | Everyone | **Added** (P1-03): after this many wrong codes a new challenge is needed |
| `security.stepup_max_challenges_per_hour` | New step-up challenges per person per hour | int (3 to 30) | 10 | Confirm | Everyone | **Added** (P1-03 review): guessing across challenges; dead ones count; over the cap the answer is 429 and an alert is logged |
| `security.stepup_reuse_window_seconds` | Asking for a step-up code again reuses the open one for (seconds) | int (10 to 300) | 60 | Confirm | Everyone | **Added** (P1-03 review): no second email inside this window |
| `security.otp_ttl_seconds` | One-time code life | int (seconds, 120 to 1800) | 600 | Confirm | All customers | **Added** (C2-01): BR-SE-02 "valid 10 minutes"; sign-up and password-reset codes by email and SMS |
| `security.otp_max_attempts` | Wrong one-time codes before the code is locked | int (3 to 10) | 5 | Confirm | All customers | **Added** (C2-01): BR-SE-02 "5 tries"; a locked code no longer works, even the right one |
| `security.otp_resend_seconds` | Wait before a new one-time code can be sent | int (seconds, 30 to 300) | 60 | Confirm | All customers | **Added** (C2-01): BR-SE-02 "resend after 60 s"; per person and channel; earlier is 429 |
| `security.otp_max_per_hour` | One-time codes per person and channel per hour | int (3 to 20) | 5 | Confirm | All customers | **Added** (C2-01): at most 5 an hour (plan, Review Focus 2); locked, used and replaced codes count, so guessing across resends gains nothing; over the cap 429 and an alert. Guard rails: OQ-110 |
| `security.ato_hours` | Anti-ATO window after a security change | int (hours, 1 to 168) | 24 | Reason + 2nd approver | All customers | **Added** (C2-05): BR-AML-16 [CONFIG]. **Placeholder** until the MLRO confirms. Opened by a password, email, phone, two-step or device change |
| `security.ato_limit` | Anti-ATO transfer cap | money (GBP) | £500.00 | Reason + 2nd approver | All customers | **Added** (C2-05): BR-AML-16 [CONFIG]. **Placeholder** until the MLRO confirms |
| `security.signup_per_ip_hour` | Sign-up attempts per IP address per hour | int (3 to 100) | 10 **Placeholder** | Confirm | All customers | **Added** (C2-01): more attempts from one address in an hour get 429; no spec value (OQ-140) |
| `security.signup_per_email_hour` | Sign-up attempts per email per hour | int (2 to 20) | 5 **Placeholder** | Confirm | All customers | **Added** (C2-01): per tenant and email; more get 429; no spec value (OQ-140) |
| `security.signup_pending_hours` | Hours an unfinished sign-up stays open | int (1 to 168) | 24 **Placeholder** | Confirm | All customers | **Added** (C2-01 review): after this a sign-up whose codes are not both verified expires and its login is removed (OQ-145) |

### 2.8 Notifications (`notify`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `notify.email` | Email | bool | On | Confirm | All tenants | Postmark |
| `notify.sms` | SMS | bool | On | Confirm | All tenants | Twilio (UK) / Termii (NG) |
| `notify.push` | Push notifications | bool | On | Instant | All tenants | Expo/FCM/APNs |
| `notify.wa` | WhatsApp updates | bool | Off | Planned (not built) | All tenants | Planned |
| `notify.mkt` | Marketing messages on by default | bool | Off | Confirm | New customers | PECR/UK GDPR: off = opt-in |
| `notify.quiet` | Quiet hours | bool | On | Instant | All customers | Applies to marketing + rate alerts only, never to security or transfer messages |
| `notify.inbox_retention_months` | In-app notifications kept | int | 12 | Confirm | All customers | **Added** from M26 |
| `notify.chat_hours` | Live chat staffed hours | text | 08:00–22:00 UK **Placeholder** | Confirm | Per tenant override | **Added** from change log (OQ-48) |

### 2.9 Compliance and data (`comp`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `comp.screen` | Sanctions and PEP screening | bool — Required by law | On | Locked | Everyone | BR-AML-01 |
| `comp.fuzzy` | Name match threshold | enum (80% / 85% / 90%) | 85% | Reason + 2nd approver | All tenants | BR-AML-03 |
| `comp.monitor` | Ongoing screening | enum (Daily / Weekly) | Daily | Reason + 2nd approver | All customers | Ongoing screening frequency |
| `comp.retain` | Keep records for | enum — Required: at least 5 years (MLR 2017) | 6 years | Locked | Everyone | **CF-24**: unify all "5 years" copy (docs, chat) to this value; minimum 5 (MLR 2017 reg. 40) |
| `comp.export` | Customers can download their data | bool | On | Instant | All customers | DSAR self-serve (C13-08) |
| `comp.cookie` | Cookie consent banner | bool — Required by PECR | On | Locked | All tenants | PECR |

### 2.10 Integrations (`integ`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `integ.api` | Public API for tenants | bool | Off | Confirm | All tenants | P20 public API remains `Post` |
| `integ.hooks` | Webhooks to tenants | bool | On | Confirm | All tenants | **New scope** (P20 webhooks moved to M3). Default OFF in prod until built |
| `integ.sandbox` | Sandbox environment | bool | On | Instant | All tenants | **New scope**: tenant sandbox = staging tenant with mock providers (OQ-37) |
| `integ.oncall_alerts` | Send alerts to on-call | bool | On | Confirm | Platform | Key renamed `integ.oncall_alerts` (no Grafana in v2 stack) |

### 2.11 Transfer timers (`transfer`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `transfer.payment_timeout_hours` | Payment timeout | int (hours, 1 to 72) | 24 | Confirm | All tenants | **Added** (P4-03): BR-TR-10, 07 §1.3 |
| `transfer.decision_timeout_hours` | Top-up or new-rate decision timeout | int (hours, 1 to 168) | 48 | Confirm | All tenants | **Added** (P4-03): BR-TR-13, 07 §1.3 |
| `transfer.taking_longer_hours` | "Taking longer" notice after funds received | int (hours, 1 to 168) | 24 | Instant | All customers | **Added** (P4-03): 07 §1.3 |

### 2.12 Card payments (`payments`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `payments.card_unconfirmed_minutes` | Minutes before an unconfirmed card payment is checked with the acquirer | int (minutes, 5 to 120) | 15 **Placeholder** | Confirm | All tenants | **Added** (C7-09): EC-PI-08, rule 6; invented value (OQ-84). Owner by category: Client (Product/Ops) |
| `payments.card_unconfirmed_max_hours` | Longest wait at 3-D Secure when the transfer's lock end cannot be found; then the intent expires | int (hours, 1 to 72) | 24 **Placeholder** | Confirm | All tenants | **Added** (C7-09 review): EC-PI-08; invented value (OQ-84) |
| `payments.unmatched_refund_days` | Business days card money that funds no transfer is held in suspense before it is refunded to the payer | int (business days, 1 to 30) | 5 | Confirm | All tenants | **Added** (P6-02): 10 §3 P-12, OQ-70. A capture by another customer is never refunded automatically |

### 2.13 Refunds (`refund`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `refund.maker_checker_threshold_gbp` | A refund above this needs a second approver | money (GBP) | £1,000.00 | Reason + 2nd approver | All tenants | **Added** (P6-04): BR-RF-08. Any other currency is always treated as above it (no rate source in the refund path) |
| `refund.fee_refund_after_fx` | A customer-side refund after the currency was bought also refunds the fee | bool | On **Placeholder** | Reason + 2nd approver | All tenants | **Added** (P6-04): BR-RF-02, BR-RF-05, OQ-17 (stated default: fee refunded); Finance to confirm (OQ-86) |

### 2.14 Reconciliation (`recon`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `recon.match_window_business_days` | How many business days apart a statement line and a ledger journal may be for a fuzzy match | int (0 to 5) | 1 **Placeholder** | Confirm | Platform | **Added** (P13-02): 10 §7 "amount + date ± 1 business day + counterparty". Weekends and configured bank holidays do not count. Owner by category: Client (Product/Finance). Finance to confirm (OQ-96 a) |

### 2.15 Compliance cases (`comp`)

| Key | Setting | Type | Default | Change control | Scope | Spec notes |
|-----|---------|------|---------|----------------|-------|-----------|
| `comp.sla_first_line_hours` | Hours a first-line reviewer has to decide a held transfer before an alert | int (hours, 1 to 168) | 24 **Placeholder** | Confirm | All tenants | **Added** (P8-03): 04b T4-03 names an SLA timer but no value; OQ-90 |
| `comp.sla_mlro_hours` | Hours the MLRO has to decide a case before an alert | int (hours, 1 to 336) | 72 **Placeholder** | Confirm | All tenants | **Added** (P8-03): OQ-90 |
| `comp.screening_replay_minutes` | Minutes after a screening was dead-lettered before the system replays it, once | int (minutes, 5 to 1440) | 30 **Placeholder** | Confirm | All tenants | **Added** (P8-03): OQ-75, OQ-90 |

### 2.16 Wallet (C9-02)
| Key | Label | Type | Default | Risk | Scope | Notes |
|---|---|---|---|---|---|---|
| `wallet.card_topup_hold_hours` | Card top-up hold before withdrawal (hours) | int (0 to 168) | 72 **Placeholder** | Reason + 2nd approver | All customers | **Added** (C9-02): BR-WL-06 [CONFIG] "e.g. 0–72 h", anti-chargeback. Card money can be spent at once but not withdrawn until this long after it settled. Owner by category: Client (Product/Ops) |

## 3. Settings that live elsewhere
- Provider keys, webhooks, sandbox/live, failover order: **S15 Integrations** ([12 §9](12-integrations.md)).
- Corridor-level overrides (quote lock, margin floor/cap, limits, delivery times): **S07/S08**.
- Per-tenant feature switches and plan entitlements: **S09 Features** and **S06 Plans**.
- Tenant-level preferences (branding, help articles, notification copy overrides, chat hours): tenant console T09, T13, T14.
