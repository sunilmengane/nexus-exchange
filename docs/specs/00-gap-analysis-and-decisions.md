# 00 — Gap Analysis, Source Conflicts and Design Decisions

> Read this before anything else. It records what the source documents say, where they disagree, what we decided (and why), and what is still open. Every other spec file follows the decisions here. Open items are tracked with IDs (`OQ-xx`) in [21-open-questions.md](21-open-questions.md).

## 1. Sources and precedence

| # | Source | Date | Weight |
|---|--------|------|--------|
| S1 | Final client deck `presentation/Nexus_Exchange_Client_Deck_Final_OnPoint_Nexus.pptx` (14 slides) | 21 Nov 2026 | **Highest.** Agreed scope shown to the client |
| S2 | Commercial proposal v2.0 (`proposal/…html/.pdf`) | 25 Nov 2026 | Same as S1 (aligned to the deck) |
| S3 | Technical overview deck (FX mechanics, transfer flow) | 20 Nov 2026 | Authoritative for pricing/FX mechanics |
| S4 | Research workbooks (provider comparison, monthly cost estimate, deep dive) | 17–20 Nov 2026 | Provider choices, unit costs, licensing facts |
| S5 | Module breakdown doc (64 modules, IDs C/T/S/P) | 18 Nov 2026 | Module baseline; IDs reused here |
| S6 | Scope gap review ("open questions before the proposal") | 18 Nov 2026 | Defaults for edge cases, ops, NFRs |
| S7 | Project brief (topic) | 17 Nov 2026 | Original intent |

**Rule:** where sources conflict, S1/S2 win, then S3, then S6/S5, then S7. Conflicts are listed in §3.

## 2. What is fixed (do not re-open during build)

1. **Product:** one multi-tenant, white-label remittance SaaS. Four surfaces on one backend/one API: Customer app (web + iOS + Android), Tenant console (web), Super admin console (web), Platform core.
2. **Tenant model:** tenants sell under their own brand **as agents** of the platform owner ("the Client", David / Nexus Exchange). Each tenant has its own **sub-ledger**. Each tenant only ever sees its own customers.
3. **Corridor:** UK and EU senders → Africa, **Nigeria first** (GBP/EUR → NGN), designed for **both directions** and multi-currency. Engine must be multi-corridor from day one.
4. **Send flow (5 steps):** Select contact → Select country → Select currency (live rate, **15-minute lock**) → Select bank (supported list) → Enter account (**name checked** before confirm).
5. **Pay-in:** Open Banking (primary), card, in-app wallet.
6. **Company onboarding:** business sign-up, KYB, document upload, users and roles.
7. **Document management:** upload, verification/approval workflow, versions, access control.
8. **Pricing:** two-layer margin. Client sets base FX margin + fee per corridor and a **floor and cap** for the tenant margin; tenant adds its own margin within those limits. Customer sees **one rate and one fee**; the split is visible only in consoles.
9. **Revenue streams (Client):** FX margin, fee share, tenant subscriptions, usage charges, setup fees.
10. **FX booking:** currency is bought **only after customer funds clear**. Money late after lock expiry → **new quote or full refund**.
11. **Infrastructure (v2.0, changed 26 Nov):** code on **GitHub**, apps and API on **Vercel** (functions in London `lhr1`), data on **Supabase** (Postgres, Auth, Storage, Realtime in London eu-west-2), all in **Client-owned** accounts. Two hosted environments, **staging** and **production**, plus a preview per PR. *Supersedes the deck/proposal's AWS EKS/RDS design and Dev/UAT/Prod accounts: needs David's agreement (CF-15, OQ-35).* See [08](08-architecture.md), [15](15-deployment-and-environments.md), [24](24-guardrails.md).
12. **Timeline:** 4 months. **Web platform (3 interfaces + full backend) accepted in UAT end of month 2**; mobile app live in stores end of month 4. Warranty 3 months.
13. **Providers sit behind swappable connectors.** Recommended set (S1 slide 7): AZA Finance + Flutterwave + Paystack (payouts, NIP name check via Paystack), Airwallex (FX), Modulr (safeguarding/accounts, later ClearBank), TrueLayer (UK) / Yapily (EU) Open Banking, Trust Payments / Checkout.com (cards), Sumsub + Dojah (KYC/KYB), Companies House + Kyckr (KYB registries), ComplyAdvantage / OpenSanctions (AML), Twilio / Termii / SES (messaging), Open Exchange Rates (display rates), Documenso (e-sign), Freshdesk (help desk).
14. **OAP** in the original brief was a typo — dropped.

## 3. Conflicts between sources and how the specs resolve them

| ID | Conflict | Sources | Resolution in these specs | Open? |
|----|----------|---------|---------------------------|-------|
| CF-01 | **Licence model.** S6 assumed Client holds an FCA **EMI** + **CBN IMTO** licence. S1/S2 say: launch as an **agent of a licensed partner (Modulr)**, apply for own FCA licence in parallel; "Nigerian IMTO licence not needed" (payout via CBN-licensed IMTO partner). | S1 s8, S6 A2 | Build a **regulatory-principal abstraction**: every transfer, wallet and customer contract records the `principal_entity` (initially Modulr / partner; later Client's own licence). All T&Cs, receipts and disclosures read the principal from config. | **OQ-01** — confirm with Client's compliance adviser |
| CF-02 | **Tenants as "agents of the Client" while the Client is itself an agent.** Under UK PSRs an agent cannot appoint its own agents (no sub-agency). Tenants would need to be registered as agents/distributors **of the principal (Modulr)** directly, or act as introducers/marketing partners only until the Client has its own licence. | Derived | Model tenant regulatory status as an enum: `INTRODUCER`, `AGENT_OF_PRINCIPAL`, `DISTRIBUTOR`. Go-live of a tenant is blocked until its status and registration reference are recorded (S4 checklist). | **OQ-02** — legal |
| CF-03 | **Wallet (e-money).** An e-money wallet needs an EMI (own, or principal's with distributor status). Under an agent-of-PI model the wallet may not be allowed. | S1, S6 | Wallet built in P1 behind feature flag `wallet.enabled` (platform + tenant level). Launch default **ON only if principal confirms e-money distribution**; otherwise transfers pay-in by Open Banking/card only. | **OQ-03** |
| CF-04 | **Direction.** S1: "Nigeria first, **both directions**". S6: Nigeria → UK later because CBN restricts outbound (IMTOs are inbound-only; outbound goes via banks). | S1 s2/s8, S4 Licensing | Engine and data model are bidirectional (`corridor.direction`). **UK/EU → NG is the launch flow.** NG → UK/EU is built as a corridor config using AZA collections + Modulr UK payout, released behind flag `corridor.NG-GB` when partner contract confirms it. | **OQ-04** |
| CF-05 | **EU senders.** FCA permissions do not passport into the EU post-Brexit. EU senders need an EU-licensed principal (e.g. Modulr NL entity) or a separate partner. | S1 "UK, EU → Africa", S5 R2 | Customer `residence_country` drives the principal and pay-in rail (TrueLayer UK / Yapily EU). EU onboarding behind flag `region.EU` until principal coverage is confirmed. EUR supported in the data model from day one. | **OQ-05** |
| CF-06 | **White-label mobile.** S6 A3: one shared app themed after login. S1 slide 3: super admin can switch on "**white-label mobile apps**" per tenant. | S1 s3, S6 A3 | One React Native (Expo) codebase. **Default:** one shared store app; tenant resolved by invite link, tenant code or email domain at first launch, then themed. **Premium feature:** per-tenant branded build via EAS build profiles (`tenant.features.whiteLabelApp`). Store accounts and listings for branded apps are per-tenant cost. | **OQ-06** pricing of branded apps |
| CF-07 | **Custom domains.** S6 A3: no custom domains. S1 slide 3: "custom domain" is a per-tenant feature. | S1 s3, S6 | Sub-domain `{tenant}.{platformDomain}` always. Custom domain supported as plan feature (v2.0: Vercel Domains API, automatic certificate, DNS CNAME verification). | No (decided by deck) |
| CF-08 | **Who reviews KYC/AML.** S6 B1: Client compliance reviews everything; tenants see status only. S1 slide 4: tenant console "Compliance in one place: review ID documents, held transfers and sanctions matches". | S1 s4, S6 | **Two-tier compliance**: tenant compliance staff do **first-line review** (permission `compliance.review`, granted per tenant by super admin); final decisions on sanctions true-matches, high-risk, SAR and exits are **reserved to the Client's MLRO** (`compliance.mlro`). Tenants never see SAR existence (tipping off). Super admin can switch a tenant to "status only" mode. | **OQ-07** confirm |
| CF-09 | **Production environments.** *(v2.0: superseded by CF-15/CF-17 — Vercel + Supabase, staging + prod)* Brief: two prods — "ours" and "client's own infrastructure". S1/S2/S6: Dev, UAT, Prod **all on Client's AWS**; no OnPoint prod. | S7 vs S1 | Build for **Client's AWS only** in this contract. Keep everything portable (Terraform modules + Helm charts + no AWS-proprietary app code beyond S3/KMS/SES adapters) so a **single-tenant install on another infrastructure** is possible later. | **OQ-08** (confirm "client production" = David's AWS) |
| CF-10 | **Timeline vs scope.** 64 modules; S6 estimated 7–9 months for web. S1/S2 commit to **web in UAT at end of month 2, mobile in stores end of month 4**. | S1 s12, S6 A7 | [20-build-plan.md](20-build-plan.md) defines a **Must-for-M2** cut (MVP slice) and a **by-M3** completion list; every story carries a priority `M2` / `M3` / `Post` tag. Anything tagged `Post` is not in the fixed price unless agreed. **Flag this risk to Sunil before kickoff.** | **OQ-09** confirm MVP cut with Client |
| CF-11 | **Complaints deadline.** S5 T10 cites "8 weeks FCA DISP". For **payment services** complaints, DISP 1.6.2A applies: final response within **15 business days** (up to **35** in exceptional cases with a holding reply). | S5 vs regulation | Complaints module uses **15/35 business days** for payment-service complaints, 8 weeks for others; configurable per complaint type. | Confirm with adviser |
| CF-12 | **Card fee / surcharging.** S1 slide 10: "a card payment instead of bank adds about £4.15". UK law bans surcharges on **consumer** card payments. | S1 s10 | Pricing engine supports per-pay-in-method pricing, but **consumer card surcharge is disabled by a hard rule** (`pricing.cardSurcharge.consumer = false`). Card cost is absorbed in the general fee/margin or card is limited to business customers. | **OQ-10** adviser |
| CF-13 | **Fee layers.** S3: the £3 fee = £2 cost recovery + £1 Client fee share; tenant earns via margin. S1 slide 6: "Tenant share — within the cap you set". S6 A4: fees assumed two-layer. | S1, S3, S6 | Fee model supports **both** a Client base fee and an optional **tenant fee add-on** (within floor/cap). Default config replicates the deck: tenant earns via FX margin only, fee add-on = 0. | No |
| CF-14 | **Licence costs/timelines.** S6 says FCA EMI and CBN IMTO 6–12 months; S1 says launch on partner licences in weeks. | S1 s8 | Live-money date is **independent from software delivery**. The software must run end-to-end on sandbox/mock providers; going live is a config switch per connector per environment. | No |

## 4. Gaps found (missing from all sources) and the spec that now covers them

### 4.1 Business / regulatory gaps (business-head view)

| ID | Gap | Why it matters | Covered in |
|----|-----|----------------|-----------|
| G-01 | **Agent disclosure.** Tenant sites/apps must disclose they act as agent of the licensed principal, with the principal's FCA reference. | FCA requirement; mis-disclosure = conduct breach | 14 §5, 06 §11 |
| G-02 | **Payer information on transfers** (UK Funds Transfer Regulation / MLR 2017): payer name, account/unique ID, address or DOB/ID for non-UK transfers; payee name and account. | Transfers rejected by partners or regulator findings | 06 §8, 09 `transfer_party_snapshot` |
| G-03 | **Third-party funding.** Pay-in must come from an account/card in the sender's own name. | Core AML control; OB returns payer name | 06 §8 (BR-PI-04, BR-TR-14) |
| G-04 | **Strong Customer Authentication** for payment initiation, wallet spend, adding a recipient, and changing security details. | PSRs/SCA RTS | 13 §3 |
| G-05 | **Consumer Duty** — fair value, clear total cost before payment, vulnerable-customer flag, outcomes monitoring. | FCA Consumer Duty | 06 §2.7, 18 |
| G-06 | **FCA safeguarding (CASS 15, from 7 May 2026)**: daily reconciliation, monthly safeguarding return, resolution pack. | Mandatory for principal; Client needs data | 10, 18 |
| G-07 | **Nigerian rules:** naira-only payout; > USD 200 equivalent must go to a **bank account** (no cash/mobile); NFEM-aligned executable rate; settlement via authorised dealer bank. | Payout rejection / CBN breach | 06 §9 |
| G-08 | **UK Sanctions List** (replaced OFSI Consolidated List on 28 Jan 2026) + UN + EU + US OFAC + Nigeria lists must be screened. | Sanctions breach is strict liability | 06 §7 |
| G-09 | **Cross-tenant identity.** One person can register with several tenants to split transfers under limits (structuring). | AML | 06 §6.1 (BR-KYC-01/09), 09 `person_identity` |
| G-10 | **Who bears losses** (chargebacks, fraud, FX moves, payout errors): Client or tenant. | Ledger postings and tenant statements | 06 §12, OQ-11 |
| G-11 | **Tenant float / prefunding** vs Client funding all payouts. | Treasury design | 10 §6, OQ-12 |
| G-12 | **Customer ownership on tenant exit** (customers, balances, data). | Contract + migration tooling | 14 §8, OQ-13 |
| G-13 | **VAT** on subscriptions/setup fees to tenants (SaaS is VAT-able; FX margin is exempt). | Invoices | 06 §13 |
| G-14 | **Vulnerable customers & accessibility** (WCAG 2.2 AA). | Consumer Duty | 16 |
| G-15 | **Marketing consent & PECR** for SMS/email campaigns. | ICO fines | 17 |
| G-16 | **Data subject rights vs AML retention** (erasure must become restriction for 5 years). | GDPR/NDPA conflict | 13 §7 |
| G-17 | **NDPA (Nigeria) cross-border transfer basis** for recipient data held in the UK. | Compliance | 13 §7 |
| G-18 | **Bank holidays / cut-offs** UK and Nigeria for delivery estimates. | Customer promise accuracy | 06 §5 |
| G-19 | **Pricing transparency**: one rate + one fee + recipient amount + delivery estimate + total cost shown before payment, and on receipt. | PSRs info requirements | 06 §2 |
| G-20 | **APP-fraud / scam warnings** and confirmation-of-payee style checks for NG (NIP name enquiry) and UK payouts (CoP) in reverse direction. | Scam losses | 06 §4 (BR-RC-03), BR-NG-06 |
| G-21 | **Support & demo plan** from brief §9: demo tenant, help centre, onboarding walkthroughs. | Contracted deliverable | 04-stories S-SUP, 15 §6 |

### 4.2 Functional gaps (BA view)

| ID | Gap | Covered in |
|----|-----|-----------|
| G-30 | Recipient data must be **snapshotted** on each transfer; editing a saved recipient must never alter past/in-flight transfers. | 09, 06 §4 |
| G-31 | Quote must be **snapshotted with all pricing inputs** (provider rate, margins, fee components, versions) so revenue split and disputes are reproducible. | 06 §2, 09 `quote` |
| G-32 | **Business maker-checker vs 15-minute lock** — approval often takes longer than the lock. Approval triggers a re-quote if lock expired. | 06 §3.4 |
| G-33 | **Wallet race conditions** (two devices spending the same balance). | 10 §4 |
| G-34 | **Webhook ordering / duplicates** from every provider. | 12 §1 |
| G-35 | **Unknown payout status** must never auto-retry (double-pay risk). | 07, 06 §3.3 (BR-TR-24) |
| G-36 | **Provider switch with in-flight transfers** — route is pinned per transfer. | 12 §5 |
| G-37 | **Pricing change with live quotes** — quotes honour their snapshot. | 06 §2.6 |
| G-38 | **Tenant suspension** — in-flight transfers complete; new ones blocked; customers see branded maintenance message. | 07 tenant SM |
| G-39 | **Account takeover pattern** (new device → new recipient → max send) → step-up + cooling-off. | 06 §7.6 |
| G-40 | **Document expiry** (ID expiry) → re-verification before next transfer. | 06 §6.1 (BR-KYC-04) |
| G-41 | **Customer closes account with wallet balance** → withdraw to verified own account first. | 06 §10 |
| G-42 | **Receiving money (request money / own account details)** requires virtual IBAN/sort code from the principal — dependency. | 04a C10, OQ-14 |
| G-43 | **Bulk payments (business)** — file validation, partial failures, single funding. | 04a C4 (Post-M3 default) |
| G-44 | **Statements** must reconcile to ledger (generated from ledger, not from transfer table). | 10 |
| G-45 | **Super admin impersonation** of tenant console must be read-only and audited. | 14 §6 |
| G-46 | **Plan limits** behaviour (soft vs hard). | 06 §13 |

### 4.3 Architecture gaps (solutions-architect view)

| ID | Gap | Decision |
|----|-----|----------|
| G-60 | No ledger design in any source. | Own double-entry ledger in PostgreSQL, immutable, minor units, per-tenant sub-ledgers. ADR-004 in [08](08-architecture.md). |
| G-61 | No workflow/orchestration choice. | Persisted state machines + transactional outbox + **pgmq/pg_cron/pg_net** jobs (v2.0). ADR-005. |
| G-62 | Isolation strategy. | Shared DB, `tenant_id` on every row, **PostgreSQL RLS** enforced by session variable. ADR-003. |
| G-63 | Identity provider. | **Supabase Auth** (v2.0) with tenant-scoped customer identities, Custom Access Token hook and branded Send Email/SMS hooks. ADR-006, OQ-38. |
| G-64 | Money representation. | `BIGINT` minor units + ISO-4217 currency; rates as `NUMERIC(24,12)`; never floats. ADR-007. |
| G-65 | Rate feed staleness & circuit breaker. | 06 §2.5. |
| G-66 | Idempotency across API and connectors. | `Idempotency-Key` on every POST that moves money; connector calls carry our deterministic external reference. |
| G-67 | Reconciliation pipeline. | 10 §7. |
| G-68 | Reporting store. | Read replica + nightly/real-time materialised views; no reporting queries on primary. |
| G-69 | Feature flags per platform/plan/tenant. | 14 §4. |
| G-70 | Mobile release & forced-upgrade. | 22. |

## 5. Risk register (top 12)

| # | Risk | Likelihood | Impact | Mitigation |
|---|------|-----------|--------|-----------|
| R-01 | 2-month web deadline for a full regulated backend | High | High | MVP cut (20), build against mocks, parallel workstreams, strict scope control |
| R-02 | Provider contracts/sandboxes late (AZA 4–8 wks, Modulr 6–10 wks, TrueLayer 4–8 wks, card "sales") | High | High | Mock connectors with realistic behaviour; contract tests; go-live per connector |
| R-03 | Regulatory structure (CF-01/02/03) changes wallet and tenant model | Medium | High | Principal abstraction; feature flags |
| R-04 | Card acquirer refuses remittance (MCC 4829) | High | Medium | Open Banking first; card behind flag |
| R-05 | NGN volatility within 15-min lock | Medium | Medium | Lock only after confirm; FX booked on funds clear; corridor circuit breaker; max lock exposure limit |
| R-06 | Double payout | Low | Very high | Unknown status never retried; unique payout reference; reconciliation |
| R-07 | Cross-tenant data leak | Low | Very high | RLS + automated isolation tests in CI |
| R-08 | Ledger imbalance | Low | Very high | DB constraints; balance invariant checks every run; daily trial balance |
| R-09 | Prefund exhaustion at payout partner | Medium | Medium | Low-balance alerts; queue payouts; multi-partner routing |
| R-10 | Account takeover / APP fraud | Medium | High | Passkeys/MFA, device binding, cooling-off on new recipients |
| R-11 | Scope creep from prototype (15 countries, mobile money, inbound) | High | Medium | Flags; corridors configured, not coded |
| R-12 | Single shared app store review rejection for multi-brand app | Medium | Medium | Clear app review notes; branded builds as fallback |

## 6. Decision log (decided in this pack — reversible, but default for Claude Code)

| ID | Decision | Rationale |
|----|----------|-----------|
| D-01 | TypeScript end-to-end: ~~NestJS~~ **Hono** API/worker (v2.0), Next.js web apps, Expo React Native mobile, pnpm + Turborepo monorepo | One language; shared types; deck/proposal already assume RN |
| D-02 | Modular monolith (one deployable API + one worker deployable), bounded-context modules with enforced boundaries | Speed for 4-month build; can split later |
| D-03 | PostgreSQL (**Supabase Postgres 17**, v2.0) is the system of record, incl. ledger and job queue (pgmq) | Fewer moving parts; transactional consistency |
| D-04 | ~~Redis (ElastiCache)~~ **No Redis at launch** (v2.0): Postgres for idempotency, rate cache, rate buckets; Upstash optional later behind `CachePort` | Fewer services on serverless |
| D-05 | Two Next.js web apps: `customer-web` (tenant-branded, host-resolved) and `console` (tenant console + super admin console, role-scoped) | Shared design system, fewer apps to secure |
| D-06 | OpenAPI-first contract; generated typed client used by web and mobile | Web/mobile parity |
| D-07 | Every external provider behind a connector interface with a **mock** implementation that is the default in Dev/CI | Build without contracts |
| D-08 | All money amounts integer minor units; ledger is the only source of balances | Correctness |
| D-09 | Quote lock 15 min (configurable per corridor/pay-in method, max 30) | Deck |
| D-10 | Unpaid transfer expires after 24 h (configurable) | S6 B3 |
| D-11 | Launch language English; i18n framework in place (ICU messages) | S6 B5 |
| D-12 | Times stored UTC; displayed in user TZ; business-day calendars for GB and NG | |

## 7. v2.0 review (26 Nov 2026): stack change and finalized mockups

### 7.1 New sources
| # | Source | Date | Weight |
|---|--------|------|--------|
| S8 | Sunil's decision: Claude Code + GitHub + Vercel + Supabase, staging + production | 26 Nov 2026 | **Highest for engineering**; client-facing effects need David's agreement |
| S9 | Finalized mockups (71 screens: M01–M28, W01–W08, B01–B05, T01–T15, S01–S15) + change log | 25–26 Nov 2026 | **Visual and behavioural baseline** (answers OQ-31). Where a mockup contradicts law or the deck's economics, the spec wins and the mockup copy is fixed (23 §0.5) |
| S10 | Review pack (kickoff decisions, M2 tags) | 26 Nov 2026 | Process input |

### 7.2 Conflicts found and resolutions
| ID | Conflict | Resolution in v2.0 | Open? |
|----|----------|--------------------|-------|
| CF-15 | **Stack vs deck/proposal.** Deck and proposal promise the Client's own AWS (EKS, RDS, CloudFront, Dev/UAT/Prod accounts, ~£950/month). Sunil chose Vercel + Supabase with staging + prod. | Build on Vercel + Supabase in **Client-owned** accounts; staging doubles as UAT; new run-cost estimate. Domain design unchanged. | **OQ-35** David must agree |
| CF-16 | **Fixed egress IPs.** Deck promised fixed IPs to partners; Vercel functions have none by default. | Static-IP egress proxy or Vercel Secure Compute (ADR-015); only for providers that allow-list. | **OQ-36** |
| CF-17 | **"Client production on own infrastructure"** (brief) vs managed Vercel/Supabase. | Recommend dropping it from this contract (deck already did). Portability rules kept: self-hosted Supabase + Node containers possible later (08 §10). | OQ-08 (updated) |
| CF-18 | **T01 finance shows a "Card surcharge" income line (7.3%)**, illegal for consumer cards and contrary to CF-12; also "wallet and conversion fees on top-ups" while M22 says top-ups are free. | Remove both lines (BR-PI-07). | Mockup fix |
| CF-19 | **Stripe listed as card provider (S15)**; research says Stripe restricts money transmission (MCC 4829). | Adapter stays generic `card-acquirer`; default Trust Payments / Checkout.com unless Stripe approves in writing. | **OQ-39** |
| CF-20 | **S07 formula text and breaker.** S07 says "mid × (1 − margins/10,000)" (does not reproduce the deck) and a 2% breaker; spec said 150 bps. | Engine uses BR-FX-01; fix copy; breaker is a setting, default 200 bps (BR-FX-12). | No |
| CF-21 | **Safeguarding bank.** M21/S15 show Barclays; deck says partner principal (Modulr). | Bank feed adapter generic; Modulr default; Barclays only if Client holds own account. | OQ-01/OQ-19 |
| CF-22 | **Mobile-wallet payouts switched On (S14)** vs bank-only launch and CBN bank-account rule above $200. | Built behind `payout.mwallet`, **default Off** in prod. | **OQ-40** |
| CF-23 | **Limits disagree.** S14: Tier 1 £1,000/month, Tier 2 £15,000, min £2, max £25,000. M11: min £10. M22/W05: wallet cap £10,000 at Tier 1 (above the monthly send limit). Change log: business £60,000/month. v1 spec: other values. | S14 values become seed defaults ([25](25-platform-settings-catalogue.md), 06 §6.1); all still MLRO placeholders. | **OQ-27, OQ-45, OQ-47** |
| CF-24 | **Retention.** S14 locks 6 years; B05/T12/chat copy says 5 years. | One setting `comp.retain` (default 6, minimum 5); copy renders the setting (BR-DR-01). | No |
| CF-25 | **Sessions.** Mockups: app 5 min, web 15 min, staff 15 min. v1 spec: 10 min web. | Adopt mockup values as settings (BR-SE-01). | No |
| CF-26 | **T01 commercial model.** T01b shows the tenant earning "transfer fees £2.40/transfer" and paying "Nexus plan and transfer fees £0.60/transfer". Deck: fee £3 = £2 cost + £1 Client fee share, tenant earns FX margin only (CF-13). | Pricing engine already supports a tenant fee add-on; **launch configuration must be chosen**. Default stays the deck model. | **OQ-43** |
| CF-27 | **Settlement cadence.** T01b: weekly payout every Monday; spec: monthly NET statement (OQ-15). | Statement engine supports weekly or monthly; default monthly until answered. | OQ-15 |
| CF-28 | **New scope in the mockups** not in the deck/proposal: AI support assistant, money requests (was Post), rate alerts, webhooks to tenants (was Post), tenant sandbox, Xero export, Mixpanel, business document library with per-member access, console help-centre editor with search insights, live chat. | All built behind settings/flags; tagged M3 or Post; **needs a scope decision** (fixed price impact). | **OQ-37** |
| CF-29 | **Per-tenant customer identities on Supabase Auth.** One email per Supabase project, but the same email may be a separate customer at two tenants (M02). | Alias auth emails + BFF login + Send Email/SMS hooks (08 §9). | **OQ-38** (ADR review W1) |
| CF-30 | **Per-tenant KMS keys** (v1 spec) are not native in Supabase. | App-level envelope encryption with per-tenant data keys (ADR-016). | **OQ-42** |
| CF-31 | **Malware scanning** (ClamAV container in v1) has no place on serverless. | Hosted scan API behind a port; self-hosted ClamAV as fallback. | **OQ-41** |
| CF-32 | **Mockup refs use old epic numbers** (C13 notifications, C14 help/chat). | Spec ids authoritative; 23 §0 maps every screen. | No |

### 7.3 Decisions added in v2.0 (default for Claude Code)
| ID | Decision | Rationale |
|----|----------|-----------|
| D-13 | Hono API on Vercel Node functions in `lhr1`; Next.js apps on Vercel; no NestJS | Fast cold start, small surface, portable (ADR-013) |
| D-14 | Supabase Postgres + RLS via transaction-local `app.tenant_id`; API connects through the transaction pooler as `app_user` | Pooler-safe isolation (ADR-003) |
| D-15 | Browser and mobile never query tables; Data API off for app schemas; Realtime Broadcast for live updates | One place for rules, audit, idempotency (ADR-014) |
| D-16 | Jobs: outbox → pgmq, pg_net poke + Vercel Cron safety net, pg_cron for schedules | No long-running worker on serverless (ADR-005) |
| D-17 | Connector secrets in Supabase Vault; platform secrets in Vercel Sensitive env vars | Rotation from S15 without deploys (ADR-017) |
| D-18 | Environments: local (Supabase CLI) → preview per PR (Vercel + Supabase Branching, mocks) → staging (= UAT, sandboxes, fake data) → production | Sunil's two-environment choice with per-PR safety |
| D-19 | Releases weekly from tags; promote the staging-tested commit; Vercel Instant Rollback; migrations expand/contract | Guardrails [24](24-guardrails.md) |
| D-20 | Platform settings catalogue from S14 is the seed for all switches and limits; platform Off overrides tenant On | Single source of values ([25](25-platform-settings-catalogue.md)) |
| D-21 | Two-person approval service shared by settings, KYB, integrations and refunds | One tested implementation (BR-AP-01) |
| D-22 | AI assistant behind `modules.assistant`, server-side Anthropic API, tools under customer RLS, PII masked; default model `claude-opus-5-5`, `claude-haiku-5-5` as cost option | Mockup scope with safety; Client chooses (OQ-37) |
| D-23 | Mobile-wallet payouts, money requests, tenant webhooks, rate alerts, assistant: **default Off in production** until their OQs are answered | Avoid shipping unapproved scope |

### 7.4 Risks added in v2.0
| # | Risk | Likelihood | Impact | Mitigation |
|---|------|-----------|--------|-----------|
| R-13 | David rejects the stack change (deck promised his own AWS) | Medium | High | Client-owned accounts, portability rules, cost comparison; decide in W1 (OQ-35) |
| R-14 | Serverless job timing (function limits, cold starts) delays money steps | Medium | Medium | pgmq visibility timeouts, chunked jobs, cron safety net, queue-age alerts, load test in W10 |
| R-15 | A provider needs fixed IPs and none exist yet | Medium | Medium | Egress proxy ready by W4 for sandboxes that need it (OQ-36) |
| R-16 | Claude Code produces large or rule-breaking PRs | Medium | High | Guardrails 24 (small PRs, CODEOWNERS, Claude-then-human review, deny list, required checks) |
| R-17 | Supabase plan limits (connections, Realtime, PITR retention) | Low | Medium | Size compute after load test; pooler; verify plan features before go-live |
| R-18 | AI assistant leaks data or tips off | Low | Very high | Tools under customer RLS, masker, eval gate, default Off (26 §6) |

### 7.5 Readiness verdict
The pack is **ready for W1 (scaffold, CI, environments, identity, tenancy, ledger)** on the defaults above. Before **W2 ends**, David must answer OQ-35 (stack and cost), OQ-36 (static IPs) and OQ-37 (new scope); before the money slices (W3–W5) the MLRO must confirm limits (OQ-27/45/47) and the card acquirer must be chosen (OQ-39).
