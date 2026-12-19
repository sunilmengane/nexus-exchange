# Transfers That Fail Safely Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every way a transfer can go wrong ends in a safe, visible, tested state: money is never lost or hidden, the ledger always balances, and a person decides anything that needs deciding.

**Architecture:** Add the pieces the demo slice left out of the existing transfer pipeline (`modules/transfers`, `payments`, `payouts`, `fx`, `compliance`, `ledger`): timers on pgmq delayed messages, the refund and suspense ledger templates from spec 10, a refund service, payout failure and return handling, SCA step-up, a minimal compliance case, and customer-facing failure screens. Every state change goes through the existing state machine in `packages/core/state-machines/transfer.ts` (already complete, no new transitions); every posting goes through `LedgerService.post()` with a spec 10 template.

**Tech Stack:** Existing stack only (Hono, Kysely, Postgres 17 + pgmq, Next.js, Vitest, pgTAP, Playwright). **No new dependency, no new provider, mocks only.**

**Spec:** `docs/specs/07-state-machines.md` §1–3, `10-ledger-and-money-flows.md` §3 (P-07, P-08, P-09, P-12), `06-business-rules.md` (BR-TR-10..14, 24..26; BR-RF-01..09; BR-PI-04), `11-api-spec.md` §3 (🔐), `21-open-questions.md` OQ-69..OQ-81, stories P4-03, P4-04, P6-04, P1-03, P8-03, P13-01/02, C11-03, C11-04, T3-03, T3-05.

## Global Constraints

- Money: integer minor units (`bigint`, string in JSON) + ISO currency; rates `decimal.js`; rounding only via `packages/core/money` (BR-MN-03). Never JS `number` for money.
- Ledger: post only via `LedgerService.post()` with spec 10 templates; journals immutable, corrections by reversal, every journal has an idempotency key. **Ask before changing or adding a template** (CLAUDE.md); this plan implements P-07, P-08, P-09, P-12 exactly as written.
- State changes only via `advanceTransfer` / the state machines (history + `jobs.outbox_event` + optimistic locking in one transaction). No new transitions are needed; if one seems to be, stop and ask.
- Jobs are serverless: idempotent, ≤ 240 s, re-read state before acting (07 §0). A timer handler re-reads the aggregate and does nothing if the state has moved on.
- **Never auto-retry a payout whose status is unknown** (BR-TR-24); never resubmit without Ops (maker-checker).
- Tenant isolation: tenant tables have `tenant_id`, RLS enabled and forced, a pgTAP isolation test in the same PR. Module boundaries per spec 08 §4.
- Compliance secrecy (rule 12): customers and non-MLRO staff see "Under review" only; reasons, case existence and freeze never reach them.
- Settings over code: every timeout, threshold and tolerance is a registered `platform.setting` with type, default, risk, owner (rule 10). No invented business values: use the spec defaults named in each task or `[PLACEHOLDER]`.
- Migrations forward-only, RLS and grants in the same migration; branch `feat/<storyId>-short-name`; one task per PR, target < 400 lines; PR title starts with the story id; squash merge; no merge by an agent.
- Tests: reference ids that exist in the specs (`EC-…`, `BR-…`, `OQ-…`) in test names; do not invent EC ids.

## Review Focus

1. A refund requested twice, or a refund callback replayed: money must leave once (idempotent by refund reference).
2. A timer firing after the customer has already acted (paid, cancelled, chose refund): nothing may happen.
3. A late or duplicate card capture for a cancelled, expired or paid transfer: the money must appear in the ledger (suspense) and be refunded, never only alerted.
4. A payout that returns after success, or a partner that says "not found": no automatic resubmit, no double payout, ledger still balances.
5. Compliance state leaking to customers through new screens, labels, notifications or receipts.

---

### Task 1: Timers and dead-letter replay (P4-03)

**Files:** Create `apps/api/src/modules/jobs/timers.ts` (+ test), migration `supabase/migrations/<ts>_timers.sql`; modify `worker/consumers.ts`, `worker/drain.ts`; settings registry entries.

**Interfaces:**
- Consumes: pgmq delayed `send`, drain `run(event, db)` consumer kind, queue `q_transfer_steps`.
- Produces: `scheduleTimer(trx, { transferId, tenantId, kind, runAt }): Promise<void>` where `kind ∈ 'PAYMENT_TIMEOUT' | 'DECISION_TIMEOUT' | 'QUOTE_LOCK' | 'HOLD_SLA' | 'TAKING_LONGER'`; handler `onTimer(db, msg)`; ops action `replayDeadLetter(db, ctx, messageId, reason)` (permission `ops.jobs.replay`, audited). Settings: `transfer.payment_timeout_hours` default 24 (BR-TR-10), `transfer.decision_timeout_hours` default 48 (BR-TR-13), `transfer.taking_longer_hours` default 24 (07 §1.3).

- [ ] **Step 1: Failing tests**: `BR-TR-10 an unpaid transfer expires after the timeout` (state → EXPIRED, intent cancelled, quote released), `a timer for a transfer that has since been paid does nothing`, `a timer message delivered twice moves the transfer once`, `OQ-75 a dead-lettered screening/FX/payout message can be replayed by Ops once, with a reason, and the replay is audited`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** `scheduleTimer` (delayed pgmq message carrying `transferId`, `kind`, expected `status`) and `onTimer` (re-read, compare status, call `advanceTransfer` with `paymentTimeout` / `decisionTimeout`). Schedule at create (payment timeout), at `fundsShort` / `REQUOTE_REQUIRED` (decision timeout), at funds received (taking longer, a notification event only). `replayDeadLetter` moves a `q_dead` message back to its queue, never edits it.
- [ ] **Step 4: Run tests, lint, typecheck, pgTAP (migration), expect PASS.**
- [ ] **Step 5: Commit** `P4-03: timers on delayed messages and dead-letter replay`.

---

### Task 2: SCA step-up (P1-03) — closes OQ-72, OQ-80

**Files:** Create `apps/api/src/modules/identity/step-up.ts`, `apps/api/src/http/routes/step-up.ts` (+ tests), migration for `identity.step_up_challenge`; modify the 🔐 routes (customer payment, recipient create/patch, refund approve, tenant release).

**Interfaces:**
- Produces: `requireStepUp(c, action: string)` middleware returning `403 { code: 'STEP_UP_REQUIRED', challengeId, methods[] }`; `POST /v1/me/step-up/{challengeId}/verify`; header `X-Step-Up-Token` (single-use, bound to user, action and tenant, short life). Methods in mock mode: OTP code from the mock messaging outbox.
- Applies to: `POST /customer/transfers/{id}/payment`, `POST /customer/recipients`, recipient PATCH, `POST /v1/tenant/transfers/{id}/release`, refund approval (Task 5).

- [ ] **Step 1: Failing tests**: `OQ-72 payment without a step-up token returns STEP_UP_REQUIRED`, `a token for another action, user or tenant is refused`, `a used token cannot be used twice`, `OQ-80 release without a step-up token is refused and the transfer stays ON_HOLD`, `the e2e journey still completes (the test helper obtains the mock code)`.
- [ ] **Step 2: Run, expect FAIL.** **Step 3: Implement** with the challenge table (RLS, TTL from setting `security.stepup_ttl_seconds` default 300), no step-up for reads. **Step 4: Run all tests, update the demo test helper and `docs/demo`.** **Step 5: Commit** `P1-03: step-up challenge on sensitive actions (OQ-72, OQ-80)`; close OQ-72 and OQ-80 in `21-open-questions.md`.

---

### Task 3: Card settles late, or never confirms (OQ-69, OQ-71, OQ-73)

**Files:** modify `modules/transfers/on-payment.ts`, `modules/payments/card-events.ts`, `modules/payments/intent-moves.ts`, tenancy (verified-domain list), customer-web screen M19 `/send/expired`; tests.

**Interfaces:** Consumes Task 1 timers and `fundsSettled`/`REQUOTE_REQUIRED` transitions. Produces `tenancy.listVerifiedDomains(tenantId)`; customer actions on `REQUOTE_REQUIRED`: accept new rate (`requoteAccepted`) or refund (`customerChoseRefund`); card webhook intake wired to `provider_event`; `getPayment` check by our reference for intents stuck in `CREATED` after the timeout.

- [ ] **Step 1: Failing tests**: `BR-TR-12 funds after lock expiry within tolerance continue at the locked rate`, `BR-TR-12 beyond tolerance go to REQUOTE_REQUIRED and the pay-in is posted (P-01)`, `EC-PI-08 an intent left CREATED after an acquirer timeout is resolved by asking the acquirer by our reference`, `EC-PI-08 an abandoned 3-D Secure intent expires and the transfer can be paid again or cancelled`, `OQ-73 returnUrl outside the tenant's verified domains is refused`.
- [ ] **Step 2–4: Run FAIL, implement, run PASS.** Setting `limits.requote_tolerance_bps` default `[PLACEHOLDER]` (ask Finance; BR-TR-12 leaves it open). **Step 5: Commit** `C7-09, C11-04: late settlement, unconfirmed card payments and return URLs`.

---

### Task 4: Refund and suspense ledger templates (P-07, P-08, P-09, P-12)

**Files:** modify `modules/ledger` templates, `modules/fx/allocate.ts` neighbours; tests with worked example (£500, fee £3, Rc 1,976, Rp 1,994, Rx 1,995, ₦988,000).

**Interfaces:** Produces `postRefundBeforeFx(trx, ctx, transferId, idemKey)` (P-08), `postRefundAfterFx(trx, ctx, transferId, idemKey, rateAtRefund)` (P-09, BR-RF-04 provider/our-fault; customer-fault variant BR-RF-05 behind a flag argument), `postUnmatchedFunds(trx, ctx, intentId)` and `matchSuspense(...)` (P-12), `postRefundSettled(...)` (Dr `REFUND_PAYABLE`, Cr `SAFEGUARD_BANK` or `CUSTOMER_WALLET`), revenue reversal per BR-RF-09 (full or pro-rata).

- [ ] **Step 1: Failing tests** reproducing spec 10 numbers exactly: P-08 `Dr TRANSFER_PAYABLE 503.00 / Cr REFUND_PAYABLE 503.00`; P-09 lines in the table (988,000 NGN; 7.52 deferred revenue; 495.48 `FX_TRADING_GBP`; slippage balancing); `BR-RF-09 revenue reversal`; `every journal balances per currency`; `the same idempotency key posts once`.
- [ ] **Step 2–4.** Where spec 10 and OQ-78 leave a value open (slippage vs rounding line, rate at refund time) use the OQ-78 default and record the decision; **stop and ask if a template has to change.** **Step 5: Commit** `P3-01: refund and suspense postings (P-07..P-09, P-12)`.

---

### Task 5: Refund execution (P6-04, T3-05)

**Files:** migration `payment.refund` (tenant table, RLS forced, pgTAP isolation), `modules/payments/refund.ts`, route `POST /v1/tenant/transfers/{id}/refund` (support request) and internal refund job; console action; tests.

**Interfaces:** Consumes Task 4 postings, Task 2 step-up, `CardPort.refund` (deterministic reference `RF-{transferId}-{n}`), approval service. Produces `startRefund(trx, ctx, transferId, { kind: 'FULL'|'PARTIAL', amount?, reason })`, handler for `refundSettled` / `refundFailed` (attempt + 1, Ops alert), refund route per BR-RF-06: original method; card → `CardPort.refund`; bank/OB → payout to verified source account through a new `RefundToSourcePort` with an offline mock (**ask before adding a port**: not in spec 12 as a port today); wallet if chosen.

- [ ] **Step 1: Failing tests**: `BR-RF-01 cancel before FX refunds send plus fee`, `BR-RF-02 after FX_BOOKED refunds at the then-current rate and the fee per setting`, `BR-RF-08 refunds above the threshold need a second approver (self-approval impossible)`, `Review-1 a replayed refund request or callback refunds once`, `refundFailed retries with attempt+1 and alerts Ops`, `a frozen transfer cannot be refunded (BR-RF-06)`, pgTAP isolation.
- [ ] **Step 2–4.** Settings: `refund.maker_checker_threshold_gbp` default 1000 (BR-RF-08), `refund.fee_refund_after_fx` default `[PLACEHOLDER]` (OQ-17). **Step 5: Commit** `P6-04, T3-05: refund execution with maker-checker`.

---

### Task 6: Money that funds nothing (OQ-70)

**Files:** modify `modules/transfers/on-payment.ts`, `modules/payments`; tests.

**Interfaces:** Consumes Tasks 4, 5. Behaviour: a capture after cancel/expiry, with a wrong amount, a duplicate for the same transfer, or from another customer posts `postUnmatchedFunds` (P-12) in the same transaction as the alert, then schedules an automatic refund to the payer (BR-PI-04; unmatched > 5 business days refunds to payer); under-payment by card is refunded, not held.

- [ ] **Step 1: Failing tests**: `EC-PI-05 a capture after cancel appears in SUSPENSE_UNMATCHED and is refunded`, `a duplicate capture is refunded once`, `a capture by a different customer is held in suspense and flagged for Ops, not refunded automatically`, `the trial balance still balances`. **Step 2–4.** Setting `payments.unmatched_refund_days` default 5. **Step 5: Commit** `P6-02: unmatched and duplicate captures posted to suspense and refunded (OQ-70)`.

---

### Task 7: Payout fails, returns or goes missing (OQ-77, OQ-79; P4-04)

**Files:** modify `modules/payouts/*`, `modules/transfers/pay-out-transfer.ts`, `modules/fx` (re-book), routes under `/v1/customer/transfers/{id}` and `/v1/tenant/transfers/{id}`; customer screen M20 `/transfers/[id]?failed`; console actions; tests.

**Interfaces:** Produces events and handlers: `payoutFailed` (P-07 release of the prefund hold; transfer → `PAYOUT_FAILED`), customer choices `recipientCorrected` (re-screen, NIP name check, new attempt `PO-{transferId}-{n+1}`, same quote if NGN still held else current rate) or `refund` (Task 5, P-09); `payoutReturned` (COMPLETED → RETURNED, Ops case); `liquidityRestored` (AWAITING_LIQUIDITY → FX_BOOKED, resubmit); `partnerSaysNotFound` (Ops only, after 2 h, maker-checker, new attempt number, never automatic); FX re-book action with a new attempt reference (OQ-77a); poll backoff per BR-TR-24 counted from the move to unknown; adapter timeouts; recheck recipient/customer freeze before every submission. Ops actions API (P4-04) requires reason + permission + audit.

- [ ] **Step 1: Failing tests**: `BR-TR-25 a definitive failure holds the transfer at PAYOUT_FAILED and releases the prefund hold`, `BR-TR-25 correcting the recipient resubmits with a new reference and never reuses the old one`, `BR-TR-24 an ambiguous submit is never resubmitted automatically`, `Review-4 partnerSaysNotFound before 2 h is refused; after 2 h needs a second approver`, `BR-TR-26 a returned payout reopens the same choices`, `OQ-77a a refused FX booking can be re-booked once with a new client_ref`, `the ledger balances after each path`, pgTAP isolation for any new table.

- [ ] **Step 2–4: Run FAIL, implement, run PASS.** Drive the mock payout scenarios by magic amount ending (P11-02): read the mock in `modules/integrations/mocks` to see which ending gives failure, ambiguous and returned, and do not assume.
- [ ] **Step 5: Commit** in two PRs: `P4-01, P4-04: payout failure, resend and refund` and `C11-04: transfer failed at the bank (M20)`.

---

### Task 8: A real compliance case (P8-03, OQ-75, OQ-76)

**Files:** migration `compliance.case` (+ events, RLS forced, pgTAP isolation), `modules/compliance/case.ts`, console screens T-compliance queue, MLRO-only routes; tests.

**Interfaces:** Produces `openCase(trx, ctx, transferId, source)` on every hold, `assignCase`, `decideCase(trx, ctx, caseId, decision, reason)` where release = first-line where the tenant allows (CF-08), reject/freeze/unfreeze = MLRO only, `autoRefund` after reject unless frozen (Task 5), SLA timers 24 h first-line / 72 h MLRO (Task 1), `rescreen(trx, ctx, transferId)` for incomplete holds (OQ-76) so an incomplete hold can be re-screened and then decided, automatic replay of a dead-lettered screening (OQ-75). **Out of scope (stated):** rules engine P8-02, risk scoring P8-04, ongoing monitoring P8-05, person matching P8-06.

- [ ] **Step 1: Failing tests**: `rule 12 a customer and a non-MLRO staff member never see a case, reason or SAR`, `a hold opens exactly one case`, `incomplete hold: re-screen then decide`, `reject → REFUND_PENDING and a refund is made; freeze → no refund`, `SLA breach raises an alert once`, `audit on every decision`, pgTAP isolation.
- [ ] **Step 2–4. Step 5: Commit** `P8-03: compliance cases, MLRO decisions and re-screening`.

---

### Task 9: Telling the customer (C11-03, C11-04, P12-01)

**Files:** customer-web `/transfers/[id]/receipt` (M16), "action needed" screens M19/M20 wiring, tracking page rows (expected by, fee, rate), mock messaging templates; tests.

**Interfaces:** Consumes events from Tasks 1–8. Produces notification templates (mock outbox) for: payment received, taking longer, action needed, refund started, refund done, failed at the bank; receipt data from the ledger and quote snapshot, never from compliance tables.

- [ ] **Step 1: Failing tests**: `BR-TX-02 the receipt shows amounts, fee, rate and reference from the quote snapshot`, `Review-5 no notification, label or receipt for a held, rejected or frozen transfer mentions compliance (Under review only)`, `taking longer notice at 24 h`, `every state in 07 §1.1 has a customer label and an action list`, a11y check on the new screens. **Step 2–4. Step 5: Commit** `C11-03, C11-04, P12-01: receipt, notifications and failure screens`.

---

### Task 10: Reconciliation v1 (P13-01, P13-02)

**Files:** migration `recon` tables (RLS forced, pgTAP isolation), `modules/reconciliation/*`, mock statement importer, console list of unmatched items; tests.

**Interfaces:** Produces `importStatement(source, rows)`, `matchStatement(...)` (exact on reference, then amount + date ± 1 day + counterparty), unmatched items surfaced to Ops, `SUSPENSE_UNMATCHED` items linked to unmatched statement lines. **Out of scope:** CAMT.053 and real partner importers (live connector work).

- [ ] **Step 1: Failing tests**: `a statement line with our reference matches its journal`, `a line with no match appears as unmatched and as suspense if posted`, `a difference between ledger and statement raises an alert`, `importing the same statement twice changes nothing`. **Step 2–4. Step 5: Commit** `P13-01, P13-02: reconciliation v1 on mock statements`.

---

### Task 11: Demo scene 3, journey tests and handover

**Files:** `e2e/transfer-journey.spec.ts` (new journeys), `docs/demo/transfer-journey.md`, seeds, `pnpm demo:reset` unchanged.

- [ ] **Step 1:** Add journeys: (a) payout fails at the bank (amount ending .13), customer corrects the recipient and it completes; (b) same, customer chooses a refund and sees Refunded; (c) late capture lands in suspense and is refunded; (d) a held transfer becomes a case, MLRO rejects, customer is refunded.
- [ ] **Step 2:** Add scene 3 to the presenter script with a step-up code step, what is real vs mock, and the remaining limits.
- [ ] **Step 3:** Run the whole suite (unit, integration, pgTAP, isolation, e2e) and a ledger invariant check after the journeys.
- [ ] **Step 4:** Final whole-branch review; list remaining OQs (live-only items: real providers, limits, Finance decisions OQ-17, tolerance, OQ-78).
- [ ] **Step 5: Commit** `P22-05: failure journeys in the demo`.

---

## Order, size and risk

| # | Task | Size | Needs | Risk |
|---|------|------|-------|------|
| 1 | Timers, dead-letter replay | L | — | medium |
| 2 | SCA step-up | L | — | high (touches sign-in) |
| 3 | Late settlement, unconfirmed cards | M | 1 | high (money) |
| 4 | Refund and suspense postings | M | — | high (ledger; ask before any template change) |
| 5 | Refund execution | L | 2, 4 | high |
| 6 | Unmatched and duplicate captures | M | 1, 4, 5 | high |
| 7 | Payout failure, return, missing | L | 1, 2, 4, 5 | high |
| 8 | Compliance case | L | 1, 2, 5 | high (rule 12) |
| 9 | Customer comms | M | 3–8 | medium |
| 10 | Reconciliation v1 | M | 4, 6 | medium |
| 11 | Demo scenes and handover | S | all | low |

Tasks 1, 2 and 4 are independent and could run in parallel lanes; the rest follow the order. Estimate: about 18–24 working days for one builder agent with per-task review, as with the demo, plus time waiting on your merges.

## Decisions needed from you before building

1. **Port for refunds to a bank account** (Task 5): the spec names no port for "payout to source" for bank/open-banking payments. Default: add `RefundToSourcePort` with an offline mock, no live adapter. Needs your OK (CLAUDE.md: ask before adding scope).
2. **Requote tolerance** (Task 3, BR-TR-12) and **fee refunded after FX** (Task 5, OQ-17): no value in the specs. Default: placeholders, the demo may use stated demo values (say so in the script), never as defaults.
3. **Scope of Task 8:** minimal case management only; rules engine and risk scoring stay out. Confirm.
4. **Live-only open questions stay open:** OQ-74, OQ-78 live provider amount, OQ-79(f) partner tariff, `Finance / MLRO` items.
