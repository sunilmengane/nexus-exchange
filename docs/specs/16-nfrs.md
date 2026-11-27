# 16 — Non-functional Requirements

| ID | Area | Requirement | How verified |
|----|------|------------|-------------|
| NFR-01 | Availability | 99.9% monthly for customer API & web (excluding provider outages and planned maintenance ≤ 4 h/month announced 72 h ahead) | Uptime monitors, SLO dashboards |
| NFR-02 | Recovery | RPO 15 min, RTO 4 h | Quarterly restore drill |
| NFR-03 | Capacity | 50,000 transfers/month and 25,000 active customers at launch sizing; 10× without redesign (500k/month) | k6 load test: 20 transfers/s sustained, 100 quotes/s, 500 concurrent console users |
| NFR-04 | Latency | p95 < 500 ms API (excl. provider time); indicative quote p95 < 2 s end-to-end; console list pages p95 < 1.5 s; LCP < 2.5 s on 4G for customer web | APM, Lighthouse CI |
| NFR-05 | Throughput (jobs) | State-machine step pickup < 5 s p95; webhook processing lag < 30 s p95 | Queue metrics |
| NFR-06 | Data correctness | Zero ledger imbalances; zero double payouts; daily trial balance & invariants green | Invariant jobs, recon |
| NFR-07 | Security | ASVS L2, MASVS L1+R; pen test with no open high/critical at go-live | Pen test report |
| NFR-08 | Privacy | UK GDPR/NDPA; DSAR within 1 month | Process test |
| NFR-09 | Accessibility | WCAG 2.2 AA (customer web, mobile, consoles) | axe in CI + manual audit on key journeys |
| NFR-10 | Browser/device | Last 2 versions Chrome, Safari, Edge, Firefox; iOS 16+, Android 10+ (API 29+); responsive 360 px → 1920 px | BrowserStack matrix |
| NFR-11 | Localisation | English (en-GB) launch; all strings externalised; currency/number/date formatting by locale; RTL not required | i18n lint (no hard-coded strings) |
| NFR-12 | Observability | 100% of requests traced with tenant & request id; logs searchable 30 days | |
| NFR-13 | Auditability | All writes and sensitive reads audited; audit tamper-evident; 7-year retention | Verification job |
| NFR-14 | Maintainability | TS strict; ≥ 80% line coverage on `packages/core` and money/ledger/pricing modules; ≥ 60% overall; module boundaries enforced | CI gates |
| NFR-15 | Deployability | Zero-downtime deploys; rollback < 10 min; migrations backward compatible | Release checklist |
| NFR-16 | Scalability of tenants | 200 tenants without code change; tenant creation < 1 day | |
| NFR-17 | Mobile | Cold start < 3 s mid-range Android; crash-free sessions ≥ 99.5%; app size < 60 MB | Sentry, store vitals |
| NFR-18 | Notifications | Transactional email/SMS sent < 60 s after event p95 | Metrics |
| NFR-19 | Rate freshness | Displayed rates ≤ 60 s old; executable ≤ 30 s | Staleness metric |
| NFR-20 | Data residency | All data at rest in Supabase London (eu-west-2); functions in `lhr1` | Project region check in CI + quarterly review |
| NFR-21 | Cost | New run-cost estimate for Vercel + Supabase to agree with Client (OQ-35); deck's ~£950/month AWS figure no longer applies | Vercel spend management + Supabase usage alerts |
| NFR-22 | Documentation | OpenAPI complete; runbooks; ADRs; onboarding guide; handover pack at M4 | Handover checklist |

### v2.0 additions (Vercel + Supabase)
| ID | Area | Target | How measured |
|----|------|--------|-------------|
| NFR-22 | Job latency | Outbox event → handler start p95 < 2 s; worst case < 70 s (cron safety net) | Queue-age metric per pgmq queue |
| NFR-23 | Function limits | API routes ≤ 30 s, job handlers ≤ 300 s, chunk anything longer | Vercel function metrics |
| NFR-24 | DB connections | Pooler (transaction mode) for all app traffic; < 70% of pool at peak | Supabase metrics |
| NFR-25 | Cold start | p95 API cold start < 800 ms (Fluid compute, small bundles) | Synthetic checks |
| NFR-26 | Realtime | Status change visible in app/web < 3 s after commit | E2E timing |
| NFR-27 | Recovery | Prod RPO ≤ 5 min (PITR), RTO 4 h; app rollback < 5 min (Instant Rollback) | Quarterly drill |
| NFR-28 | Assistant | First token < 3 s p95; handover available always | Assistant run log |
