# 04b — Epics & User Stories: Tenant Console (web)

Same format and priority tags as [04a](04a-stories-customer.md). The tenant console lives in the `console` app at `console.{platformDomain}` (tenant chosen at login if the staff user belongs to more than one tenant; normally one) and shows the tenant's logo/colours. Every screen is permission-gated per [02](02-personas-roles-permissions.md) and every write action is audit-logged (T12).

### Global AC (console)
- GC1 Tables: server-side pagination (cursor), sort, filter, column chooser, CSV export (respecting permissions; exports audit-logged).
- GC2 PII masked unless `tenant.customer.pii.read`; "Reveal" logs an audit event.
- GC3 Every destructive/money action has a confirmation dialog with reason field (mandatory for compliance/money).
- GC4 Optimistic-lock conflicts show "This record changed — reload".
- GC5 Deep links to records (`/t/{tenantSlug}/transfers/{id}`).

## EPIC T1 — Overview
**T1-01 · KPI tiles · M2** — today / 7d / MTD: volume (GBP), transfers, revenue (tenant share), new customers, success rate, average transfer; comparisons vs previous period.
**T1-02 · Needs attention · M2** — counts + links: transfers on hold, KYC to review (if first-line), failed payouts, requote/top-up pending, open complaints near deadline, tickets breaching SLA, low plan allowance.
**T1-03 · Live feed · M3** — last 20 transfers updating (polling 15 s or SSE).
**T1-04 · Corridor chart · M3** — volume by destination.
**T1-05 · Finance view (T01b) · M2 · Admin + Finance roles only** — tenant revenue (tenant share only, never the Nexus margin), costs charged by the platform, net, next statement date and settlement. **Data must come from the ledger and the commercial config chosen in OQ-43.** Mockup corrections: remove the "Card surcharge" income line (BR-PI-07); remove "wallet and conversion fees on top-ups" (top-ups are free); settlement cadence follows OQ-15 (spec default monthly NET; mockup shows weekly Monday payout).

## EPIC T2 — Customers
**T2-01 · Search & list · M2** — by name, email, phone, customer ref, status, tier, risk band, country, created date; individual/business filter.
**T2-02 · Customer 360 · M2** — profile, KYC status & tier (evidence visible only with `tenant.compliance.read` and first-line mode), wallets & balances, transfers, recipients, documents, devices (last seen), notes, timeline of events, tickets, complaints.
**T2-03 · Freeze / unfreeze · M2** — with reason; freeze blocks sending/withdrawing; unfreeze of a compliance freeze by MLRO only.
**T2-04 · Reset MFA · M2** — requires identity verification checklist tick + reason; customer notified; anti-ATO limit reduction applies.
**T2-05 · Tighten limits · M3** — set customer-specific lower limits (cannot exceed platform).
**T2-06 · Business customer view · M2** — company, directors/UBOs (with KYC status), users & roles, approval policy, documents.
**T2-07 · Notes · M2** — internal notes with mentions; not visible to customer.
**T2-08 · Message customer · M3** — send templated email/in-app message (logged).

## EPIC T3 — Transactions
**T3-01 · List · M2** — filters: status, date, amount range, corridor, pay-in method, payout partner, customer, flags (held, failed); saved views.
**T3-02 · Transfer detail · M2** — full timeline (status history with actor), quote snapshot (rates, fees; tenant sees its margin and the customer price but **not** Client margin unless Client enables `tenant.showClientMargin`), payment details, compliance status (generic unless permitted), payout attempts & partner refs, ledger postings (tenant sub-ledger lines), notes, documents.
**T3-03 · Actions by state · M2 · [07]** — cancel (pre-FX), request refund (→ approval if above threshold), retry payout after correction, resend receipt, add note, escalate to Client ops. Actions not allowed by state are hidden.
**T3-04 · Processing mode · M3 · BR-TR-27** — tenant sets AUTO or MANUAL above threshold; manual approval queue.
**T3-05 · Refund request · M2** — full/partial; route (original/wallet); reason; maker-checker above threshold (checker may be Client).

## EPIC T4 — Compliance (first-line, if enabled — CF-08)
**T4-01 · KYC review queue · M2** — list with SLA timers; detail with document images (watermarked viewer, no download unless permitted), liveness result, provider risk labels, screening results; decisions: approve (tier), request info (templated), reject (reason code), escalate to MLRO.
**T4-02 · KYB review queue · M2** — company data vs registry, parties' KYC, documents; same decisions.
**T4-03 · Held transfers · M2** — reason (rule IDs / screening), customer risk, history; release / reject / escalate. Sanctions **potential matches**: first-line can mark "false positive – clear" with rationale only for PEP/adverse media non-sanctions hits [CONFIG]; sanctions-list hits must escalate to MLRO.
**T4-04 · Screening matches · M2** — list of potential matches (customers, recipients) with match details and decision.
**T4-05 · Risk rules view · M3** — read-only view of platform rules; tenant can add **stricter** rules [CONFIG] (e.g. lower thresholds).
**T4-06 · Case notes & evidence · M2** — every decision requires rationale; attachments; immutable after closure.
**T4-07 · Businesses (KYB) review (screen T11) · M2 · BR-KYB-06..12** — one case per business: registry data vs submitted, people with per-person verification, documents with checks, risk; actions: request info (becomes a to-do in B04), approve (needs second approver), decline (reason, neutral customer wording), escalate to MLRO; SLA timer to 2 business days.
**T4-08 · Two-person KYB approval · M2 · BR-AP-01** — first reviewer proposes approve; a different user with `kyb.approve` confirms; both reasons in the audit log.

## EPIC T5 — Pricing & rates
**T5-01 · Tenant margin per corridor · M2 · BR-FX-01, BR-TN-05** — current Client base (rate source, client margin visible?—see T3-02 flag), tenant margin input in bps with floor/cap shown, preview customer rate at sample amounts; save creates version; effective immediately for new quotes.
**T5-02 · Tenant fee add-on · M2 (if enabled by Client)** — fixed + % within cap.
**T5-03 · Pricing simulator · M2** — enter amount and pay-in method → see customer rate, fee, recipient gets, tenant revenue, (Client revenue if visible).
**T5-04 · Rate source & lock read-only · M2** — show provider, last update, lock minutes.
**T5-05 · Campaigns · M3** — fee waiver, % off fee, better rate (bps funded from tenant margin only), first-transfer free; validity dates, budget cap, per-customer usage limit.
**T5-06 · Pricing history · M2** — versions with who/when.

## EPIC T6 — Corridors
**T6-01 · Corridor list · M2** — corridors Client enabled for tenant; toggle on/off for its customers; per-corridor min/max (tighten only); payout methods; delivery estimate text override.
**T6-02 · Bank directory view · M3** — banks available; cannot edit (platform-managed).

## EPIC T7 — Marketing
**T7-01 · Promo codes · M2** — create code (type, value, validity, max uses, per-customer limit, new customers only), deactivate, usage stats.
**T7-02 · Referral programme · Post** — reward rules (both sides), fraud guard (same device/IP), payout as fee credit.
**T7-03 · Segments & scheduled messages · Post**.

## EPIC T8 — Sub-ledger & funds
**T8-01 · Sub-ledger summary · M2** — balances: tenant revenue accrued (MTD, unpaid), receivables (chargebacks/losses), payable to Client (invoices), net position; drill into postings.
**T8-02 · Movements · M2** — journal lines for tenant accounts with filters/export.
**T8-03 · Float/prefund · Post (OQ-12)** — if tenant prefunding model chosen: balance, top-up instructions, low-balance alerts.
**T8-04 · Settlement history · M2** — monthly statements and settlement payments (references).

## EPIC T9 — Reports
**T9-01 · Standard reports · M2** — transactions, revenue (tenant share), customers growth & funnel, failed/refunded, compliance summary (counts only), support/complaints; date range; CSV/PDF.
**T9-02 · Scheduled email reports · M3**.
**T9-03 · Saved templates · Post**.

## EPIC T10 — Support & complaints
**T10-01 · Ticket inbox · M2** — tickets from customers (C15), assign, status, SLA (first reply 4 business hours [CONFIG]), canned replies, link transfer/customer, internal notes, escalate to Client (S12).
**T10-02 · Complaints register · M2 · BR-CP-01..03** — deadlines (15/35 business days or 8 weeks), templates (acknowledgement, holding, final response with FOS wording), root cause category, redress amount (with approval), export for regulatory return.
**T10-03 · CSAT · M3** — survey after ticket resolved.
**T10-04 · Freshdesk integration · M3 [CONFIG]** — if the Client uses Freshdesk, tickets sync instead of internal inbox (ADR-011).

## EPIC T11 — Team & roles
**T11-01 · Invite staff · M2** — email invite, role(s), expiry 72 h; MFA enrolment mandatory on first login; seat limit per plan.
**T11-02 · Roles & permissions · M2** — built-in roles; custom roles from allowed permissions (M3).
**T11-03 · Deactivate / reactivate staff · M2** — immediate session revocation.
**T11-04 · IP allow-list · M3** — optional CIDR list for console access.

## EPIC T12 — Audit log
**T12-01 · View & filter · M2** — actor, role, action, target type/id, before/after diff (masked), IP, user agent, time; export.
**T12-02 · Tamper evidence · M2** — hash chain verified indicator (see [13](13-security-and-compliance.md) §6).

## EPIC T13 — Settings & branding
**T13-01 · Brand · M2** — brand name, logo (SVG/PNG, light & dark), favicon, primary/secondary/accent colours with contrast checker (AA), font from allowed list, email header/footer; live preview of customer web & email; **publish** (versioned; rollback).
**T13-02 · Domain · M2** — sub-domain shown; custom domain (if plan feature) with CNAME + TXT verification and certificate status.
**T13-03 · Legal & content · M2** — tenant legal name, registered address, company number, support contacts, T&Cs/privacy/complaints docs (from Client templates, with tenant fields), help-centre article overrides; agent disclosure auto-composed (BR-TN-07) and not editable.
**T13-04 · Notification templates · M3** — override copy of customer templates within allowed variables; preview; test send.
**T13-05 · Feature toggles · M2** — features allowed by plan; tenant can switch off (e.g. card funding).
**T13-06 · Webhooks & API keys · Post (P20)**.

## EPIC T14 — Billing & commercial statement
**T14-01 · Plan & usage · M2** — current plan, included vs used (transfers, KYC checks, active customers), projected overage.
**T14-02 · Invoices · M2** — list, PDF, status, due date; payment instructions.
**T14-03 · Commission statement · M2** — monthly: transfers count, volume, tenant FX revenue, tenant fee revenue, refunds/losses, net commission, settlement (NET/GROSS), PDF/CSV.

## EPIC T15 — Live chat and assistant oversight (screen T15) — see [26](26-ai-support-assistant.md)
**T15-01 · Live chat inbox · M3** — queue by waiting time, claim/assign, transcript including assistant turns, customer 360 side panel, canned replies, attach help article, close with reason, convert to ticket/complaint.
**T15-02 · Assistant oversight · M3** — handover reasons, thumbs-down answers, mark article "needs update".
**T15-03 · Chat hours & out-of-hours tickets · M3 · BR-CH-03** — tenant sets staffed hours within platform limits.

## EPIC T16 — Documents library (screen T12, T12b detail)
**T16-01 · Library · M2 · BR-DOC-01..05** — search all customer and business documents: type, owner, current version, expiry, status; filters (expiring in 30 days, rejected, awaiting review).
**T16-02 · Document detail · M2** — version history (read-only), watermarked viewer, download with reason, access history, linked KYC/KYB case.
**T16-03 · Retention & deletion · M3 · BR-DOC-02** — scheduled deletion list after retention; deletion report; legal hold flag (MLRO only).
**T16-04 · Role limits · M2 · BR-DOC-05** — Finance cannot open ID documents; Support sees status only unless granted.

## EPIC T17 — Console notifications (screen T13)
**T17-01 · Notification centre · M2** — bell with unread count, items deep-link (held transfer, KYB to review, complaint near deadline, sanctions alert).
**T17-02 · My alert settings · M2 · BR-NT-04** — per alert and channel (in-app, email); security and sanctions alerts locked on.
**T17-03 · Customer message settings · M3** — view the customer messages the app sends for this tenant; edit copy where allowed (T13-04); required messages locked.

## EPIC T18 — Help centre management (screen T14)
**T18-01 · Articles · M2 · BR-HC-01/02** — list, editor (Markdown), categories, draft/publish with versions and rollback; "From Nexus" articles read-only with a badge.
**T18-02 · Search insights · M3 · BR-HC-03** — top searches, searched-but-not-found, article helpfulness.
**T18-03 · Staff guides & Nexus support · M2** — second tab with tenant staff guides (SUP-02) and a way to raise a ticket to the Client (S12).

