# 12 — Integrations and Connectors

## 1. Principles
1. Domain code depends on **ports** (TypeScript interfaces in `apps/api/src/modules/integrations/ports`), never on a provider SDK.
2. Each provider = an **adapter** implementing one or more ports. Each port also has a **mock adapter** (default in Dev, CI, demo tenant).
3. Adapter selection: `connector_config(category, provider, environment, mode MOCK|SANDBOX|LIVE, priority, corridor/tenant routing)` — editable in super admin S7-03.
4. Credentials in **Supabase Vault** (`integration.credential` stores only the Vault secret id), written from S15 (write-only), read by the API at call time with a 60 s cache, refreshed on `integration.credential_rotated`; never in logs; per environment (staging Vault holds sandbox keys only).
5. All outbound calls: timeout, circuit breaker, structured log with redaction, request/response archive (redacted, 90 days), metrics (latency, errors by code).
6. All inbound webhooks: signature verification, raw persistence (`provider_event`), async processing, dedupe, ordering by state rank.
7. Outbound from fixed NAT Elastic IPs — give these IPs to providers for allow-listing.
8. Provider contracts are signed by the Client; until then build against mock + public sandbox.

## 2. Ports (interfaces)

```ts
// FX
interface FxRatePort { getRate(pair): Promise<{ rate: Decimal; bid?; ask?; mid?; at: Date }>; streamRates?(pairs, cb) }
interface FxTradePort { book(req: { clientRef; sell: Money; buyCurrency; }): Promise<FxTradeResult>; get(clientRef); balances(): Promise<Money[]> }
interface DisplayRatePort { latest(base, symbols[]): Promise<Record<string, Decimal>> }

// Pay-in
interface OpenBankingPort { listBanks(country); createPayment(req: { ref; amount; payerHints; returnUrl; beneficiaryAccount }): Promise<{ providerPaymentId; authUrl }>;
  getPayment(id); parseWebhook(headers, body): ProviderEvent[] ; refundToPayer?(req) }
interface CardPort { createSession(req): Promise<{ sessionId; clientConfig }>; capture?(id); refund(req); getPayment(id); parseWebhook(...) ; listChargebacks?() }
interface AccountsPort /* Modulr/ClearBank */ { getBalance(accountId); listTransactions(accountId, from, to); createPayment(req /* FPS/SEPA out: refunds, withdrawals, treasury */);
  confirmationOfPayee?(req); createVirtualAccount?(customerRef); parseWebhook(...) }

// Payout
interface PayoutPort { listBanks(country); nameEnquiry(req: { country; bankCode; accountNumber }): Promise<{ accountName; ref }>;
  submit(req: { payoutRef; amount; recipient; narration; sender }): Promise<{ status: 'ACCEPTED'|'REJECTED'|'UNKNOWN'; partnerRef? }>;
  getStatus(payoutRef): Promise<PayoutStatus>; getBalance(currency); parseWebhook(...) }

// Identity & compliance
interface KycPort { createApplicant(req); sdkToken(applicantId, level); getResult(applicantId); getDocuments(applicantId); parseWebhook(...) }
interface NationalIdPort /* Dojah */ { bvn(n); nin(n); cac(rc) }
interface RegistryPort { search(country, query); getCompany(country, number) /* officers, PSCs */ }
interface ScreeningPort { screenPerson(req); screenEntity(req); screenTransfer?(req); monitor(subjectRef, on: boolean); parseWebhook(...) }

// Messaging & other
interface SmsPort { send(to, body, senderId) } ; interface EmailPort { send(msg) } ; interface PushPort { send(tokens, payload) }
interface ESignPort { createEnvelope(templateId, signers, fields); getStatus(id); download(id) }
interface HelpdeskPort { upsertTicket(..); addMessage(..) }   // optional Freshdesk sync
```

## 3. Provider mapping (launch recommendation from research; Client confirms — OQ-20)

| Category | Primary (adapter to build, M2) | Secondary / later | Notes |
|----------|------------------------------|------------------|-------|
| Accounts & safeguarding, FPS out, CoP, virtual accounts | **Modulr** | ClearBank / Banking Circle | Agent route before own licence; sandbox self-serve; go-live 6–10 wks |
| Open Banking UK | **TrueLayer** | Plaid (prototype only) | Single immediate payments to Modulr account; payouts on same API possible |
| Open Banking EU | **Yapily** | — | Behind `region.EU` flag |
| Card acquiring | **Trust Payments** or **Checkout.com** (one adapter, whichever signs first) | — | Hosted fields + 3DS2; Stripe/Adyen restrict remittance |
| FX | **Airwallex** | **Currencycloud** (backup at M2 per S15: used when Airwallex rate is stale > 60 s) | NGN rate must track NFEM via IMTO partner |
| Display rates | **Open Exchange Rates** | XE | Display only |
| NG payout + NIP name enquiry | **Paystack** | **Flutterwave** | Both adapters at M2 (Flutterwave as failover); bank list sync |
| Africa payout both directions | **AZA Finance** | Thunes / TerraPay later | Adapter M3 (docs 2/5, quote only) — needed for reverse corridor |
| KYC (global) | **Sumsub** (web + RN SDK) | Veriff / Didit | Levels: `basic-kyc`, `enhanced-kyc`, `kyb` |
| African IDs | **Dojah** (BVN, NIN, CAC) | Smile ID | Needed for NG-side customers & NG businesses |
| KYB registries | **Companies House API** (free), **Kyckr** | Dojah CAC | |
| AML screening & monitoring | **ComplyAdvantage** | **OpenSanctions** (self-hosted option) | Must include UK Sanctions List |
| SMS | **Twilio Verify** (UK/EU) + **Termii** (NG numbers) | Africa's Talking | Route by country inside one `SmsPort` router |
| Email | **Postmark** (per finalized S15) | Amazon SES | DKIM per tenant custom domain (Post); message streams for transactional vs broadcast |
| Push | **Expo Push** (wrapping FCM/APNs) | direct FCM/APNs | |
| E-sign | **Documenso** | Dropbox Sign | Tenant contracts |
| Help desk | Internal + optional **Freshdesk** | Intercom | |
| Bank statement feed (safeguarding recon) | Principal's account feed (Modulr API) | Barclays feed if own account (CF-21) | Daily recon S10 |
| Accounting export | **Xero** (S15, new scope) | CSV export | Monthly journals from ledger |
| Support assistant | **Anthropic API** ([26](26-ai-support-assistant.md)) | none (human-only chat) | Flag `modules.assistant` |
| Malware scanning | Hosted scan API (OQ-41) | Self-hosted ClamAV container | `MalwareScanPort` |

## 4. Integration behaviours per category

### 4.1 Open Banking (TrueLayer)
- Create payment with our `transfer.ref` as reference (≤ 18 chars for FPS), beneficiary = Modulr collection account, `user` = customer name/email, provider selection (bank).
- States from webhooks: `authorization_required → authorizing → authorized → executed → settled | failed`. Map to `payment_intent`: executed → `CAPTURED/EXECUTED`; **settled** (credit observed in Modulr or TrueLayer settled webhook) → `SETTLED` → `fundsSettled`.
- Payer details returned → BR-PI-04 name match.
- Mobile app-to-app via universal links (`/ob/return`).

### 4.2 Card (Trust Payments / Checkout.com)
- Hosted payment fields/iframe → token; 3DS2 challenge; authorisation+capture (auto-capture). Debit-only BIN check for consumers.
- Webhooks: authorised, captured, refunded, chargeback (dispute) notifications. Settlement report daily.
- MCC 4829 implications communicated in pay-in UI if credit card allowed.

### 4.3 FX (Airwallex)
- Rates: `GET /fx/rates/current` for pairs every 15–30 s (worker) → `fx_rate_tick` + `pricing.rate_current` (latest per pair, read by quote engine).
- Booking: `POST /fx/conversions` with `request_id = clientRef` (idempotent). Batch mode aggregates transfers within window per pair.
- Balances & settlement: GBP funded from safeguarding/operational account per treasury process; NGN delivered to payout partner account (process agreed with providers — OQ-21).

### 4.4 Payout (Paystack / Flutterwave / AZA)
- Bank list sync daily → `bank_directory` (map provider codes).
- Name enquiry: Paystack `GET /bank/resolve?account_number&bank_code`; Flutterwave `POST /accounts/resolve`. Timeout 8 s.
- Submit: Paystack transfer recipient + transfer with `reference = payout_ref`; Flutterwave `POST /transfers` with `reference`. Treat 5xx/timeout as UNKNOWN (BR-TR-24).
- Webhooks: `transfer.success|failed|reversed`. Poll `GET /transfer/verify/{reference}`.
- Balance API polled every 5 min → prefund alerts.
- Failure code mapping table maintained in adapter → normalised codes `INVALID_ACCOUNT`, `ACCOUNT_CLOSED`, `NAME_MISMATCH`, `BANK_UNAVAILABLE`, `LIMIT_EXCEEDED`, `INSUFFICIENT_BALANCE`, `DUPLICATE`, `UNKNOWN`; each flagged *customer-fault* or not (drives BR-RF-04/05).

### 4.5 KYC (Sumsub)
- Create applicant (`externalUserId = customer.id`), access token for WebSDK/RN SDK with level; webhooks `applicantReviewed` (GREEN/RED + labels), `applicantPending`, `applicantOnHold`.
- Store result + fetch images into our Storage `documents` bucket (retention independent of provider).
- KYB via Sumsub KYB level or our own flow (registry + parties) — **default: our own flow** (C4) with Sumsub for each party's KYC.

### 4.6 Screening (ComplyAdvantage)
- Search per subject with fuzziness config; create monitored searches for customers and parties; webhook on monitoring changes.
- Transfer screening: sender + recipient names + purpose text → combined search; results normalised to `screening_match`.

### 4.7 Messaging
- SMS router: `+44/+3x → Twilio`, `+234 → Termii`; OTP via Twilio Verify (UK) or our own OTP + Termii (NG).
- Email: Postmark server per environment; bounce/spam-complaint webhooks → suppression list.

## 5. Routing & failover
- Payout routing per corridor: ordered partners with health (error rate < 20% / 5 min, latency p95 < 10 s) and prefund ≥ amount. Selection at `submitPayout`; partner pinned on attempt. Failover only for **new** attempts (never for UNKNOWN).
- Pay-in: if OB provider unhealthy, hide OB in method list.
- FX: secondary provider used only if primary rate stale/unhealthy and secondary configured; booking provider pinned to the rate source used in the quote where possible.

## 6. Mock connectors (must be realistic)
| Mock | Magic values |
|------|-------------|
| Payout | NUBAN `0000000001` → name "ADA OKAFOR"; `0000000002` → name "JOHN DOE" (mismatch); `0000000003` → enquiry timeout; submit amount ending `13` kobo → failed `INVALID_ACCOUNT`; ending `99` → UNKNOWN then success after 2 polls; ending `77` → success then RETURNED after 1 min; account number ending `0013` → failed `INVALID_ACCOUNT` whatever the amount (OQ-102) |
| OB | bank "Mock Bank Success" (settles after 5 s), "Mock Bank Fail", "Mock Bank Slow" (settles after 20 min → tests lock expiry) |
| Card | test PANs: success, 3DS challenge, declined, chargeback-later |
| KYC | first name `Green` → auto approve, `Red` → reject (label `UNSATISFACTORY_PHOTOS`), `Amber` → review (on hold); any other name passes; `POST /v1/internal/mocks/kyc/complete` sends the signed webhook (OQ-125) |
| Screening | surname `Sanction` → potential match on UK list; `Pep` → PEP hit |
| FX | rate random walk around configured mid; `breaker` mode to jump 3% |
Mock state controllable via `/v1/internal/mocks/*` (Dev/UAT only, disabled in Prod by build flag).

## 7. Contract testing
Nightly CI job runs each adapter's contract suite against provider sandboxes (where credentials exist) and records fixtures; adapters unit-tested against recorded fixtures.

## 8. Onboarding dependency tracker (for the build plan)
| Provider | Needed by | Lead time (research) | Status owner |
|----------|-----------|---------------------|--------------|
| Modulr | M2 sandbox / Prod live | 6–10 wks | Client |
| TrueLayer | M2 sandbox | 4–8 wks live | Client |
| Card acquirer | M3 (flag) | "sales" | Client |
| Airwallex | M2 sandbox | days | Client |
| Paystack | M2 test mode | 1–3 wks | Client |
| Flutterwave | M2 sandbox | 2–6 wks | Client |
| AZA Finance | M3 | 4–8 wks | Client |
| Sumsub | M2 sandbox | days | Client |
| Dojah | M2 sandbox | days | Client |
| ComplyAdvantage | M2 | 1 day | Client |
| Twilio/Termii/Postmark | M2 | days (sender verification) | OnPoint (Client account) |
| Apple/Google developer accounts | M3 (start week 1, D-U-N-S for Apple org) | 1–3 wks | Client |

## 9. Integrations catalogue from the finalized S15 screen (v2.0)

S15 lists 18 services. Each has the same five tabs: **Overview** (health, uptime, latency, success rate), **Keys** (write-only; rotation keeps the old key valid 24 h), **Webhooks** (URL, events, signing secret, *Send test*), **Routing** (failover order where the category has more than one provider), **Activity** (calls and webhook events, **replay** one event). Rules:
- **BR-INT-01** Going live, switching off a money or compliance provider, and changing failover order need a reason and a second approver (`platform.approval_request`).
- **BR-INT-02** Sandbox and live keys are separate; a tenant cannot be live while any critical connector it uses is in sandbox; production refuses mock adapters at boot.
- **BR-INT-03** Manual failover affects new transfers only (S7-05); in-flight payouts stay with the provider that has them.
- **BR-INT-04** Keys are never shown after saving; only last 4 characters and the saved date.
- **BR-INT-05** Replaying a webhook re-runs the idempotent consumer; for money providers it needs two people.

| Provider | Category | Use | Launch env (mockup) | Critical | Keys | Webhook events | Failover order | Spec notes |
|---|---|---|---|---|---|---|---|---|
| TrueLayer | Payments in | Pay by bank (UK and EU Open Banking) | Live | Yes | Client ID, Client secret, Signing key (ES512) | payment_executed, payment_failed, payment_settled | — |  |
| Stripe | Payments in | Debit cards with 3-D Secure | Live | Yes | Publishable key, Secret key, Webhook secret | payment_intent.succeeded, charge.dispute.created, payout.paid | — | **CF-19**: research says Stripe restricts money transmission (MCC 4829). Use Trust Payments / Checkout.com unless Stripe approves in writing (OQ-39). Adapter name stays `card-acquirer` |
| Paystack | Payouts | Nigerian bank payouts | Live | Yes | Secret key, Public key | transfer.success, transfer.failed, transfer.reversed | 1 | Also NIP name enquiry |
| Flutterwave | Payouts | Nigerian banks and mobile wallets (backup) | Live | Yes | Secret key, Encryption key | transfer.completed, transfer.failed | 2 | Mobile wallets only if `payout.mwallet` approved (CF-22) |
| Airwallex | FX rates | Primary FX conversion and rates | Live | Yes | Client ID, API key | conversion.settled, balance.low | 1 |  |
| Currencycloud | FX rates | Backup FX if Airwallex is stale for 60 s | Live | Yes | Login ID, API key | conversion.completed | 2 | Backup FX when Airwallex rate is stale > 60 s (`routing_rule.stale_after_seconds`) |
| Sumsub | ID and business checks | ID documents, selfie liveness, business checks | Live | Yes | App token, Secret key | applicantReviewed, applicantOnHold | — |  |
| Companies House | ID and business checks | Company lookup for new tenants and business customers | Live | No | API key | — | — | B01 company lookup; registry data read-only |
| ComplyAdvantage | Screening | Sanctions, PEP and adverse media screening | Live | Yes | API key | match_status_updated, monitored_search_updated | — |  |
| Twilio | Messages | SMS sign-in codes and transfer updates | Live | No | Account SID, Auth token | message.delivered, message.failed | — |  |
| Postmark | Messages | Emails: receipts, alerts, statements | Live | No | Server token | Delivery, Bounce, SpamComplaint | — | Replaces SES in v1 spec |
| Firebase and Apple push | Messages | Push notifications to iOS and Android | Live | No | FCM service account, APNs key | — | — |  |
| Barclays bank feed | Banking and ledger | Safeguarding account statements for daily reconciliation | Live | Yes | Certificate | — | — | **CF-21**: deck says safeguarding with Modulr (partner principal). A Barclays feed only applies if the Client holds its own safeguarding account (OQ-01, OQ-19) |
| Xero | Banking and ledger | Monthly journal export to the accounting system | Live | No | OAuth connection | — | — | **New scope** (S15): monthly journal export from ledger (OQ-37) |
| Documenso | Documents | E-signing tenant contracts | Sandbox | No | API key | document.completed | — | Sandbox at launch |
| AWS S3 document store | Documents | ID documents and contracts, encrypted, eu-west-2 | Live | Yes | IAM role | — | — | **v2 stack**: replaced by Supabase Storage (private buckets). Keep the S3 adapter only for the off-platform backup copy |
| Grafana and CloudWatch | Monitoring and data | Metrics, logs and alerts | Live | No | Service token | — | — | **v2 stack**: replaced by Sentry + log store + uptime monitor (15 §7) |
| Mixpanel | Monitoring and data | Product analytics (no personal data sent) | Live (off) | No | Project token | — | — | Off; if switched on, only pseudonymous events, no PII (consent banner category "analytics") |

**Not in S15 but required by the specs (add to the catalogue):** Modulr (accounts/safeguarding, principal), Yapily (EU Open Banking), AZA Finance (payouts/collections), Dojah (NG KYC), Kyckr (non-UK registries), Termii (NG SMS), Expo push service, Open Exchange Rates (display rates), Anthropic (support assistant, category `ai`), malware scan API, egress proxy (if chosen). Planned items shown in the mockup catalogue: Apple Pay/Google Pay, Moniepoint direct, Onfido (KYC backup), Dow Jones (screening backup), WhatsApp, ClearBank.

**Egress:** connectors with `requires_static_ip = true` call through the static-IP egress proxy (08 §8, OQ-36). Typical candidates: bank feeds, some payout partners. Confirm per provider during onboarding (§8 tracker).
