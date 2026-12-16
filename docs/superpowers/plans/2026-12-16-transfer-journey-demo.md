# Money Transfer Journey (Stakeholder Demo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A GBP → NGN transfer runs from "Send" to "Delivered" on a local machine, visible to the customer and to staff, with fake data and mock providers only.

**Architecture:** Each step after payment is a pgmq consumer: it reads an outbox event, moves the transfer through the state machine, posts the ledger journal, and writes the next outbox event. Payout uses a new port with an offline mock. The two web apps replace their sample transfer data with new read APIs.

**Tech Stack:** As in CLAUDE.md (Hono, Kysely, Supabase local, Next.js 15, Vitest, pgTAP, Playwright). No new dependencies.

**Spec:** `docs/specs/07-state-machines.md` §0–1, §3–4 · `10-ledger-and-money-flows.md` §2–3 · `11-api-spec.md` §3 · `12-integrations-and-connectors.md` §2, §6 · screens W02, W04, W06, M15, M16, T01, T02, T05.

## Global Constraints

- Money is `bigint` minor units plus ISO currency; rates are `decimal.js` / `NUMERIC(24,12)`. Never JS `number`.
- Ledger posts only through `LedgerService.post()` using the templates in spec 10. Journal idempotency key: `{EVENT_TYPE}:{referenceId}[:{attempt}]`.
- Transfer status changes only via `transferTransition()`, with `version` check, `last_event`, and an outbox row in the same transaction.
- Every consumer is idempotent and re-checks the current state first (CLAUDE.md rule 6).
- Never auto-retry a payout whose status is unknown (rule 7).
- FX is booked only after funds are received and checks pass (rule 8).
- Customers never see compliance reasons; a held transfer reads "Under review" (rule 12).
- Every new tenant table: `tenant_id`, `app.enable_tenant_rls()`, pgTAP isolation test, same PR.
- Providers only through ports in `modules/integrations/ports`, each with an offline mock refused in production.
- One story per branch and PR, squash merge, a human merges. Target < 400 changed lines.
- No ledger template changes, no new dependency, no change to CLAUDE.md rules without asking.

## Demo scope (assumptions to confirm)

In: one corridor (GBP → NGN bank), debit-card pay-in, automatic checks, one compliance hold with staff release, automatic FX and payout, live tracking, staff transaction view. Runs on one laptop.

Out (later phases): pay by bank, wallet pay, refunds, failed/returned payouts, sign-up and KYC, business onboarding, notifications by email/SMS, mobile, dashboard money figures, hosted (staging) demo.

## Where the code stops today

| Step | State today |
|---|---|
| Quote, recipient, create transfer | Works against the API |
| Pay | The **Pay** button on Send shows "no payments yet"; `/send/pay/card` is not linked |
| Payment captured → transfer | Intent is captured, but the transfer stays `AWAITING_PAYMENT` |
| Worker | `worker/consumers.ts` is empty; `JOB_TOKEN_SECRET`, `CRON_SECRET` and the drain URL are not set locally |
| Ledger pay-in, FX, payout | No posting templates in use; no screening, FX or payout modules; no payout port |
| Transfer lists, tracking, staff view | Sample data |

## Review Focus

1. The same event delivered twice: one journal, one state change, one payout.
2. Customer pays, then cancels or double-clicks Pay: one capture; a paid transfer cannot be cancelled into a lost payment.
3. A step crashes between the provider call and recording the result: the re-run asks the provider by our reference and never submits a second payout.
4. A held transfer: neither the API response nor the screen reveals the reason to the customer.
5. A staff member of another tenant, or another customer, asks for the transfer: 404.

## Schedule and order

| # | Task | Story | Size | Needs |
|---|---|---|---|---|
| 1 | Worker runs locally | P22-03 | S | — |
| 2 | Payment moves the transfer and posts P-01 | C8-02 / P4-01 | M | 1 |
| 3 | Pay button reaches card payment | C7-07 / C8-05 | S | 2 |
| 4 | Checks: screening, hold | P8-01 | L | 2 |
| 5 | FX booking (P-03) | P4-01 | M | 4 |
| 6 | Payout port, mock, submit and complete (P-05, P-06) | P4-01 | L | 5 |
| 7 | Customer transfer read API | C11-01, C11-02 | M | — |
| 8 | Website: activity, home, tracking on real data | C11-01, C11-02 | M | 7 |
| 9 | Staff transfer read API | T3-01, T3-02 | M | — |
| 10 | Console on real data, release a held transfer | T3-01..T3-03 | L | 4, 9 |
| 11 | Demo data, end-to-end test, demo script | — | M | all |

Sizes: S ≈ half a day, M ≈ 1 day, L ≈ 2 days of one engineer with Claude Code, review included. Total about 13 working days; about 8 with tasks 7–10 run in a second lane. These are estimates, not commitments.

**Milestones for stakeholders:** M1 (tasks 1–3) pay and see "Payment received". M2 (4–6) reaches "Delivered". M3 (7–10) both screens real. M4 (11) rehearsed demo.

---

### Task 1: Worker runs locally

**Files:**
- Modify: `.env.example`, `supabase/seed.sql` (Vault secrets `jobs_drain_url` = `http://host.docker.internal:3002/internal/jobs/drain`, `jobs_token_secret`, local values only)
- Modify: `apps/api/src/server.ts` (local-only drain every 5 s as the safety net Vercel Cron provides in deployed environments)
- Test: `apps/api/src/worker/local-drain.test.ts`

**Interfaces:**
- Produces: `startLocalDrain(options: { run: () => Promise<unknown>; intervalMs: number; env: string }): () => void` — returns a stop function; does nothing unless `env === 'mock'`.

- [ ] Test `runs the drain on the interval in mock mode` (fake timers: 2 runs after 10 000 ms with `intervalMs: 5000`) and `never starts outside mock mode` (0 runs). Also `does not overlap a run that is still going` (1 run while the first promise is pending).
- [ ] Run `pnpm test local-drain` → FAIL; implement; → PASS.
- [ ] Manual check: with `pnpm dev` running, a transfer's outbox event appears in `jobs.job_run`.
- [ ] Commit `feat(P22-03): worker runs on the local stack`.

### Task 2: Payment moves the transfer and posts P-01

**Files:**
- Create: `apps/api/src/modules/transfers/advance.ts`, `apps/api/src/modules/transfers/on-payment.ts`, `supabase/migrations/<new>_route_payment_events.sql`
- Modify: `apps/api/src/worker/consumers.ts`, `apps/api/src/modules/transfers/index.ts`
- Test: `apps/api/src/modules/transfers/on-payment.integration.test.ts`

**Interfaces:**
- Produces: `advanceTransfer(trx, ctx, transferId: string, event: TransferEvent, to: TransferStatus, reason?: string): Promise<{ from: TransferStatus; to: TransferStatus } | null>` — locks the row, returns null if the move is not allowed from the current state, writes the outbox event and audit. Tasks 4–6 and 10 use it.
- Produces: consumer `transfer.on-payment` for `payment.captured` and `payment.failed`, queue `q_transfers`.

- [ ] Tests: `captured payment moves the transfer to FUNDS_RECEIVED and posts P-01` (history shows `payInInitiated` then `fundsSettled`; journal `PAYIN_SETTLED:{transferId}` Dr `PAYIN_CLEARING:{PROVIDER}:GBP` / Cr `TRANSFER_PAYABLE:{tenantId}:GBP`, both = transfer total); `the same event twice posts one journal`; `a failed payment returns the transfer to AWAITING_PAYMENT`; `capture for a cancelled transfer changes nothing and logs alert transfer.payment_after_cancel`; `capture for a smaller amount than the total does not move the transfer`.
- [ ] Close the gap before the consumer runs: `payments` exports `hasLivePayment(trx, purposeId: string): Promise<boolean>` (intent CAPTURED, AUTHORISED or REQUIRES_ACTION) and `cancelTransfer` refuses with `INVALID_STATE_TRANSITION`. Test `cancel is refused once the payment is captured`.
- [ ] Run `pnpm test:integration on-payment` → FAIL; implement; → PASS.
- [ ] Add route rows for both event types in the migration; `pnpm db:reset && pnpm test:db && pnpm test:isolation`.
- [ ] Commit `feat(C8-02): a captured card payment funds the transfer`.

The lock-expired and requote branches of `fundsSettled` (BR-TR-12) are out of demo scope: log alert `transfer.settled_after_lock` and continue to `FUNDS_RECEIVED` only when `CONNECTOR_MODE=mock`; record as an open item in `docs/specs/21-open-questions.md`.

### Task 3: Pay button reaches card payment

**Files:**
- Modify: `apps/customer-web/src/components/send/locked-panel.tsx`, `apps/customer-web/src/app/(app)/send/pay/card/page.tsx`
- Test: `apps/customer-web/src/components/send/locked-panel.test.tsx`

**Interfaces:**
- Produces: `cardPayHref(t: { id: string; totalMinor: bigint; recipientName: string }): string` = `/send/pay/card?transfer={id}&total={totalMinor}&to={name}` in `apps/customer-web/src/lib/pay/params.ts`.

- [ ] Tests: `Pay by card goes to the card page for this transfer`; `pay by bank and wallet still say not available`.
- [ ] After payment, `doneHref` is `/transfers/{id}`. Demo default method on Send is card.
- [ ] Confirm the server takes the amount from the transfer, not from the `total` query value; add `a tampered total does not change the amount charged` to `customer-cards.integration.test.ts` if it is not covered.
- [ ] `pnpm test locked-panel` → PASS. Commit `feat(C7-07): Send money leads to card payment`.

### Task 4: Checks — screening and hold

**Files:**
- Create: `apps/api/src/modules/integrations/ports/screening.ts`, `apps/api/src/modules/integrations/mocks/screening.ts`, `apps/api/src/modules/compliance/{index,screen-transfer}.ts`, `supabase/migrations/<new>_compliance_screening.sql`, `supabase/tests/<new>_screening_isolation.sql`
- Test: `screen-transfer.integration.test.ts`, `screening.test.ts`

**Interfaces:**
- Produces: `ScreeningPort.screenPerson(req: { ref: string; name: string; country: string }): Promise<{ outcome: 'CLEAR' | 'POTENTIAL_MATCH' }>`; mock returns `POTENTIAL_MATCH` when the surname is `Sanction` (12 §6).
- Produces: table `compliance.transfer_check (id, tenant_id, transfer_id unique, outcome, decided_by, decision_reason, decided_at)`; `releaseHold(trx, ctx, transferId, reason: string)`; consumer `compliance.screen-transfer` on the event written when the transfer reaches `FUNDS_RECEIVED`.

- [ ] Tests: `clear names end at READY_FOR_FX`; `surname Sanction ends at ON_HOLD with a check row`; `a provider error leaves the transfer in SCREENING for retry, never READY_FOR_FX`; `the customer view of a held transfer says underReview and carries no reason`; `a second delivery screens once`.
- [ ] Red → implement → green; `pnpm test:db`, `pnpm test:isolation`, `pnpm lint` (module boundaries).
- [ ] Commit `feat(P8-01): screen transfers and hold potential matches`.

This is the demo slice of P8-01. Rules engine, cases, risk scoring and MLRO workflow (P8-02..06) are not included.

### Task 5: FX booking (P-03)

**Files:**
- Create: `apps/api/src/modules/integrations/ports/fx-trade.ts`, `.../mocks/fx-trade.ts`, `apps/api/src/modules/fx/{index,book-fx}.ts`, `supabase/migrations/<new>_fx_trade.sql`, pgTAP isolation test
- Test: `book-fx.integration.test.ts`

**Interfaces:**
- Produces: `FxTradePort.book(req: { clientRef: string; sell: Money; buy: Money }): Promise<{ status: 'BOOKED' | 'FAILED'; rate: string; providerRef: string }>` and `get(clientRef: string)`; `clientRef` = `FX-{transferId}`.
- Produces: table `fx.fx_trade` with unique `client_ref`; consumer `fx.book` on `READY_FOR_FX`.

- [ ] Tests: `books once and moves to FX_BOOKED`; `posts P-03 and the trade legs so FX_TRADING nets to zero`; `deferred revenue equals fee plus both FX margins from the quote snapshot`; `a re-run after a crash calls get() and does not book again`; `a failed booking leaves the transfer in READY_FOR_FX and alerts`.
- [ ] Red → implement (record the `REQUESTED` row and commit before calling the provider, 07 §0) → green.
- [ ] Commit `feat(P4-01): book FX after checks pass`.

The worked example in spec 10 §3 is the fixture: £500 send, £3 fee, ₦988,000.

### Task 6: Payout (P-05, P-06)

**Files:**
- Create: `apps/api/src/modules/integrations/ports/payout.ts`, `.../mocks/payout.ts`, `apps/api/src/modules/payouts/{index,submit-payout,check-payout}.ts`, `supabase/migrations/<new>_payout_attempt.sql`, pgTAP isolation test
- Modify: `supabase/seed.sql` or `apps/api/scripts/seed-sample-customers.ts` (opening prefund journal through `LedgerService.post`, template P-04)
- Test: `submit-payout.integration.test.ts`

**Interfaces:**
- Produces: `PayoutPort.submit(req: { payoutRef: string; amount: Money; recipient: { bankCode: string; accountNumber: string; name: string }; narration: string }): Promise<{ status: 'ACCEPTED' | 'REJECTED' | 'UNKNOWN'; partnerRef?: string }>`, `getStatus(payoutRef): Promise<'PENDING' | 'SUCCEEDED' | 'FAILED' | 'NOT_FOUND'>`; mock magic amounts as in 12 §6.
- Produces: `payout.payout_attempt` with a partial unique index (one non-terminal attempt per transfer); `payoutRef` = `PO-{transferId}-{attemptNo}`.

- [ ] Tests: `accepted payout reaches COMPLETED, posts P-05 and P-06, recognises revenue`; `UNKNOWN moves to PAYOUT_PENDING_CONFIRMATION and polls, submit called exactly once`; `re-run with a SUBMITTING attempt queries by reference`; `REJECTED moves to PAYOUT_FAILED and releases per P-07`; `insufficient prefund moves to AWAITING_LIQUIDITY and posts nothing`.
- [ ] Red → implement → green.
- [ ] Manual check: a card payment on the running app reaches `COMPLETED` within about 30 s with no action.
- [ ] Commit `feat(P4-01): pay out to the Nigerian bank and complete the transfer`.

The mock succeeds after a short delay (setting for the demo, default 10 s) so stakeholders can see the stages change.

### Task 7: Customer transfer read API

**Files:**
- Create: `apps/api/src/modules/transfers/customer-queries.ts`
- Modify: `apps/api/src/http/routes/customer-transfers.ts`, `packages/api-contract` (generated)
- Test: `customer-transfers.integration.test.ts`

**Interfaces:**
- Produces: `GET /v1/customer/transfers?limit&cursor&filter&q` → `pageSchema(customerTransferSchema)`; `GET /v1/customer/transfers/{id}` → `customerTransferSchema` plus `timeline: { label: CustomerStatusLabel; at: string }[]`. Shapes exactly as `apps/customer-web/src/lib/api/schemas.ts`.

- [ ] Tests: `lists only the caller's transfers, newest first`; `IN_PROGRESS / NEEDS_YOU / DONE filter by state`; `another customer's id is 404`; `held transfer shows underReview and no raw status`; `cursor returns the next page without repeats`.
- [ ] Red → implement → green; `pnpm api:generate`. Commit `feat(C11-01): customer transfer list and detail API`.

### Task 8: Website on real transfer data

**Files:**
- Modify: `apps/customer-web/src/lib/api/transfers-source.ts`, `.../(app)/transfers/page.tsx`, `.../(app)/home/page.tsx`, `.../(app)/layout.tsx`, `.../(app)/send/page.tsx`, `.../api/transfers/export/route.ts`
- Create: `.../(app)/transfers/[id]/page.tsx` (tracking, M15/M16), API routes for profile and limits (`GET /v1/me/profile`, `GET /v1/me/limits`) with tests
- Test: `transfers-source.test.ts`, page test for the tracking screen

**Interfaces:**
- Consumes: Task 7 routes; existing `GET /v1/customer/wallets`.
- Produces: `listTransfers(params)`, `getTransfer(id)` in `transfers-source.ts`.

- [ ] Tests: `uses the API when NEXUS_API_URL is set`; `tracking shows the stages in order and Delivered at the end`; `tracking refreshes until the state is terminal` (poll every 3 s; stops when `customerStatus.terminal`).
- [ ] Remove the "sample data" sidebar note when `NEXUS_API_URL` is set.
- [ ] Red → implement → green. Commit `feat(C11-02): track a transfer on the website`.

If over 400 lines, split into list/home and tracking PRs.

### Task 9: Staff transfer read API

**Files:**
- Create: `apps/api/src/modules/transfers/tenant-queries.ts`, `apps/api/src/http/routes/tenant-transfers.ts` + integration test

**Interfaces:**
- Produces: `GET /v1/tenant/transfers?limit&cursor&filter&q&customerId` and `/{id}`, shapes exactly as `tenantTransferSchema` / `tenantTransferDetailSchema` in `apps/console/src/lib/api/schemas.ts`; permission `tenant.transfer.read`.

- [ ] Tests: `lists the tenant's transfers`; `another tenant's transfer is 404`; `staff without the permission get 403`; `AAL1 session is refused`; `compliance reason is absent for non-MLRO`; `detail view writes an audit event`.
- [ ] Red → implement → green; `pnpm api:generate`. Commit `feat(T3-01): staff transfer list and detail API`.

### Task 10: Console on real data, release a held transfer

**Files:**
- Modify: `apps/console/src/lib/api/tenant-api.ts` (HTTP source for transfers), `customers-source.ts` (`transfersOf`), transactions page and `transfer-detail.tsx`
- Create: `POST /v1/tenant/transfers/{id}/release` in `tenant-transfers.ts`
- Test: route integration test, component test

**Interfaces:**
- Consumes: `releaseHold()` (Task 4), Task 9 routes.
- Produces: body `{ reason: string }` (min 10 chars), `Idempotency-Key` required; `RELEASE` appears in `actions` only for staff with the release permission.

- [ ] Before coding: check in `04c` and spec 03 who may release a hold and whether it needs two-person approval. If it does, use the approval service and demo with two staff accounts (add one to the seed).
- [ ] Tests: `release moves ON_HOLD to READY_FOR_FX and audits the reason`; `without permission 403 and no action offered`; `releasing a transfer that is not held is refused`; `same Idempotency-Key releases once`.
- [ ] Red → implement → green. Commit `feat(T3-03): review and release a held transfer`.

Overview dashboard figures stay sample data for this demo; label that page "sample figures".

### Task 11: Demo data, end-to-end test, demo script

**Files:**
- Create: `e2e/transfer-journey.spec.ts`, `docs/demo/transfer-journey.md`, `scripts/demo-reset.sh` (reset, seed, check services)
- Modify: seed script (recipient `Test Sanction` for the hold scenario)

- [ ] E2E `customer sends, pays and sees Delivered; staff see it Completed`.
- [ ] E2E `held transfer: customer sees Under review, staff release it, it completes`.
- [ ] Demo script: logins, test card numbers, the two scenarios, what is mocked, what is not built.
- [ ] Rehearse from `scripts/demo-reset.sh` twice on a clean database; both runs pass.
- [ ] Commit `test: end-to-end transfer journey and demo script`.
