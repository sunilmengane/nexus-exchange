# 01 — Product Requirements Document (PRD)

## 1. Product summary

**Nexus Exchange** is a cloud-based, multi-tenant, white-label cross-border remittance platform. The platform owner (**the Client**, "Nexus Exchange", contact: David) runs the platform on its own AWS account. **Tenants** are businesses that sell remittance under their own brand as the Client's agents. **Customers** (individuals and businesses) belong to one tenant and send money from the **UK and EU to Africa, starting with Nigeria**, with the platform designed to run both directions and many corridors.

Regulated steps (holding funds, FX, payouts, identity checks, sanctions screening) are performed by **licensed partners** behind swappable connectors. The platform orchestrates, prices, records (double-entry ledger), controls compliance, and reports.

## 2. Goals and success metrics

| Goal | Metric | Target (first 6 months live) |
|------|--------|------------------------------|
| Fast, transparent send | Time from app open to confirmed transfer (returning customer) | < 60 s median |
| | Quote displayed | < 2 s p95 |
| Reliable delivery | Transfers delivered within promised window | ≥ 97% |
| | Payout success first attempt | ≥ 98% |
| Compliant by design | Transfers with complete payer/payee data | 100% |
| | Sanctions screening coverage (sender, recipient, transfer) | 100% |
| Profitable | Take rate and net revenue per transfer visible per tenant/corridor | Daily |
| Tenant scale | Time to launch a new tenant (config only, no code) | < 1 day after KYB approval |
| Platform quality | Availability | 99.9% monthly |
| | Ledger trial balance breaks | 0 unexplained |
| Adoption funnel | Sign-up → KYC passed → first transfer | Tracked per tenant |

## 3. Users (summary — detail in [02](02-personas-roles-permissions.md))

- **Individual customer** — sends to family/friends in Nigeria; mobile-first.
- **Business customer** — SME paying suppliers/staff in Africa; web-first; maker-checker.
- **Tenant staff** — admin, compliance, finance, support, operations of a tenant brand.
- **Client (super admin) staff** — owner, MLRO/compliance, finance/treasury, operations, support, platform admin.
- **OnPoint engineers** — third-line support (no access to production customer data by default).

## 4. Scope

### 4.1 Surfaces

| Surface | Platform | Users | Phase |
|---------|----------|-------|-------|
| Customer web app (+ public marketing page) | Web (responsive) | Individual and business customers | Web release (M2) |
| Tenant console | Web | Tenant staff | M2 |
| Super admin console | Web | Client staff | M2 |
| Platform core + one API | Backend | All | M2 |
| Customer mobile app | iOS + Android (React Native/Expo) | Individual and business customers | Mobile release (M3, end of month 4) |

### 4.2 Module baseline (IDs reused from the module breakdown)

**Customer (C):** C1 Public site · C2 Sign-up/sign-in · C3 KYC onboarding · C4 Business onboarding (KYB) · C5 Dashboard · C6 Recipients · C7 Send money · C8 Pay-in methods · C9 Wallet · C10 Receive / payment requests · C11 History & tracking · C12 Statements · C13 Profile, limits, security · C14 Notifications · C15 Help & support · C16 Mobile app.

**Tenant console (T):** T1 Overview · T2 Customers · T3 Transactions · T4 Compliance · T5 Pricing & rates · T6 Corridors · T7 Marketing · T8 Sub-ledger & funds · T9 Reports · T10 Support & complaints · T11 Team & roles · T12 Audit log · T13 Settings & branding · T14 Billing & commercial statement.

**Super admin (S):** S1 Executive/revenue dashboard · S2 Revenue & commission · S3 Tenant management · S4 Tenant onboarding & agent due diligence · S5 Plans, subscriptions & billing · S6 Pricing governance · S7 Corridors, currencies & providers · S8 Engagement analytics · S9 Compliance & MLRO oversight · S10 Treasury, safeguarding & settlement · S11 Regulatory reporting · S12 Platform support & announcements · S13 Staff, roles & audit · S14 Platform settings & content · S15 System health (from deck notes).

**Platform core (P):** P1 Identity & access · P2 Multi-tenancy & white-label · P3 Ledger · P4 Transfer orchestration · P5 Pricing & FX quote engine · P6 Payments (pay-in) · P7 Wallet · P8 Compliance engine · P9 KYC/KYB service · P10 Document management · P11 Integrations/connectors · P12 Notifications · P13 Reconciliation & settlement · P14 Reporting & analytics · P15 Billing & metering · P16 Audit log · P17 Security & data protection · P18 Content & localisation · P19 DevOps & observability · P20 Public API & webhooks (Post).

### 4.3 In scope for the fixed price (summary)
- Everything in S1/S2 slide 2 "What we are building" and "Also in scope".
- Launch corridor **GB → NG (GBP → NGN), bank payout**; EUR → NGN configurable; data model supports any corridor.
- Pay-in: Open Banking (TrueLayer UK; Yapily EU connector), card (one acquirer connector), wallet.
- One connector per provider category at launch + mock for each; second payout connector (Paystack for NIP + payout, AZA/Flutterwave as alternative) as listed in [12](12-integrations.md).
- Staging and Production on Client-owned Vercel + Supabase (London), preview per PR; CI/CD; observability; backups (v2.0, CF-15).
- Demo tenant with mock providers (support & demo plan).

### 4.4 Explicitly out of scope / later (`Post`)
- Public partner API & outbound webhooks for tenants (P20).
- Bulk payments by file for businesses (C4 sub-feature) — `Post` unless OQ-09 moves it in.
- Mobile-money payouts; cash pickup.
- Advanced marketing automation (segments, scheduled campaigns) beyond promo codes & referral basics.
- Cohort analytics (S8 advanced).
- Dedicated database per tenant; tenant-owned provider contracts.
- Live chat build (embed third-party widget only).
- Multi-language content (framework ready, English only).
- Own regulatory filings (platform provides data exports; Client files).

## 5. Core journeys (narrative)

1. **Customer onboarding:** lands on tenant-branded site → signs up (email/phone + OTP) → KYC wizard (personal details, address, purpose/source of funds, ID doc, liveness) → result (auto-approve / pending review / rejected) → limits by tier.
2. **Send money (5 steps):** select or add contact → country → currency + amount (live rate, fee, recipient gets, delivery estimate; 15-min lock on confirm) → bank from supported list → account number + name check → review → pay (Open Banking / card / wallet) → SCA → tracking.
3. **Transfer processing:** funds received → compliance checks (screening, rules) → FX booked → payout via partner → delivered → notifications at each step; holds/failures routed to queues.
4. **Business onboarding:** business sign-up → company search (registry) → company details, directors, UBOs ≥ 25% (each KYC'd) → documents → expected activity → review → users and roles (owner, maker, approver, viewer).
5. **Tenant lifecycle:** super admin creates tenant → KYB of tenant + agent registration reference → plan & pricing → branding & sub-domain → go-live checklist → live → (suspend / offboard).
6. **Revenue:** every transfer posts Client FX margin, Client fee share, tenant margin, provider costs to ledger → tenant statement monthly → subscription/usage/setup invoices → super admin revenue dashboard.

## 6. Release plan (summary — detail in [20](20-build-plan.md))

| Milestone | When | Content |
|-----------|------|---------|
| M1 | Day 0 | Kickoff; GitHub/Vercel/Supabase org access; provider shortlist; repo skeleton |
| **M2** | End of month 2 | Web platform (customer web, tenant console, super admin console) + full backend accepted in **UAT** with mock + available sandbox connectors |
| **M3** | End of month 4 | Mobile app live in App Store & Google Play; Prod live (live money subject to licences/contracts) |
| M4 | After M3 | Final acceptance; code + docs handover |
| Warranty | 3 months after rollout | Defect fixes |

## 7. Constraints and assumptions
- Regulatory points are working understanding, confirmed by the Client's compliance adviser.
- Provider choice and contracts are the Client's; prices "quote only" until quoted.
- Screens from the prototype are directional; final design in the design sprint, in each tenant's brand.
- English only at launch.
- All data in Supabase London (eu-west-2); functions in Vercel `lhr1`.

## 8. Glossary

| Term | Meaning |
|------|---------|
| Client / Platform owner | Nexus Exchange (David). Super admin. Earns FX margin, fee share, tenant fees |
| Principal | The licensed entity under whose licence the regulated activity is performed (initially partner, e.g. Modulr; later the Client) |
| Tenant | A business selling under its own brand as agent/distributor/introducer; has sub-ledger |
| Customer | Individual or business sending/receiving money, belongs to one tenant |
| Recipient / Beneficiary / Contact | Person or business receiving funds |
| Corridor | Source country+currency → destination country+currency+payout method (e.g. GB-GBP → NG-NGN-BANK) |
| Mid-market rate | Reference rate from rate feed |
| Provider rate | Executable rate from FX provider |
| Client margin | Client's FX margin (bps), set per corridor |
| Tenant margin | Tenant's FX margin (bps), within Client floor/cap |
| Customer rate | Rate shown to customer = provider rate − client margin − tenant margin |
| Fee | Flat/percentage transfer fee shown separately |
| All-in cost | FX margin (vs mid) + fee; must be shown before payment |
| Quote | Priced offer with snapshot of inputs; locked 15 min on confirm |
| Pay-in | Collection of the customer's funds (OB, card, wallet, bank transfer) |
| Payout | Delivery to recipient via payout partner |
| NIP name enquiry | Nigerian Inter-bank account name lookup |
| Sub-ledger | Ledger accounts scoped to one tenant |
| Safeguarding | Segregation of customer funds at a safeguarding bank/account |
| MLRO | Money Laundering Reporting Officer (Client) |
| SAR / STR | Suspicious Activity Report (UK, NCA) / Suspicious Transaction Report (Nigeria, NFIU) |
| KYC / KYB | Know Your Customer / Business |
| UBO | Ultimate Beneficial Owner (≥ 25%) |
| PEP | Politically Exposed Person |
| SCA | Strong Customer Authentication |
| Maker-checker | Two-person control: one creates, a different one approves |
