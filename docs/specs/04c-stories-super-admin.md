# 04c — Epics & User Stories: Super Admin Console (web)

Served by the `console` app at `admin.{platformDomain}` (platform staff realm only; IP allow-list recommended). Same global AC as the tenant console (GC1–GC5). Everything here is cross-tenant.

## EPIC S1 — Executive & revenue dashboard ("Monday-morning view", deck slide 6)
**S1-01 · KPI row · M2** — net revenue, volume, transfers, take rate (all-in revenue ÷ volume), active tenants, tenant commission; periods today / MTD / YTD / custom; vs prior period.
**S1-02 · Revenue by stream · M2** — Client FX margin, Client fee share, subscriptions, usage charges, setup fees; gross and net of provider costs; stacked chart by month.
**S1-03 · Top tenants & corridors · M2** — tables with volume, revenue to Client, growth, health score.
**S1-04 · Decisions needed today · M2** — MLRO escalations, pricing approvals pending, settlement approvals, provider incidents, low prefund balances, recon breaks, overdue tenant invoices, tenants pending go-live.
**S1-05 · Funnel & ops health · M2** — sign-up → KYC passed → first transfer (platform & per tenant); success rate, average delivery time, held %, failed payout %.

## EPIC S2 — Revenue & commission
**S2-01 · Revenue explorer · M2** — filter by tenant, corridor, period, pay-in method; gross revenue, provider costs (FX spread, pay-in, payout, KYC, screening, messaging allocations), net revenue; per-transfer drilldown showing full split (deck: £3.50 / £3.50 / £2.00).
**S2-02 · Commission statements · M2 · BR-BL-05** — generate monthly per tenant (auto on 1st business day), review, approve (maker-checker), mark paid with bank reference, PDF/CSV.
**S2-03 · Export to finance · M2** — journal export (CSV) by period for the Client's accounting system; mapping of ledger accounts to GL codes [CONFIG].
**S2-04 · Revenue forecast · Post**.

## EPIC S3 — Tenant management
**S3-01 · Tenant list · M2** (deck slide 3) — name, plan, status, customers, monthly volume, revenue to Client, health score, created; filters; "New tenant" button.
**S3-02 · Tenant 360 · M2** — profile, legal entity, regulatory status & registration ref, plan & billing, pricing (floor/cap/overrides), corridors & providers, features, branding, staff, KPIs, audit, documents, contract.
**S3-03 · Health score · M2** — composite 0–100 [CONFIG weights]: volume trend, success rate, complaint rate, chargeback/fraud rate, overdue invoices, KYC backlog, compliance alerts. Shown with contributing factors.
**S3-04 · Feature switches per tenant · M2** (deck slide 3) — card funding, wallet, business customers, custom domain, white-label mobile app, tenant fee add-on, first-line compliance mode, show-client-margin, campaigns; resolved per BR-TN-06.
**S3-05 · Suspend / reactivate · M2 · BR-TN-03** — reason, effective now; notifications to tenant admins; banner to customers.
**S3-06 · Offboard · M3 (OQ-13)** — wizard: stop new business → complete in-flight → customer comms → balance migration or refund → data export (customers, transfers, ledger) → close; requires MLRO + Owner approval.
**S3-07 · Read-only impersonation · M2** — open tenant console as tenant view, banner, all actions disabled, audit log entry with reason.

## EPIC S4 — Tenant onboarding & agent due diligence
**S4-01 · New tenant wizard · M2** — steps: company (registry lookup), contacts, regulatory status (`INTRODUCER|AGENT_OF_PRINCIPAL|DISTRIBUTOR`) + principal, plan, pricing, corridors, branding & sub-domain, first admin invite.
**S4-02 · Tenant KYB · M2** — same KYB engine (platform scope): directors, UBOs, documents, screening, risk rating, approval by MLRO.
**S4-03 · Agent registration tracking · M2** — record FCA/principal registration reference, date, status; upload evidence; blocks go-live until recorded (BR-TN-02).
**S4-04 · Contract · M3** — generate contract from template and send via Documenso; store signed PDF & reference; or upload signed PDF manually (M2).
**S4-05 · Go-live checklist & approval · M2** — auto-evaluated checklist (BR-TN-02) with links to fix; submit for approval; checker approves → `LIVE`; welcome email to tenant admin.

## EPIC S5 — Plans, subscriptions & billing
**S5-01 · Plan catalogue · M2 · BR-BL-01** — create/edit plans (versioned; existing tenants stay on their version until migrated).
**S5-02 · Assign plan & price overrides · M2** — per tenant: plan, billing cycle, discounts, setup fee, start date.
**S5-03 · Usage metering · M2** — daily usage per tenant (transfers, KYC checks, active customers) with drilldown.
**S5-04 · Invoices · M2 · BR-BL-04** — auto-generate monthly drafts; review; issue (PDF, email to tenant finance); record payments; credit notes (maker-checker); VAT lines.
**S5-05 · Dunning · M3 · BR-BL-06** — automatic reminders; overdue dashboard; restrict recommendation.

## EPIC S6 — Pricing governance
**S6-01 · Base pricing per corridor · M2** — client margin bps, fee schedule (fixed/%/min/max by amount band × pay-in method × customer type), cost-recovery portion, lock minutes, min/max amount; maker-checker with effective-from.
**S6-02 · Tenant floor/cap · M2** — per corridor default and per-tenant overrides for tenant margin and tenant fee add-on.
**S6-03 · Rate sources · M2** — primary/secondary FX provider per pair, display feed, staleness threshold, sanity band, circuit breaker thresholds, exposure cap (BR-FX-07..10).
**S6-04 · Live rates monitor · M2** — current M, Rp, customer rate by tenant for £100/£500/£1,000; last update; corridor pause/resume button (with reason).
**S6-05 · Pricing history & audit · M2**.
**S6-06 · Pricing simulator · M2** — same as T5-03 with full split.

## EPIC S7 — Corridors, currencies & providers
**S7-01 · Countries & currencies master · M2** — enable sending/receiving countries, currencies (exponent, symbol), calendars (holidays).
**S7-02 · Corridors · M2** — create corridor (source country/currency → destination country/currency/payout method), direction, recipient schema, limits, partners order, delivery estimate rules, enabled tenants.
**S7-03 · Providers & connectors · M2** — list connectors by category with environment, mode (mock/sandbox/live), credentials (write-only, stored in Secrets Manager), webhook URLs & secrets, health status, last success/error; enable/disable; routing per corridor/tenant.
**S7-04 · Bank directory · M2** — synced banks per country with enable/disable, aliases, NIP codes.
**S7-05 · Provider health & failover · M2** — uptime, latency, error rate, success rate; manual failover for payouts (new transfers only).

## EPIC S8 — Engagement & usage analytics
**S8-01 · Active customers · M2** — DAU/MAU per tenant, channel split web vs iOS vs Android.
**S8-02 · Funnel · M2** — sign-up → KYC started → KYC passed → first transfer → second transfer, per tenant.
**S8-03 · League table · M3** — tenants compared on volume, growth, conversion, success, complaints.
**S8-04 · Cohorts & retention · Post**.

## EPIC S9 — Compliance & MLRO oversight
**S9-01 · Cross-tenant queues · M2** — KYC, KYB, holds, screening matches, alerts — filter by tenant, SLA, risk.
**S9-02 · MLRO case management · M2** — escalated cases with full evidence, related entities (same person across tenants, shared recipients/devices), decision (clear, reject, exit, freeze, SAR).
**S9-03 · SAR/STR register · M2 · BR-AML-08** — draft internal SAR, record NCA/NFIU submission reference, DAML consent timers, outcomes; restricted to MLRO; invisible elsewhere.
**S9-04 · Rules management · M2 · BR-AML-06** — CRUD rules (versioned; test against last 30 days before activation — M3), thresholds, actions; per-tenant stricter overrides.
**S9-05 · Screening configuration · M2** — lists, fuzzy threshold, ongoing monitoring frequency; whitelist of cleared false positives (with expiry).
**S9-06 · Customer/tenant risk ratings · M2** — risk model weights [CONFIG]; manual override with reason.
**S9-07 · Compliance mode per tenant · M2** — FIRST_LINE or STATUS_ONLY (CF-08).
**S9-08 · Network view · M3** — linked entities graph (person_identity, devices, recipient accounts, IPs).

## EPIC S10 — Treasury, safeguarding & settlement
**S10-01 · Master ledger & trial balance · M2** — balances by account type/tenant/currency; daily trial balance; drill to journals.
**S10-02 · Safeguarding position · M2 · G-06** — customer funds owed (ledger) vs safeguarding bank balances (statement import); daily safeguarding reconciliation with shortfall/excess and resolution actions.
**S10-03 · Partner balances & prefunding · M2** — FX provider, payout partners (NGN prefund) balances from APIs; thresholds; prefund request workflow (record transfer & reference).
**S10-04 · Reconciliation · M2 · P13** — import/auto-fetch statements (safeguarding bank, OB provider, card acquirer settlement, FX trades, payout partner reports); auto-match; breaks queue with assign/resolve/adjust (maker-checker).
**S10-05 · Manual ledger adjustments · M2** — propose/approve with reason & attachment.
**S10-06 · FX position · M3** — bought vs owed by currency; slippage P&L.
**S10-07 · Month-end close · M3** — lock period; no back-dated postings after close (corrections in next period).

## EPIC S11 — Regulatory reporting
**S11-01 · Safeguarding return data · M3** — monthly dataset per CASS 15 template [verify format with adviser].
**S11-02 · Agent list · M2** — tenants with regulatory status and references, export.
**S11-03 · Complaints return data · M3** — per FCA DISP return categories.
**S11-04 · Transaction data exports · M2** — by period/corridor/tenant for FCA/CBN/partner requests.
**S11-05 · Resolution pack · M3** — one-click export of documents/data needed for wind-down (ledger, customer balances, safeguarding records, agreements list).
**S11-06 · Regulator pack on demand · M3** — customer/transfer dossiers.

## EPIC S12 — Platform support & announcements
**S12-01 · Escalation inbox · M2** — tickets escalated by tenants; SLA per tenant plan; escalate to OnPoint (third line) with link to logs/trace id.
**S12-02 · Announcements · M3** — post to tenant consoles (banner) and/or customers of selected tenants (status page messages).
**S12-03 · Incident/status page · M3** — public status per tenant domain (`status.{domain}`), manual incidents + automatic provider incidents.

## EPIC S13 — Staff, roles & audit
**S13-01 · Platform staff management · M2** — invite, roles, deactivate, MFA enforced, IP allow-list.
**S13-02 · Platform audit log · M2** — all actions across platform & tenants (incl. impersonation, PII reveal, exports, config changes); tamper-evident verification; export.
**S13-03 · Break-glass access · M3** — time-boxed elevated access request & approval for engineers.

## EPIC S14 — Platform settings & content
**S14-01 · Legal templates · M2** — master T&Cs, privacy, complaints, fees templates with variables; versioning; publishing forces customer re-acceptance where material [CONFIG].
**S14-02 · Notification template library · M2** — email/SMS/push/in-app templates per event, variables, default copy; tenants can override where allowed.
**S14-03 · Feature flags catalogue · M2** — platform defaults and plan entitlements.
**S14-04 · Calendars · M2** — holidays per country.
**S14-05 · Data retention policy · M3** — retention periods per data class [CONFIG], purge job reports.
**S14-06 · Help-centre master content · M2** — articles inherited by tenants.
**S14-07 · Principal entities · M2** — legal name, FRN, address, disclosure text, effective dates (CF-01).
**S14-08 · Platform settings screen (S14) · M2 · BR-ST-01..07** — 10 categories + search; each setting shows scope and whether it overrides tenant switches; Instant / Confirm / Two-person / Locked / Planned behaviour; pending approvals panel with approve/withdraw; change history per setting. Catalogue and defaults: [25](25-platform-settings-catalogue.md).
**S14-09 · Maintenance mode & read-only consoles · M2 · BR-ST-06** — two-person; message editor; optional schedule; banner in every customer surface; console read-only returns 423 on writes; auto-off time optional.

## EPIC S15 — System health (deck notes)
**S15-01 · Health dashboard · M2** — API latency/error rate, queue depths, job failures, webhook backlog, provider health, DB/replica lag, last backup, certificate expiry; links to Grafana/CloudWatch.
**S15-02 · Alerts config · M3** — thresholds & recipients for ops alerts.

## EPIC S16 — Integrations (screen S15; extends S7-03/S7-05) — see [12 §9](12-integrations.md)
**S16-01 · Catalogue & health · M2** — all connectors by category with health dot, uptime, latency, success rate, environment (sandbox/live), critical flag; search; filter.
**S16-02 · Keys · M2 · BR-INT-04** — write-only fields, last 4 + saved date, rotate with 24 h overlap, stored in Vault; audit.
**S16-03 · Webhooks · M2** — endpoint URL, subscribed events, signing secret, Send test, last result.
**S16-04 · Routing & failover · M2 · BR-INT-01/03** — drag to reorder; two-person approval; applies to new transfers only; stale-rate failover for FX (60 s).
**S16-05 · Activity & replay · M2 · BR-INT-05, G-OPS-06** — recent calls and inbound events with status; replay an event (two-person for money providers).
**S16-06 · Go live / switch off · M2 · BR-INT-01/02** — checklist (contract, keys, webhook test, static IP if needed) and two-person approval.
**S16-07 · Assistant controls · M3** — `S-AI-01` in [26](26-ai-support-assistant.md): model, prompt version, spend cap, per-tenant enable.

## EPIC S-SUP — Support & demo plan (brief §9)
**SUP-01 · Demo tenant · M2** — seeded demo tenant with mock providers, sample customers & transfers; reset nightly; safe to show prospects; flagged `is_demo` (excluded from revenue).
**SUP-02 · Tenant onboarding guide · M3** — in-console guided tour (first login) + help articles for tenant staff.
**SUP-03 · Help centre content for customers · M2** — 30+ seed FAQs (sending, fees, KYC, delays, refunds, security, complaints).
**SUP-04 · Support channels config · M2** — chat widget key, support email/phone per tenant shown in app.
