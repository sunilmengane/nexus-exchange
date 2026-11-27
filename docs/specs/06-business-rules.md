# 06 — Business Rules

> Rule IDs (`BR-xx-nn`) are referenced from stories, tests and code comments. Values marked **[CONFIG]** are runtime configuration (super admin), with the default shown. Values marked **[PLACEHOLDER]** are illustrative defaults that the Client's MLRO / finance must confirm before go-live (tracked in [21](21-open-questions.md)). Never hard-code them.

## 1. Money and numbers

- **BR-MN-01** All monetary amounts are stored and computed as **integer minor units** (`BIGINT`) with an ISO-4217 currency code. GBP/EUR/NGN/USD all have 2 decimals. Currency exponent comes from the `currency` master table.
- **BR-MN-02** Exchange rates are stored as `NUMERIC(24,12)` and computed with a decimal library (e.g. `decimal.js`), never JS `number`.
- **BR-MN-03** Rounding: recipient amount **rounds down** (floor) to the destination minor unit; amounts charged to the customer (fees, send amount in receive-mode) **round up** (ceil) to the source minor unit; revenue splits use banker's rounding and any residual minor unit goes to the `PLATFORM_ROUNDING` account. Optional per-currency payout rounding unit **[CONFIG]** (`NGN: 1 minor unit`).
- **BR-MN-04** Display: customer rate shown with 2 decimals for NGN per GBP (e.g. `£1 = ₦1,976.00`), 4 decimals for major pairs **[CONFIG]**. Amounts with thousands separators and currency symbol.

## 2. Pricing and FX quotes

### 2.1 Rate inputs
- **Mid-market rate `M`** — from display feed (Open Exchange Rates) or FX provider mid if available; refreshed every ≤ 60 s **[CONFIG]**.
- **Provider rate `Rp`** — executable rate from the FX provider (Airwallex) for the pair; refreshed every ≤ 30 s or fetched on quote. For NGN the executable rate must track the official NFEM rate through the partner.
- **Client margin `c`** in basis points per corridor (+ optional per-tenant override). Example: 50 bps.
- **Tenant margin `t`** in bps per corridor, set by tenant, constrained `floor ≤ t ≤ cap` set by Client (per corridor, per tenant override). Example: 40 bps, floor 0, cap 100.

### 2.2 Customer rate (BR-FX-01)
```
customerRate Rc = Rp − M × (c + t) / 10_000          (when M is fresh)
customerRate Rc = Rp × (1 − (c + t) / 10_000)        (fallback when M stale/unavailable)
```
Truncate `Rc` to the rate precision of the pair (6 decimals stored).
**Worked example (deck):** M = 2000, Rp = 1994, c = 50, t = 40 → Rc = 1994 − 2000×90/10 000 = **1976**. £500 → **₦988,000**.

### 2.3 Fees (BR-FX-02)
```
clientFee  = clamp(fixed_c + pct_c × send, min_c, max_c)            per corridor × pay-in method × customer type × amount band
tenantFee  = clamp(fixed_t + pct_t × send, 0, tenantFeeCap)          optional add-on; default 0
promo      = discount from a valid promo/campaign (fee waiver, % off fee, better-rate bps, bonus credit)
fee        = max(0, clientFee + tenantFee − promoFeeDiscount)
totalToPay = send + fee
```
Example (deck): fee £3.00 = £2.00 cost recovery + £1.00 Client fee share (both inside `clientFee`, split by config `clientFee.costRecoveryPortion`).

- **BR-FX-03** Consumer card surcharge is **prohibited**: `pricing.cardSurcharge.consumer = false` is a hard rule; the fee for consumers must not differ by card vs bank. Business customers may have method-specific pricing **[CONFIG]** (confirm OQ-10).
- **BR-FX-04** Amount entry: customer can enter **send amount** or **receive amount**. Receive mode: `send = ceil(receive / Rc)` and recompute fee.
- **BR-FX-05** Min/max per transfer per corridor **[CONFIG]**: default min £10, max £50,000 (further capped by customer limits).

### 2.4 Revenue attribution (BR-FX-06), computed at quote, in source currency
```
tenantFxRevenue  = round(send × t/10_000 × M/Rp)
clientFxRevenue  = round(send × c/10_000 × M/Rp)
providerSpread   = informational: send × (1 − Rp/M)
clientFeeShare   = clientFee − costRecoveryPortion
tenantFeeRevenue = tenantFee
```
Tenant revenue is **fixed at quote time**. At FX booking, any difference between `Rp` (quoted) and the executed rate `Rx` is posted to `CLIENT_FX_SLIPPAGE` (Client bears gains/losses). Example £500: tenant ≈ £2.00, client FX ≈ £2.50, client fee share £1.00, provider costs ≈ £3.50 (deck split).

### 2.5 Rate safety (BR-FX-07…10)
- **BR-FX-07 Staleness:** if `Rp` older than 60 s **[CONFIG]** → no new quotes for that pair ("Rates temporarily unavailable"). If `M` stale → fallback formula and flag quote `mid_stale = true`.
- **BR-FX-08 Circuit breaker:** if `Rp` moves > 200 bps **[CONFIG `limits.circuit_breaker_bps`]** (v2.0, was 150) within 5 min, the corridor auto-pauses new quotes and alerts `PLATFORM_OPS`/`FINANCE`; resumption is manual.
- **BR-FX-09 Sanity band:** `Rp` must be within ±3% **[CONFIG]** of `M`; otherwise reject the rate as bad data.
- **BR-FX-10 Exposure cap:** total value of locked-but-unfunded quotes per corridor capped **[CONFIG]** (default £250k); beyond it new locks are refused until exposure drops.

### 2.6 Quote lifecycle (BR-QT-01…06)
- **BR-QT-01** An *indicative* quote is shown live while the customer edits (not locked, refreshes every 30 s).
- **BR-QT-02** The quote is **locked when the customer confirms the review screen** ("Confirm and pay"). Lock duration **15 minutes [CONFIG per corridor × pay-in method, max 30]**. A countdown is visible.
- **BR-QT-03** A quote snapshot stores: pair, `M`, `Rp`, `c`, `t`, floor/cap versions, fee components, promo, `Rc`, send, receive, fee, total, pricing-config version IDs, created/expiry timestamps. Snapshots are immutable.
- **BR-QT-04** Pricing changes never alter an existing locked quote.
- **BR-QT-05** One locked quote → at most one transfer (unique FK).
- **BR-QT-06** If the lock expires **before payment is initiated**, the customer must refresh the quote (new lock).

### 2.7 Transparency (BR-TX-01…03)
- **BR-TX-01** Before payment the customer sees: amount sent, fee, total to pay, exchange rate, amount recipient gets, delivery estimate, recipient name/bank/account (masked), and the **principal/agent disclosure** (G-01).
- **BR-TX-02** The same data appears on the receipt (PDF + email) with transfer reference and the complaints contact.
- **BR-TX-03** The split between Client and tenant is **never** shown to customers.

## 3. Transfer lifecycle rules

### 3.1 Creation
- **BR-TR-01** Prerequisites: customer `ACTIVE`, KYC tier allows corridor and amount, not frozen, tenant `LIVE`, corridor enabled for tenant, recipient `ACTIVE` and screened, quote locked and not expired.
- **BR-TR-02** Transfer purpose is mandatory (list per corridor: family support, education, medical, property, business/invoice, savings, gift, other + free text when "other"). Business transfers above **£10,000 [PLACEHOLDER]** require an invoice/supporting document.
- **BR-TR-03** Source of funds is required above **£5,000 single or £15,000 rolling 30 days [PLACEHOLDER]** if not already captured in KYC.
- **BR-TR-04** Every create is idempotent on `Idempotency-Key` (24 h).

### 3.2 Funding
- **BR-TR-10** Payment-pending transfers expire after **24 h [CONFIG]** → `EXPIRED`, customer notified.
- **BR-TR-11** Funds received **within** lock → proceed at locked quote.
- **BR-TR-12** Funds received **after** lock expiry:
  - if current `Rc` for the customer is **≥** quoted `Rc` − tolerance **25 bps [CONFIG, OQ-16]** → honour original quote automatically;
  - otherwise → status `REQUOTE_REQUIRED`; customer offered new quote (locks on accept) or full refund. No answer in **48 h [CONFIG]** → automatic full refund to source (or wallet if the customer has opted for wallet refunds).
- **BR-TR-13** Under-payment (manual bank transfer): hold `AWAITING_TOP_UP` 48 h; customer can top up the difference, or receive refund. Over-payment: send agreed amount and refund the excess to source.
- **BR-TR-14** Third-party payment (payer name ≠ customer, by fuzzy match < threshold) → hold for compliance; default outcome refund to source.
- **BR-TR-15** Card funds: considered received on successful **capture**. First card transfer per customer above **£500 [CONFIG]** may be risk-held 0–24 h.
- **BR-TR-16** Wallet funds: received immediately (ledger hold then post).

### 3.3 Checks, FX, payout
- **BR-TR-20** Order after funding: (1) sanctions & rules screening, (2) risk decision (auto-release / hold), (3) FX booking, (4) payout submission. FX is **never** booked before funds are received and checks passed.
- **BR-TR-21** FX booking may be per transfer or batched (≤ 5 min windows) **[CONFIG]**; ledger records per-transfer allocation of the executed rate.
- **BR-TR-22** Payout routing: per corridor ordered partner list with health status and prefund balance; pinned on the transfer at submission (`payout_partner_id`). Failover only **before** a submission is acknowledged.
- **BR-TR-23** Payout reference = our deterministic `payout_ref` (unique per attempt, `{transferRef}-{attempt}`) sent as partner idempotency key.
- **BR-TR-24** **Unknown status** (timeout, 5xx, ambiguous webhook) → status `PAYOUT_PENDING_CONFIRMATION`; a poller queries the partner with exponential backoff (1, 2, 5, 10, 30, 60 min, then hourly to 72 h) and escalates to Ops after 2 h. **Never resubmit automatically.**
- **BR-TR-25** Payout rejected (definitive failure codes, e.g. invalid account, account closed, name mismatch) → `PAYOUT_FAILED`; customer offered (a) correct recipient details and resend free (same quote if NGN still held, else at current rate), or (b) refund.
- **BR-TR-26** Payout returned after success (reversal) → `RETURNED`; Ops case; same options as BR-TR-25.
- **BR-TR-27** Processing mode per tenant: `AUTO` (submit immediately if no hold) or `MANUAL_ABOVE_THRESHOLD` (ops approval above **£X [CONFIG]**).

### 3.4 Business approvals
- **BR-TR-30** Business transfers enter `PENDING_APPROVAL` if the business policy requires. The quote is **indicative** until the final approval; on final approval the system re-quotes and locks for 15 min and moves to payment. If the new rate is worse than the maker's indicative rate by more than **50 bps [CONFIG]**, the approver must explicitly accept the new rate.
- **BR-TR-31** Approver ≠ maker; pending approval expires after **7 days [CONFIG]**.

### 3.5 Cancellation and refunds
- **BR-RF-01** Customer can cancel **free, full refund incl. fee** while status is before `FX_BOOKED`.
- **BR-RF-02** After `FX_BOOKED` and before payout submission: cancellation only via support; refund = reverse conversion at the then-current rate (customer bears the FX difference); the fee is refunded by default **[CONFIG, OQ-17]**.
- **BR-RF-03** After payout submitted: cannot cancel; recall is best-effort via Ops (BR-TR-26 path); no guarantee.
- **BR-RF-04** Failure not caused by the customer (partner error, our error, compliance rejection without fault) → **full refund of total paid (send + fee)** in source currency; FX loss to Client (`CLIENT_FX_SLIPPAGE`/`OPERATIONAL_LOSS`).
- **BR-RF-05** Failure caused by the customer (wrong details despite name check) → refund at current rate, fee refunded only if **[CONFIG]**.
- **BR-RF-06** Refund route: **original method by default** (card refund to card; Open Banking/bank → payout to the verified source account via Faster Payments/SEPA); to wallet if the customer chooses and wallet is enabled. Refunds of compliance-rejected funds may be frozen pending MLRO decision (cannot be refunded if subject to a SAR consent request — handled by MLRO).
- **BR-RF-07** Partial refund supported (e.g. over-payment).
- **BR-RF-08** Refunds above **£1,000 [CONFIG]** need maker-checker.
- **BR-RF-09** Revenue reversal: on full refund all revenue postings of the transfer are reversed (tenant and Client); on partial, pro-rata.

### 3.6 Chargebacks (cards)
- **BR-CB-01** Chargeback notice → create dispute case, freeze customer outgoing activity, post `CHARGEBACK_RECEIVABLE`, notify Ops/Compliance; evidence pack (quote, receipt, SCA proof, IP/device, payout proof) auto-assembled.
- **BR-CB-02** Loss allocation per tenant contract `loss_allocation.chargeback` = `TENANT` (default) | `CLIENT` | `SPLIT(%)` [OQ-11]. Lost chargeback amount posted to tenant receivable or Client loss account.
- **BR-CB-03** If customer has wallet balance, Client may debit it to recover (requires MLRO/Finance approval and T&C basis).

## 4. Recipients
- **BR-RC-01** Recipient fields depend on country/payout method (field schema from `corridor.recipient_schema`). NG bank: first name, last name (or business name), bank (from directory), 10-digit NUBAN, relationship, optional phone/email/address.
- **BR-RC-02** NUBAN must pass check-digit validation before API call.
- **BR-RC-03** **NIP name enquiry** on create/edit: returned account name shown; customer must confirm. Name match score (normalised, token-based, Jaro-Winkler) ≥ **0.85 [CONFIG]** → `VERIFIED`; 0.6–0.85 → customer confirms + flag `NAME_PARTIAL_MATCH` (compliance review if amount > £1,000 [CONFIG]); < 0.6 → block, ask to correct; enquiry unavailable → allow save as `UNVERIFIED`, and enquiry is retried at transfer time (transfer cannot be paid out until verified or ops override).
- **BR-RC-04** Recipient screened against sanctions at create/edit and at each transfer.
- **BR-RC-05** Recipients are versioned; transfers store an immutable snapshot (G-30). Deleting a recipient is soft-delete.
- **BR-RC-06** New recipient + new device within 24 h + amount > £1,000 → step-up auth + optional 4-hour cooling-off **[CONFIG]** (anti-ATO, BR-AML-16).
- **BR-RC-07** Business customers: recipient creation may require approval per policy.
- **BR-RC-08** Nigeria: payouts above **USD 200 equivalent** must go to a bank account (always true at launch: bank-only).

## 5. Delivery estimates and calendars
- **BR-DL-01** Estimate = f(pay-in method settlement time, compliance auto-release probability, partner SLA, business-day calendar of destination). Shown as "Usually within minutes" / "By {weekday, date}".
- **BR-DL-02** Calendars: GB and NG public holidays, maintained in super admin (S14).
- **BR-DL-03** Transfer held > 24 h → customer receives "taking longer than usual" message (no reason if compliance — tipping-off).
- **BR-DL-04** Delivery SLA breach metrics per partner feed S15/System health.

## 6. KYC / KYB and limits

### 6.1 KYC tiers [PLACEHOLDER values — MLRO to confirm]
| Tier | Requirements | Per transfer | Rolling 30 days | Rolling 365 days | Wallet balance |
|------|--------------|-------------|-----------------|------------------|----------------|
| T0 Registered | Email/phone verified | 0 (cannot send) | 0 | 0 | 0 |
| T1 Standard | ID document + liveness + address + screening clear | £1,000 | **£1,000** (S14 `kyc.tier1`) | £12,000 | **£10,000** (S14 `limits.wallet_max_t1`, CF-23) |
| T2 Enhanced | T1 + proof of address (S14 `kyc.poa`) + occupation | £15,000 | **£15,000** (S14 `kyc.tier2`) | £100,000 | £10,000 |
| T3 Proof of income/EDD | T2 + proof of income/bank statements, MLRO approval | £25,000 (platform max, S14 `limits.max`) | £60,000 | £500,000 | £25,000 |
| Business | KYB approved; limits per business risk rating | £25,000 | **£60,000** default business tier (S14 `limits.biz_monthly`, OQ-47) | per approval | per approval |

> v2.0: values in **bold** come from the finalized S14 settings screen and are the seed defaults in [25](25-platform-settings-catalogue.md). They are still **placeholders for the MLRO** (OQ-27). Minimum transfer is **£2** (S14 `limits.min`); M11 copy saying £10 must change (CF-23). Mockup wallet cap £10,000 is above the Tier 1 monthly send limit; MLRO to confirm or lower.

- **BR-KYC-01** Limits are evaluated across **all customers linked to the same `person_identity`** across tenants (G-09) for rolling windows.
- **BR-KYC-02** Platform sets max limits; tenant can only **tighten** for its customers.
- **BR-KYC-03** Customer can request a higher tier in-app (C13), uploading documents; goes to review queue.
- **BR-KYC-04** ID document expiry → customer notified 30 days before; after expiry, transfers blocked until re-verification.
- **BR-KYC-05** Periodic review: high risk 12 months, medium 24, low 36 **[PLACEHOLDER]**.
- **BR-KYC-06** Auto-approve when provider returns `GREEN` + screening clear + risk score low; otherwise `PENDING_REVIEW`.
- **BR-KYC-07** Rejected KYC: customer may retry **3 [CONFIG]** times; final rejection closes onboarding; reason codes internal only.
- **BR-KYC-08** Age ≥ 18. Residence must be in an enabled sending country.
- **BR-KYC-09** Duplicate detection: same document number / same name+DOB+address with existing customer in **any tenant** → link to same `person_identity`; if the existing one is blocked/exited → auto-hold for MLRO.

### 6.2 KYB
- **BR-KYB-01** Required: registry lookup (Companies House / CAC / Kyckr), company details, registered + trading address, nature of business, expected monthly volume/corridors/counterparties, directors, UBOs ≥ 25%, authorised signatory; documents: certificate of incorporation, proof of address (< 3 months), ownership structure; optional financials.
- **BR-KYB-02** Each director and UBO completes KYC (link sent by email; or document upload by owner).
- **BR-KYB-03** Prohibited/restricted industries list **[CONFIG]** (e.g. gambling, crypto, arms, shell banks) → auto-decline or EDD.
- **BR-KYB-04** Business limits set by compliance at approval.
- **BR-KYB-05** Tenants themselves undergo KYB in S4 (same engine, platform scope).

## 7. Sanctions, AML and fraud

- **BR-AML-01** Screen against: UK Sanctions List, UN, EU, US OFAC SDN, Nigeria list, PEP and adverse media (provider) — list set **[CONFIG]**.
- **BR-AML-02** Screening points: customer at onboarding + daily ongoing monitoring; directors/UBOs; recipients at create + every transfer; every transfer (sender, recipient, purpose text).
- **BR-AML-03** Fuzzy threshold **[CONFIG]**; potential match → `HOLD_SCREENING`; only `platform.compliance.mlro` can confirm a **true match**; tenant first-line can clear obvious false positives only if enabled (CF-08).
- **BR-AML-04** True sanctions match → freeze, no refund until MLRO decides (asset freeze rules; report to OFSI), SAR as appropriate.
- **BR-AML-05** Tipping-off: customer-visible status is "Under review"; tenant users without MLRO visibility never see SAR existence.
- **BR-AML-06** Transaction monitoring rules (configurable, versioned, each with action `ALERT` | `HOLD` | `BLOCK`). Defaults **[PLACEHOLDER]**:
  | Rule | Default |
  |------|---------|
  | Velocity count | > 5 transfers in 24 h |
  | Velocity value | > 80% of 30-day limit within 48 h |
  | Structuring | ≥ 3 transfers just below a threshold (90–99%) within 7 days |
  | Many-to-one | ≥ 4 senders (any tenant) to the same recipient account in 7 days |
  | One-to-many | ≥ 6 new recipients in 7 days |
  | First transfer large | first transfer > £3,000 |
  | Rapid in-out | wallet top-up then full send within 10 min, > £2,000 |
  | High-risk geography | IP/device country in high-risk list |
  | Device anomaly | new device + new recipient + > £1,000 |
  | Dormant reactivation | no activity 12 months then > £2,000 |
  | Round amounts | ≥ 3 round-number transfers ≥ £1,000 in 7 days |
- **BR-AML-07** Risk score per customer (0–100) from: country, occupation, PEP, product usage, volumes, alerts; bands Low/Medium/High drive review frequency and limits.
- **BR-AML-08** SAR workflow (UK NCA / Nigeria NFIU STR): case → MLRO decision → filing reference recorded → DAML consent tracking (7 working days notice period, 31-day moratorium) — funds frozen during consent period.
- **BR-AML-09** Cases: every hold creates a case with SLA (first-line 24 h, MLRO 72 h) **[CONFIG]**.
- **BR-AML-10** Exit: MLRO can exit a customer → account `CLOSED_BY_COMPLIANCE`; wallet balance returned to verified source unless frozen.
- **BR-AML-15** Fraud signals captured on every session/transfer: device fingerprint, IP, geolocation, emulator/rooted flag, time on page.
- **BR-AML-16** Anti-ATO: security changes (email, phone, password, MFA, device add) → 24 h **[CONFIG]** limit reduction to £500 and notification to old channel.

## 8. Payment rules (pay-in)

- **BR-PI-01** Methods available per corridor × tenant plan × customer type: `OPEN_BANKING`, `CARD`, `WALLET`, `BANK_TRANSFER` (manual, reference-based; requires virtual account from principal).
- **BR-PI-02** Open Banking: single immediate payment to the principal's safeguarding collection account; payer name/account returned and stored; status: initiated → authorised → executed → settled (credit seen). Funds "received" at **settled** (or executed where provider guarantees) **[CONFIG per provider]**.
- **BR-PI-03** Card: hosted fields/3-D Secure 2 mandatory; card tokenised at acquirer; only debit cards for consumers by default **[CONFIG]** (credit cards may incur cash-advance fees — warning displayed if enabled).
- **BR-PI-04** Card name and Open Banking payer name must match customer (fuzzy ≥ 0.8) — else BR-TR-14.
- **BR-PI-05** Payment-provider webhooks are the source of truth; redirects only update UI.
- **BR-PI-06** **Wire transfer info (G-02):** every transfer stores payer name, payer account identifier (IBAN/sort code+account, card token reference or wallet ID), payer address or DOB + national ID, and payee name + account. Transfers lacking these cannot be submitted.

## 9. Nigeria corridor rules
- **BR-NG-01** Payout currency NGN only, to bank accounts (NUBAN) at launch.
- **BR-NG-02** Bank directory from payout partner (Paystack/Flutterwave bank list) synced daily; banks can be disabled by super admin.
- **BR-NG-03** NIP name enquiry mandatory for every new recipient (BR-RC-03).
- **BR-NG-04** NGN prefund balance per partner monitored; below **threshold [CONFIG]** → alert; below **critical [CONFIG]** → payouts queue (`AWAITING_LIQUIDITY`) and customers see standard delivery estimate extension.
- **BR-NG-05** Settlement and rate rules per CBN circular (naira settlement via authorised dealer bank, BMATCH/NFEM pricing) are the partner's obligation; platform stores the partner's settlement reference.
- **BR-NG-06** Reverse direction (NG → GB, behind flag): collection in NGN via partner, payout GBP via principal Faster Payments with **Confirmation of Payee**; outbound rules per partner.

## 10. Wallet rules (if `wallet.enabled`)
- **BR-WL-01** Wallet = e-money account per customer per currency (GBP default; EUR, others **[CONFIG]**).
- **BR-WL-02** Top-up by Open Banking/card/bank transfer; max balance per tier (§6.1).
- **BR-WL-03** Spend for transfers is instant; uses ledger `available` balance with row-level lock (no negative balances, ever).
- **BR-WL-04** Convert between wallet currencies using the same pricing engine (corridor type `WALLET_FX`).
- **BR-WL-05** Withdraw only to a **verified bank account in the customer's own name** (CoP-checked where available); first withdrawal to a new account has 24 h cooling-off **[CONFIG]**.
- **BR-WL-06** Card top-ups are subject to a **[CONFIG]** hold (e.g. 0–72 h) before they can be withdrawn (anti-chargeback).
- **BR-WL-07** Dormancy: no activity 12 months → notify; balance remains redeemable; no dormancy fees unless **[CONFIG]** and disclosed.
- **BR-WL-08** Account closure: balance must be withdrawn (or refunded) before closure completes.
- **BR-WL-09** No interest is paid on e-money balances.

## 11. Tenants
- **BR-TN-01** Tenant states: `DRAFT → ONBOARDING → PENDING_APPROVAL → LIVE → SUSPENDED → OFFBOARDING → CLOSED` (see [07](07-state-machines.md)).
- **BR-TN-02** Go-live checklist (all must be true): KYB approved; regulatory status + registration reference recorded (CF-02); contract signed (Documenso ref); plan assigned; pricing set within floor/cap; branding published; sub-domain DNS live; legal docs (T&Cs, privacy, complaints) published with principal disclosure; at least one `TENANT_ADMIN` with MFA; corridors enabled; test transfer passed in UAT/demo.
- **BR-TN-03** Suspension: no new sign-ups, no new transfers; in-flight transfers complete; customers can still log in, view history, withdraw wallet; branded banner shown.
- **BR-TN-04** Tenant can enable only corridors/pay-in methods the Client has enabled for it.
- **BR-TN-05** Tenant pricing changes take effect immediately for new quotes (no checker at tenant level unless tenant enables it), always within floor/cap; every change versioned.
- **BR-TN-06** Feature flags resolved as platform default ∧ plan entitlement ∧ tenant override (tenant can only switch off).
- **BR-TN-07** Agent disclosure text template mandatory on footer, T&Cs and receipts: "{Tenant brand} is a trading name of {Tenant legal name}, acting as {agent|distributor|introducer} of {Principal legal name}, authorised by the FCA under FRN {principal_frn}."

## 12. Ledger and loss allocation (summary; detail in [10](10-ledger-and-money-flows.md))
- **BR-LG-01** Every money movement creates a balanced journal; journals are immutable; corrections are reversal + new journal.
- **BR-LG-02** Loss allocation per tenant contract [OQ-11]: `chargeback`, `fraud`, `payout_error_customer_fault` → default `TENANT`; `fx_slippage`, `platform_error`, `partner_error` → `CLIENT`.
- **BR-LG-03** Daily trial balance must net to zero per currency; any imbalance pages on-call.

## 13. Tenant commercial (subscription, usage, setup, commission)
- **BR-BL-01** Plan = price (monthly or annual), included usage (transfers, KYC checks, active customers), overage unit prices, features (card funding, custom domain, white-label app, wallet, business customers, API), limits (staff seats).
- **BR-BL-02** Usage metered daily; overage computed at month end. Plan limits are **soft** (billed overage) except staff seats and feature entitlements (hard).
- **BR-BL-03** Setup fee one-off on go-live (or on contract) **[CONFIG]** e.g. £2,000; subscription e.g. £1,500/month (deck examples).
- **BR-BL-04** Invoice generated on the 1st business day of month for the prior month's usage + current month subscription (in advance); due 14 days **[CONFIG]**; VAT **20% [CONFIG, OQ-18]** on subscription/usage/setup.
- **BR-BL-05** Tenant commission (tenant FX revenue + tenant fee revenue − allocated losses − refunds reversal) accrues in tenant payable; monthly statement on the 1st business day; settlement mode `NET` (commission − invoice) or `GROSS` **[CONFIG, OQ-15]**; payout of commission happens outside the platform (bank transfer), recorded in the platform with reference.
- **BR-BL-06** Dunning: reminders at +3, +7, +14 days overdue; at +30 days Client gets a recommendation to restrict (no new customer onboarding) — action is manual.
- **BR-BL-07** Credit notes via maker-checker.

## 14. Complaints and support
- **BR-CP-01** Complaint types: payment-service (deadline **15 business days**, extendable to **35** with holding letter) and other (**8 weeks**) [confirm adviser].
- **BR-CP-02** Acknowledge within 1 business day; summary resolution communication if resolved within 3 business days.
- **BR-CP-03** Final response must include FOS referral rights (UK).
- **BR-CP-04** Support tiers: tenant = first line, Client = second line, OnPoint = third line (platform faults).

## 15. Data retention
- **BR-DR-01** KYC/KYB, transaction, document and chat records retained for S14 `comp.retain` (**default 6 years**, locked, minimum 5) **after relationship end** (UK MLR; CF-24: all customer copy that says "5 years" must render this setting) — Nigeria may require longer; use the max **[CONFIG]**.
- **BR-DR-02** Erasure requests within retention → restrict processing (masking + access lock), not delete.
- **BR-DR-03** Audit logs retained 7 years **[CONFIG]**.
- **BR-DR-04** Unverified sign-ups (no KYC started) purged after 12 months **[CONFIG]**.

## 16. Rules from the finalized mockups (v2.0)

### 16.1 Settings and approvals
- **BR-ST-01…07** Platform settings rules: see [25 §1](25-platform-settings-catalogue.md). Platform Off overrides tenant On.
- **BR-AP-01** Two-person approval (maker-checker) applies to: two-person settings (S14), KYB approval (T11 screen), integration go-live / switch-off of money or compliance providers / failover order changes / money-provider webhook replay (S15), tenant pricing above thresholds (existing S6), refunds above threshold (existing). The approver must be a different person with the approve permission; both reasons are logged.
- **BR-AP-02** A pending approval expires after 72 h **[CONFIG]**; the requester can withdraw it; scheduled changes apply at the chosen time only if still approved.

### 16.2 Payments, cards and wallet
- **BR-PI-07** No fee and no surcharge for consumer card payments or wallet top-ups by bank or debit card (Payment Surcharges Regulations 2012). The fee for a transfer is the same whichever pay-in method is used. **The T01 finance mockup line "Card surcharge" must be removed** (CF-18).
- **BR-PI-08** Debit cards only: card type check (BIN lookup at the acquirer) blocks credit and charge cards before 3-D Secure; S14 `payin.credit` is locked off.
- **BR-PI-09** 3-D Secure on every card payment; card fields come from the acquirer's hosted fields (PCI DSS SAQ A); we store token, brand, last4, expiry, fingerprint only.
- **BR-PI-10** **Three declines in 24 h on the same card fingerprint block that card for 24 h** (S14 `limits.card_declines_block`). The decline code is logged for support and never shown to the customer; the customer sees "nothing was taken" and is offered Pay by bank.
- **BR-PI-11** Funding must be first-party: top-up and payment payer name must match the customer (BR-PI-04).
- **BR-WL-10** Wallet screens and terms say: money is **safeguarded, not covered by the FSCS**.
- **BR-WL-11** Wallet balance cap per tier (S14 `limits.wallet_max_t1`); a top-up that would exceed the cap is refused before payment with the allowed maximum shown.
- **BR-WL-12** Paying a transfer from the wallet: SCA on every wallet payment; the amount is **reserved (ledger hold) the moment the customer approves**; a shortfall can be topped up by bank or debit card in the same flow, never credit.

### 16.3 Business accounts and documents
- **BR-KYB-06** Eligible at launch: UK private limited companies and LLPs. Sole traders and other forms later **[CONFIG]** (OQ-46).
- **BR-KYB-07** The applicant must be a director, or an authorised person with a signed letter of authority uploaded.
- **BR-KYB-08** Registry data (name, number, address, officers, PSCs) comes from Companies House and is read-only to the customer; differences are flagged to the reviewer.
- **BR-KYB-09** Every director and every owner of ≥ 25% is identified; **each person verifies their own ID** through their own link; the applicant cannot verify someone else. People already verified on the platform are reused (same `person_identity`).
- **BR-KYB-10** Upload checks on arrival: PDF/JPG/PNG ≤ 10 MB **[CONFIG]**, proof of address dated within 3 months, document not expired; failures are shown immediately.
- **BR-KYB-11** Decision target: 2 business days from a complete application **[CONFIG]** (SLA timer in T11 screen). Decline reasons that could tip off are never shown (BR-AML tipping-off rule).
- **BR-KYB-12** KYB approval needs **two people**; the second cannot be the first reviewer; every decision has a written reason. Approved businesses start on the business tier limits.
- **BR-DOC-01** Documents are versioned; a new upload supersedes but **never overwrites**; old versions are read-only and cannot be deleted by the business or by staff while records must be kept.
- **BR-DOC-02** Retention: per `comp.retain` after the relationship ends, then automatic deletion with a deletion report (MLR 2017 reg. 40; UK GDPR Art. 17 applies after that).
- **BR-DOC-03** Every view and download is logged (who, when, why) and visible in the document's access history (staff) and in B05 (business owners see access by their members and by the provider's staff as "Nexus staff").
- **BR-DOC-04** Staff downloads require a reason and are **watermarked** with name, time and watermark id; viewing in the watermarked viewer is the default.
- **BR-DOC-05** The **Finance** role cannot open identity documents (ID, selfie, proof of address); it can see that they exist.
- **BR-DOC-06** Business owners decide which business members can view or upload each folder (`document.access_grant`).

### 16.4 Notifications, help, chat, rate alerts
- **BR-NT-01** Always-on categories (cannot be turned off by customers or tenants): security alerts, transfer problems (failed, action needed, refunded), legal notices. Marketing only with consent, default off (S14 `notify.mkt`), unsubscribe link in every marketing message.
- **BR-NT-02** Quiet hours 21:00–08:00 local time apply to marketing and rate alerts only.
- **BR-NT-03** In-app notifications are kept 12 months (`notify.inbox_retention_months`).
- **BR-NT-04** Console: security and sanctions alerts are always on for staff with the permission; "transfer failed" and "refund" customer messages are required by the platform and cannot be disabled by tenants.
- **BR-HC-01** Help articles marked **From Nexus** (complaints, protection of funds, regulated disclosures) cannot be edited by tenants; tenants can add and edit their own articles.
- **BR-HC-02** Publishing is versioned and audit-logged; articles appear in the app, the web portal and the chat suggestions; help is available before login.
- **BR-HC-03** Searches with no result or no click are recorded (normalised, no personal data) and shown to the tenant as "searched but not found".
- **BR-CH-01** The assistant never gives financial advice and never asks for passwords, PINs, codes or full card numbers; staff never ask for them either; card numbers typed by a customer are masked before storage (26 §4).
- **BR-CH-02** Hand over to a person on request, after two unhelpful answers in a row, or on must-handover topics (26 C15-06).
- **BR-CH-03** Outside chat hours (`notify.chat_hours`, placeholder 08:00–22:00 UK) the chat becomes a ticket with the first-reply deadline shown.
- **BR-CH-04** Chats are kept on the customer record for `comp.retain`.
- **BR-RA-01** Rate alerts: a customer may hold up to 5 active alerts **[CONFIG]**; target is a customer rate (after all margins), checked against indicative quotes every rate tick; an alert notifies once, then becomes `TRIGGERED`; alerts expire after 90 days **[CONFIG]**.
- **BR-RA-02** A rate alert is information only; it never locks a rate.

### 16.5 Sessions and sign-in
- **BR-SE-01** Customer app locks after 5 minutes idle (`security.sesscust`); web portal signs out after 15 minutes (`security.sesscust_web`); staff after 15 minutes (`security.sessstaff`).
- **BR-SE-02** Sign-in: after 3 failed attempts CAPTCHA; after 5 a 15-minute lock. OTP: 6 digits, valid 10 minutes, 5 tries, resend after 60 s. New-device sign-in sends an email with "This wasn't me".
- **BR-SE-03** Adding a recipient requires a code from the customer's phone (SCA) on web and app.
- **BR-RC-09** Recipient name match under 60% blocks saving the recipient; 60–84% shows "name doesn't match" with confirm-and-reason only where the corridor allows (M18; see BR-RC-03).

### 16.6 Pricing display
- **BR-FX-11** Mockup S07 copy "Customer rate = mid × (1 − (margins)/10,000)" is **not** the formula. The engine uses BR-FX-01 (reproduces the deck example: 1994 − 2000 × 90/10,000 = 1976). Fix the S07 help text (CF-20).
- **BR-FX-12** Corridor circuit breaker default **200 bps move in 5 minutes** (`limits.circuit_breaker_bps`), replacing the 150 bps placeholder.
