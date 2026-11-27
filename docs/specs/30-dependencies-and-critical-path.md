# 30 — Dependencies, Critical Path and Decision Deadlines

> New in v2.0 planning (27 Nov 2026). Keep this file as the live blocker tracker: update it at stand-up. Week numbers refer to [27](27-sprint-plan.md).

## 1. Critical path (internal)
```
W1 Guardrails + CI + environments (P19, P22-01..03)
  └─ W2 Identity (P1, P22-04) + Tenancy/RLS (P2) + Settings (P21) + Ledger (P3)
       └─ W3 Pricing/quotes (P5) + Recipients/NIP (C6) + KYC (P9, C3) + Documents (P10)
            └─ W4 Transfer state machine + payments + screening + FX + payout (P4, P6, P8-01, P5-05)  ← M1.5
                 ├─ W5 Failure paths, wallet, cards (C11, P7, C9, C8)
                 ├─ W6 KYB + compliance engine + tenant console (C4, T4, P8)
                 └─ W7 Super admin + treasury + recon + settings/integrations screens (S3, S4, S10, P13, S14, S16)
                      └─ W8 Revenue, billing, help/docs, hardening → M2 UAT
                           └─ W9–W14 Mobile (MOB-*), M3 web, assistant, provider go-lives, pen test, load test
                                └─ W15–W16 Production go-live → M3
```
Anything on this path that slips by more than 2 days triggers a replan at the next stand-up.

## 2. Epic dependency matrix (summary)
| Epic | Needs first | Unblocks |
|---|---|---|
| P19, P22 | Client accounts (E-01) | Everything |
| P1, P2 | P22 | All customer and console stories |
| P21 | P22, P16 | S14, S16, KYB approval, pricing governance |
| P3 Ledger | P22 | P4, P6, P7, P13, P15, revenue screens |
| P11 Connector SDK | P19 | Every provider adapter |
| P5 Pricing | P3, P11, P21 | C7, S6, T5, rate alerts |
| P9/P10 KYC + docs | P11, P22-05 | C3, C4, T4, T16 |
| P4/P6 Transfers + payments | P3, P5, P11 | C7–C11, T3, S10 |
| P8 Compliance | P9, P11 | T4, S9, holds |
| P13 Recon | P3, provider statements | S10 safeguarding |
| P14 Reporting | P3 | T1, S1, S2, T9 |
| P23 Assistant | C15-04 chat, OQ-37 | T15-02, S16-07 |
| MOB-* | Web stories of the same flow, P1, store accounts | M3 |

## 3. External dependencies
| ID | Dependency | Owner | Lead time | Needed by | Fallback |
|---|---|---|---|---|---|
| E-01 | GitHub org, Vercel team, Supabase org, Anthropic org created by Client, OnPoint invited | Client | 1 day | W0 | OnPoint creates and transfers ownership (not preferred) |
| E-02 | Domain(s) and DNS access (OQ-25) | Client | 1–3 days | W1 | `*.vercel.app` + placeholder domain on staging |
| E-03 | Apple Developer (organisation, D-U-N-S) and Google Play accounts | Client | 2–4 weeks | W9 | None: start in W0 |
| E-04 | Modulr (principal, accounts, safeguarding) sandbox + contract | Client | 6–10 weeks | W7 (recon), W15 (live) | Mock + recorded fixtures |
| E-05 | TrueLayer sandbox + contract | Client | 4–8 weeks | W4 | Mock |
| E-06 | Airwallex (and Currencycloud backup) sandbox | Client | 2–6 weeks | W3 | Mock rates |
| E-07 | Paystack + Flutterwave sandboxes (payout, NIP) | Client | 1–4 weeks | W3 | Mock |
| E-08 | Sumsub sandbox + levels configured | Client | 1–2 weeks | W3 | Mock |
| E-09 | ComplyAdvantage sandbox | Client | 1–3 weeks | W4 | Mock / OpenSanctions |
| E-10 | Card acquirer decision and onboarding (OQ-39) | Client | 4–12 weeks | W5 (sandbox) | Card behind flag; Open Banking only |
| E-11 | Twilio, Termii, Postmark accounts and sender verification | Client | days | W2 | Local capture only |
| E-12 | Companies House API key | OnPoint | 1 day | W6 | Mock |
| E-13 | Legal content: T&Cs, privacy (incl. sub-processors), complaints, agent disclosure | Client's adviser | 3–4 weeks | W6 | Placeholder text, flagged |
| E-14 | MLRO confirmation of limits and rule thresholds (OQ-27/45/47) | MLRO | 2 weeks | W5 | S14 placeholders |
| E-15 | Static-IP requirement per provider and egress choice (OQ-36) | Client + providers | 1–2 weeks | W4 | Direct calls in sandbox |
| E-16 | External pen-test vendor booked | Client | 3–4 weeks | W11 | None |
| E-17 | House-tenant branding (logo, colours) | Client | 1 week | W5 | Neutral theme |

## 4. Decision deadlines (from [21](21-open-questions.md))
| By | Decisions |
|---|---|
| W0 | OQ-09 M2 cut · OQ-37 new scope · OQ-38 login model · OQ-25 domain · team size (OQ-53) |
| W2 | OQ-01/02/03 regulatory model · OQ-43 commercial model · OQ-36 static IPs · OQ-52 plans |
| W3 | OQ-42 encryption keys |
| W4 | OQ-39 card acquirer · OQ-41 malware scan · OQ-44 safeguarding bank · OQ-21 treasury mechanics |
| W5 | OQ-27/45/47 limits · OQ-40 mobile-wallet payouts · OQ-49 wallet currencies · OQ-16/17 late funds and refunds |
| W7 | OQ-15 settlement cadence · OQ-18 VAT · OQ-50 SMS recharge |
| W8 | OQ-48 chat hours and assistant model · OQ-51 Anthropic sub-processor |

## 5. Blocker tracker (keep current)
| Date | Blocker | Blocks | Owner | Action | Due | Status |
|---|---|---|---|---|---|---|
| | | | | | | |
