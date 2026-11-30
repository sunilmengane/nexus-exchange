# 21 — Open Questions and Decision Register

Each item has a **default** that the build follows until answered, so development is never blocked. Owner: **C** = Client (David), **CA** = Client's compliance adviser/legal, **S** = Sunil/OnPoint. "Needed by" = sprint week in [20](20-build-plan.md).

| ID | Question | Default used in specs | Impact if different | Owner | Needed by |
|----|----------|----------------------|--------------------|-------|-----------|
| OQ-01 | Which entity is the regulatory principal at launch (Modulr agent route? other)? Is the Client applying for own API/EMI licence, and when? | Principal = partner (configurable `principal_entity`); switch later | Disclosures, contracts, safeguarding accounts | C/CA | W2 |
| OQ-02 | Legal status of tenants under that principal: introducer, agent of principal, or distributor? (No sub-agency under PSRs) | `regulatory_status` per tenant; go-live requires reference | Tenant onboarding, what tenants may do (e.g. first-line KYC) | CA | W2 |
| OQ-03 | Is an e-money wallet permitted at launch (principal must allow e-money distribution)? | Wallet built, flag off in Prod until confirmed | Wallet go-live | C/CA | W2 |
| OQ-04 | NG → UK/EU direction at launch or later? Which partner collects in NG (AZA)? | Built as config; flag off | AZA adapter priority, NG KYC (BVN/NIN) | C | W5 |
| OQ-05 | EU senders at launch? Under which EU-licensed principal? | `region.EU` off; EUR in model | Yapily adapter priority | C/CA | W5 |
| OQ-06 | Branded per-tenant mobile apps: offered? priced as add-on? Who owns store accounts? | Shared app; branded builds as plan feature (pipeline ready, store work per tenant extra) | Phase-2 cost | C/S | W9 |
| OQ-07 | May tenant staff do first-line KYC/hold review, or status-only? | FIRST_LINE mode, sanctions true-match & SAR reserved to MLRO | Tenant console compliance scope | CA | W5 |
| OQ-08 | "Client production on their own infrastructure" (brief): drop from this contract? *(v2.0: stack is now Vercel + Supabase, CF-17)* | Dropped; portability kept (self-hosted Supabase + Node containers later, separate quote) | Extra environment work | C | W1 |
| OQ-09 | Confirm M2 MVP cut (which `M2` stories) and that `Post` items are excluded from fixed price | As tagged in 04a–04d | Timeline/cost | C/S | W0 |
| OQ-10 | Card pricing given UK consumer surcharge ban; credit cards allowed? | No consumer surcharge; debit only for consumers | Unit economics | C/CA | W5 |
| OQ-11 | Loss allocation (chargebacks, fraud, customer-fault errors) between Client and tenant | Tenant bears chargeback/fraud on its customers; Client bears FX & platform errors | Ledger postings, statements | C | W6 |
| OQ-12 | Do tenants prefund a float, or does the Client fund all payouts? | Client funds all payouts | Treasury design | C | W6 |
| OQ-13 | Who owns customers on tenant exit; migration vs refund | Customers stay with Client (house tenant) with consent, else refund | Offboarding tooling | C/CA | W9 |
| OQ-14 | Virtual accounts / own account details for customers (receive, bank-transfer pay-in) from principal? | Not at M2 (`Post`) | C10, C8-03 | C | W9 |
| OQ-15 | Commission settlement NET or GROSS; payment frequency | NET monthly | Statements | C | W7 |
| OQ-16 | Late-funds tolerance (honour original quote if within X bps) | 25 bps | Requote frequency, Client FX risk | C | W5 |
| OQ-17 | Fee refund on customer-initiated cancellation after FX booked; and on customer-fault payout failure | Fee refunded; FX difference borne by customer | Refund amounts | C | W5 |
| OQ-18 | VAT treatment of subscriptions/usage/setup fees (Client's VAT status) | 20% standard rate on tenant invoices | Invoices | C (accountant) | W7 |
| OQ-19 | Safeguarding scope: when do funds stop being "relevant funds" (at FX provider / payout partner)? Safeguarding account structure | Funds safeguarded until payout completion; recon includes all customer-fund liabilities | Recon & returns | CA | W7 |
| OQ-20 | Final provider selection and contract status per category | Research recommendations ([12](12-integrations.md) §3) | Adapters to build | C | W1 |
| OQ-21 | Treasury mechanics: how GBP reaches Airwallex and how NGN reaches payout partner (or does AZA do FX+payout in one?) | Separate FX and payout providers with prefund | FX/payout adapters, recon | C/providers | W4 |
| OQ-22 | NDPA obligations (NDPC registration, DPO, cross-border transfer instrument) | Documented in privacy notice; Client registers | Legal | CA | W8 |
| OQ-23 | Data controller roles: Client vs tenant (controller/joint/processor) | Client controller; tenant joint controller for marketing only | Privacy notices, DSAR handling | CA | W6 |
| OQ-24 | SMS sender IDs per tenant (UK alphanumeric; NG registration) | Tenant brand where possible, fallback numeric | Messaging setup | C | W7 |
| OQ-25 | Platform domain name(s) and email sending domains | `nexusx.app` placeholder | DNS/Postmark/Vercel domains | C | W1 |
| OQ-26 | Cross-region DR copy acceptable? *(v2.0)* | No second region; PITR + nightly off-platform encrypted dump in a Client-owned UK bucket (15 §8) | DR posture | C | W9 |
| OQ-27 | KYC tier limits, rule thresholds, risk model weights | Placeholders in [06](06-business-rules.md) | Compliance behaviour | MLRO | W6 |
| OQ-28 | Real pricing: client margin, fees, tenant floor/cap per corridor; plans & prices | Deck examples (50 bps, £3 fee, cap 100 bps; £1,500/month, £2,000 setup) | Config only | C | W7 |
| OQ-29 | Help desk: Freshdesk or built-in only | Built-in + optional Freshdesk sync | T10 | C | W6 |
| OQ-30 | Maintenance after warranty under Model 1 (proposal gap) | Not in build scope | Commercial | S | Before signing |
| OQ-31 | ~~Design baseline~~ **Answered 26 Nov:** the finalized mockups (71 screens) are the baseline; copy fixes in 23 §0.5. House-tenant brand still needed | Mockups | UI | C/S | Closed |
| OQ-32 | Transfer purpose list and document thresholds for business transfers | BR-TR-02 defaults | KYC/UX | MLRO | W5 |
| OQ-33 | Recipient SMS notification on delivery (consent & cost) | Off by default | Messaging cost | C | W7 |
| OQ-34 | Business customers in M2 or shortly after? (module doc OQ) | M2 (C4 in scope per deck) | Effort ~15–20% of customer side | C | W0 |

### v2.0 additions (26 Nov 2026)
**Priority: A = needed before W2 ends; B = before the money slices (W3–W5); C = before go-live.**

| ID | Pri | Question | Default used in specs | Impact if different | Owner | Needed by |
|----|-----|----------|----------------------|--------------------|-------|-----------|
| OQ-35 | A | Does David accept **Vercel + Supabase** (Client-owned accounts, London) instead of his own AWS with Dev/UAT/Prod, and the new run-cost estimate? | Yes; staging doubles as UAT | Back to AWS design (v1.0 08/15) = +2–3 weeks infra | C/S | W1 |
| OQ-36 | A | Which providers require **fixed source IPs**? Vercel Secure Compute (Enterprise cost) or our own egress proxy? | Egress proxy for those providers only | Cost and set-up time | C/S | W2 |
| OQ-37 | A | **New scope in the mockups**: AI assistant, money requests, rate alerts, tenant webhooks, tenant sandbox, Xero export, Mixpanel, business document library, live chat. In the fixed price, as M3, or a change request? | Built behind flags, M3/Post as tagged; default Off in prod | Timeline and price | C/S | W1 |
| OQ-38 | A | **Decided 30 Nov 2026 (Sunil): alias model, as 08 §9; built in C2-03 with a keyed hash (LOGIN_ALIAS_KEY).** Accept the **alias-email identity model** on Supabase Auth so one person can be a separate customer at two tenants? (Alternative: one global customer login across tenants) | Alias model (08 §9) | Auth design, sign-up UX | S (tech) / C (UX) | W1 |
| OQ-39 | B | **Card acquirer**: Stripe (as in S15) only with written approval for remittance; otherwise Trust Payments or Checkout.com? | Generic adapter; Trust Payments/Checkout.com | Card go-live | C | W4 |
| OQ-40 | B | **Mobile-wallet payouts** (Opay, Moniepoint) at launch? Principal and payout partner approval; CBN bank-account rule above $200 | Off in prod | Corridor config, limits | C/CA | W5 |
| OQ-41 | B | **Malware scanning** service (hosted API vendor) or a small self-hosted ClamAV service? | Hosted API behind a port | Vendor DPA | S | W4 |
| OQ-42 | B | **Field and document encryption keys**: AWS KMS (Client account, via Vercel OIDC) or a managed libsodium master key in Vercel env? | KMS if Client has an AWS account; else libsodium | Key management, per-tenant keys | S/C | W3 |
| OQ-43 | A | **Commercial model per T01b**: does the tenant earn a per-transfer fee (£2.40) and pay Nexus per transfer (£0.60), or the deck model (Client fee share, tenant earns margin)? | Deck model; engine supports both | Ledger templates P-xx revenue split, statements | C | W2 |
| OQ-44 | B | **Safeguarding bank**: Modulr (partner principal) or Barclays (own account, as in M21/S15)? | Modulr | Recon adapter, disclosures | C/CA | W4 |
| OQ-45 | B | Confirm **limits** from S14: Tier 1 £1,000/month, Tier 2 £15,000/month, min £2, max £25,000; wallet cap £10,000 at Tier 1 (above the send limit) | As listed, MLRO placeholders | Compliance behaviour | MLRO | W5 |
| OQ-46 | C | Business accounts: Ltd + LLP at launch; when do sole traders come? | Later (flag) | KYB flows | C | W7 |
| OQ-47 | B | Business tier limit £60,000/month (change log)? | £60,000 placeholder | Business limits | MLRO | W5 |
| OQ-48 | C | Live chat staffed hours (8am–10pm?) and who staffs it per tenant; assistant scope and model (Opus 5.5 default vs Haiku 5.5 cost option) | 08:00–22:00 UK; assistant Off in prod until eval passes | Support staffing, AI cost | C | W8 |
| OQ-49 | B | Wallet currencies GBP + EUR at launch (needs EUR principal coverage, OQ-05)? | GBP + EUR built; EUR behind `region.EU` | Wallet scope | C/CA | W5 |
| OQ-50 | C | SMS cost recharged to tenants at 4p/message (change log)? | Usage line in billing at cost + [CONFIG] | Billing | C | W7 |
| OQ-51 | C | Anthropic as a sub-processor for chat (privacy notice, DPA, data-retention terms) | Listed; assistant Off until confirmed | Legal | CA | W8 |
| OQ-52 | C | Vercel/Supabase plans (Pro vs Team/Enterprise) and who pays; PITR retention period | Supabase Team + PITR 7 days; Vercel Pro | Cost, SOC 2 evidence for the principal | C | W2 |

### Delivery planning questions (27 Nov 2026, for Sunil)
| ID | Pri | Question | Default used in the plan | Impact if different | Owner | Needed by |
|----|-----|----------|--------------------------|--------------------|-------|-----------|
| OQ-53 | A | **Team size and mix** for the build | 1 tech lead + 3 full-stack engineers with Claude Code, QA from W3, mobile engineer from W8, 0.5 BA, 0.25 designer ([27 §2](27-sprint-plan.md)) | Fewer people → apply scope-cut ladder at W4; M2 slips | S | W0 |
| OQ-54 | A | **Kickoff date** (W0) so weeks become calendar dates, and UK bank holidays in the window (Christmas/New Year) | W0 = first Monday after sign-off; no release in the Christmas week | Dates in 27 | S/C | W0 |
| OQ-55 | A | **Named people**: release managers and the two production approvers; CODEOWNERS for money/auth/migrations | OnPoint tech lead + Sunil; Client representative for money releases | Guardrails 24 can't be switched on without names | S | W1 |
| OQ-56 | B | **Client UAT testers** and their availability in W8 | 2 Client testers, 3 days in W8 | UAT duration | C | W6 |
| OQ-57 | B | **Backlog tool** | GitHub Projects loaded from [28](28-story-backlog.md) | Import format | S | W0 |
| OQ-58 | A | **Production approvals and secrets on GitHub Free** (ADR-021): private repos get no environment protection, so a production secret in GitHub is readable by any branch's workflow. Upgrade (GitHub Pro / Team org), or deploy production outside GitHub Actions? | No production secret in GitHub; staging only via repo secrets | Release flow (`release.yml`, ADR-019), W1 exit check 3 | Sunil | Before W1 row 17 |
| OQ-59 | C | **Transfer status labels: 07 §1.1 vs mockups.** 07 says "Sending to bank" / "Action needed"; the mockups (W01, W04, M17) show "Sending" / "Needs you". Which wording is final? | 07 §1.1 labels (the explicit table), mapped once in `packages/core` `customerStatusView` + i18n `transfer.status.*` | Copy only: change the i18n messages | Sunil / Client content owner | Before UAT (W8) |
| OQ-60 | B | **Raw transfer `status` in customer payloads.** 11 §5 `Transfer` carries `status` as well as `customerStatus`; sent to a customer, `ON_HOLD` / `FROZEN` would reveal a compliance hold in devtools (rule 12). Drop `status` from the customer channel? | Customer API returns `customerStatus` only (label, tone, needsCustomer, terminal); raw `status` stays on tenant/platform views | 11 §5 wording; contract generation in P19-02 | Sunil / MLRO | Before P19-02 |
| OQ-61 | B | **What non-MLRO tenant staff see for compliance outcomes.** Rule 12 forbids compliance reasons and SAR existence for non-MLRO users. Default in `packages/core` staff views: transfer `FROZEN` reads like `ON_HOLD` ("On hold"), `REJECTED` like `CANCELLED`; customer `FROZEN` like `RESTRICTED`, `CLOSED_BY_COMPLIANCE` like `CLOSED`. Is that right for first-line support, and what does the MLRO view add? | Defaults above | Copy and console filters only | MLRO / Sunil | Before T05 compliance screens |
| OQ-62 | C | **T04 limits: mockup vs 06 §6.1.** The T04 mockup shows a Tier 2 customer "This month £300 of £15,000" and "Last 365 days £14,280 of £60,000". 06 §6.1 has Tier 2 at £15,000 per **rolling 30 days** and **£100,000** per rolling 365 days (£60,000 is Tier 3's 30-day limit). Which is right? | 06 §6.1 and 25 (`kyc.tier2`): T04 shows "Last 30 days" and "Last 365 days" against the spec's limits (£15,000 / £100,000), still MLRO placeholders (OQ-27) | Limit labels and values on T04; nothing else, since limits come from settings | MLRO / C | W3 |
| OQ-63 | B | **Which code may use the app_platform pool (`withPlatform`)?** 08 §7 says "platform modules use role `app_platform`" but 08 §4 never says which modules are platform modules. | dependency-cruiser allows `@nexus/db/platform` only in `apps/api/src/http/platform/`, `apps/api/src/worker/` and modules `platform-settings`, `integrations`, `jobs`, `reconciliation`, `reporting`, `billing`, `audit`; everything else uses `withTenant` | One list in `.dependency-cruiser.cjs` | Tech lead | Before the first platform module (W2) |
| OQ-64 | C | **Two idempotency tables in 09.** 09 lists both `identity.idempotency_record` (pk key + user) and `jobs.idempotency_record` (pk tenant + key, 24 h expiry); 08 §5.4 names the jobs one. | One table, `jobs.idempotency_record` (P19-03). Keys are per tenant, and a key reused by another actor or route is refused (never replayed), which also covers the per-user intent of the identity version. Remove `identity.idempotency_record` from 09 | 09 only | Tech lead | Before 09's next revision |
| OQ-65 | B | **Account (login) state machine.** 07 has none for identity.user_account.status (INVITED / ACTIVE / DISABLED), but rule 3 needs one. | INVITED -> ACTIVE (first sign-in), ACTIVE -> DISABLED (deactivate: every session ends, P1-05), DISABLED -> ACTIVE (reactivate). No INVITED -> DISABLED: an unused invitation is revoked, not disabled (T11). Built in P1-05 (packages/core/state-machines/account.ts + DB guard). | 07, T11 | S | W2 |
| OQ-67 | C | **How `setting.changed` busts caches (BR-ST-03, P21-01).** The API runs as many short-lived Vercel instances; an outbox event cannot reach their in-memory caches. (Was OQ-65 in #73; renumbered after #76 reused OQ-65.) | Each instance caches all settings for 30 s (that alone meets "caches refresh within 30 s"); the change path (P21-03 / S14-08) writes `setting.changed` in the change transaction and calls `bust()` on its own instance. A worker consumer arrives only if something needs to react to the event | Faster-than-30 s propagation would need a shared cache (e.g. Realtime Broadcast or a version check), an ADR | Tech lead (decided by Sunil 30 Nov 2026) | P21-03 |

### Decisions already taken (for traceability)
Tenants are agents with sub-ledgers (18 Nov); two-layer pricing (18 Nov); ~~Dev/UAT/Prod on Client AWS (18 Nov)~~ superseded 26 Nov by Vercel + Supabase staging/prod (pending OQ-35); mockups adopted as baseline (26 Nov); OAP dropped (18 Nov); four-month plan, web M2, mobile month 4 (21/25 Nov); UK/EU → Africa, Nigeria first both directions (21 Nov); partner licences at launch, own FCA licence in parallel (21 Nov); per-tenant feature switches incl. custom domain and white-label app (21 Nov).
