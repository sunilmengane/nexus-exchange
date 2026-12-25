# Handover: transfers that fail safely (local, mock connectors)

What the fail-safe plan (`docs/superpowers/plans/2026-12-18-fail-safe-transfers.md`) built, what is still
open and who has to answer it. The presenter script is `transfer-journey.md` (scene 3 shows the
failures). Everything here runs on fake data and mock providers only; nothing has met a real bank,
acquirer, screening provider or email service.

## 1. What is built

| Task | Story ids | What it does |
| --- | --- | --- |
| 1. Timers, dead-letter replay | P4-03 | Delayed queue messages for the payment timeout, decision timeout, "taking longer" and hold clocks; a dead-lettered message can be replayed once. |
| 2. Step-up | P1-03 | A one-time emailed code before paying, adding a recipient, releasing a hold and the tenant payout actions (mock outbox in the demo). |
| 3. Late settlement, unconfirmed cards | C7-09, C11-04 (OQ-69, OQ-71, OQ-73) | A payment that lands after the quote lock is re-priced or kept within the tolerance (BR-TR-12); a card attempt with no answer is asked about by our reference, never charged twice. |
| 4. Refund and suspense postings | P3-01 | Ledger postings for refunds before and after FX (P-08, P-09) and for money that funds nothing (P-12). |
| 5. Refund execution | P6-04, T3-05 | The refund job: one refund per reference, sent outside a transaction, polled, never repeated when the answer is unknown; maker-checker above £1,000. |
| 6. Unmatched and duplicate captures | P6-02 | A late, duplicate, wrong-amount or stray capture goes to suspense, never funds a transfer, and is refunded to the card after `payments.unmatched_refund_days` (5 business days). |
| 7. Payout failure, return, missing | P4-01, P4-04, C11-04 | The bank refuses or returns a payout: the customer corrects the recipient (a new attempt, same naira, re-screened) or takes a full refund; staff can retry, re-book FX once, or propose "payout not found" for a second person. |
| 8. Compliance case | P8-03 | Every hold opens one case with an SLA clock; first line may release rule holds or hand on; the platform MLRO releases, rejects (with refund), freezes or unfreezes in the console queue `/admin/compliance/queues`. |
| 9. Customer comms | C11-03, C11-04, P12-01 | Receipt, fee/rate/expected-by rows, the action-needed screens (failed payout, short payment), and email/SMS notices that never mention compliance. |
| 10. Reconciliation v1 | P13-01, P13-02 | Separate branch (PRs #148-#150), not in this stack. Its open questions (OQ-89, OQ-92 to OQ-96) are listed with that branch. |
| 11. Demo scene 3, journeys, handover | P22-05 | Scene 3 in the presenter script, four failure journeys in `e2e/failure-journeys.spec.ts`, scene 2 rewritten for the MLRO, the ledger invariant check, this note. |

**How it was checked (Task 11, 2026-12-25).** `pnpm test:e2e:journey` plays scenes 1, 2 and the four
failure journeys of scene 3 against production builds, the worker and the local database (9 tests
including the three sign-ins, all green). Then `scripts/ledger-invariants.sql` (read-only) checks that
every journal balances, every journal has two or more lines, the kept balances equal their lines, no
transfer is both refunded and paid out (in the ledger and in its payout attempts), every completed
transfer was paid exactly once, and suspense is empty for every settled stray capture: all 0
violations. Unit, integration and pgTAP results are in the Task 11 report.

**Demo-only tools.** `pnpm demo:jump` (scene 3c) and `e2e/local-db.ts` make waiting queue messages due
now, through psql in the local database container. They post nothing and move nothing themselves. They
are local only, and are not product features (OQ-103 b).

## 2. Open questions by owner

The full wording is in `docs/specs/21-open-questions.md`. "Blocker" means live use must wait for it.

### Finance

- **OQ-17** Fee refund when the customer cancels after FX, or causes a payout failure. Default: fee
  refunded, FX difference borne by the customer.
- **OQ-78** Cost of a trade: cost = receive / Rx, half-even; slippage is the balancing figure; no rounding
  line. With a live dealer, book its reported sell amount.
- **OQ-85 (a)-(e)** Refund postings: rate and rounding of the naira position, where balancing differences
  go, the rates in BR-RF-04/05, pro-rata partial refunds, where P-12 card money sits.
- **OQ-86 (a)-(c)** `refund.fee_refund_after_fx` (true, Placeholder), the £1,000 maker-checker threshold
  and how a non-GBP refund is compared, the refund poll backoff (invented).
- **OQ-87 (a)** The two new journal types `UNMATCHED_REFUND_OWED` and `UNMATCHED_REFUND_SETTLED`:
  **not signed off**.
- **OQ-88 (b), (c)** A returned payout is posted as a reversal of P-06 (no template in spec 10); a refund
  after a failed payout is treated as the provider's fault (fee back).
- **OQ-79 (f)** The partner fee (₦50.00) and payout delay are mock configuration, not a tariff.

### MLRO

- **OQ-90 (a)** The SLA clocks (24 h first line, 72 h MLRO) and the 30-minute screening replay are
  Placeholders, and their change control is not agreed.
- **OQ-90 (b), (c), (o)** Only the MLRO reads cases and reasons; reject, freeze and unfreeze are MLRO
  only; first line never releases a screening match (it hands on). To confirm.
- **OQ-90 (d)** **Blocker:** no step-up on the MLRO's decisions (a platform step-up is needed).
- **OQ-88 (n)** A corrected recipient that matches screening can only be released; there is no reject or
  freeze move from FX_BOOKED (spec 07 change, with Product).
- **OQ-91** Payer-name matching (BR-PI-04) is not built (with the Tech lead). **Blocker** for live pay-in.
- **OQ-103 (a)** The demo story of scene 2 (first line hands on, the MLRO releases).

### Product

- **OQ-86 (i)** "A refund in any currency other than GBP always needs a second approver" is a builder
  invention: sign off or drop.
- **OQ-88 (d)** BR-TR-25 "else the current rate" is not built: if the naira is no longer held, Ops decide.
- **OQ-88 (j)** The failure screen (M20) does not show the refund amount.
- **OQ-97** Topping up a short payment is not built (refund only).
- **OQ-98** Messaging leaves out stored address/body, delivery webhooks, preferences, inbox, other
  business members, the template library, and expired/cancelled notices.
- **OQ-100** No receipt PDF, no bank reference, no refund confirmation document.
- **OQ-103 (c)** Whether, and how, the payer is told that a stray capture was refunded.
- **OQ-99** (Client compliance) The complaints contact on the receipt is a `[PLACEHOLDER]`.

### Ops

- **OQ-87 (e)** A UK bank-holiday calendar (refunds of unmatched money count weekends only).
- **OQ-87 (c), (d)** No retry tool for a refused unmatched refund, and no refund or match path for another
  customer's payment held in suspense. **Blockers** for live pay-in.
- **OQ-86 (k), (l), (n)** No Ops tool for a refund still unknown after 78 checks, or for a refund the
  job refused after its liability was posted. Alerts are log lines only (no alert pipeline).
- **OQ-88 (d), (g), (k), (l)** Ops decide when the naira is no longer held, reconcile a payout that is
  paid after "not found", decide after a second FX refusal, and restart payouts waiting for liquidity.
- **OQ-86 (d), OQ-88 (f)** **Blockers:** the second approver of a refund above the threshold and of
  "payout not found" has no route or screen; those stay waiting (fail closed).

### Tech lead

- **OQ-74** Customers can read audit events under RLS: add a restrictive policy before release.
- **OQ-79** Payout is a slice of the live flow: confirm the reference format and the partner's statuses
  with the live partner. **Blocker** for live connectors.
- **OQ-87 (b), (h), (i)** The card port must report the captured amount (**blocker**); the payment
  timer's 300 s / 12 recheck values are invented; align `failed()` with the payment window.
- **OQ-88 (a), (h)** `payout.call_timeout_seconds` (30, Placeholder); a live return feed.
- **OQ-101** Accessibility: axe-core is a new dependency (colour contrast is not checked).
- **OQ-102** The payout mock's account trigger (ending 0013) used by the demo.

## 3. Live-only items (cannot be finished on mocks)

- Real adapters behind the ports: card acquirer (captured amount, refund webhooks, 3-D Secure), payout
  partner (return webhook or statement, real failure codes, tariff), screening provider, FX dealer
  (reported sell amount, OQ-78), email and SMS providers (delivery webhooks, a second SMS provider), and
  a bank refund adapter (`RefundToSourcePort` has a mock only, OQ-86 g). Credentials from Vault.
- A partner statement and acquirer settlement files for reconciliation (Task 10, separate branch).
- Production values for every Placeholder setting named above, through the settings approval flow.
- The licensed principal's name and FCA reference on the disclosures (still `[PLACEHOLDER]`).

## 4. Known gaps

- MLRO decisions need no step-up yet (OQ-90 d); the demo says so.
- The customer hears nothing about the refund of a late card capture (OQ-103 c); there is no refund
  confirmation document (OQ-100 c).
- The isolation suite (`pnpm test:isolation`) is not scaffolded yet (P22-07); tenant isolation is
  covered by the pgTAP isolation files and the integration tests.
- `supabase test db` hangs on the development machine (its pg_prove container never starts), so pgTAP
  runs through psql inside the database container, under the shared-database lock.
- The journey run takes about 8 to 11 minutes on the development machine, close to the 20-minute stale
  window of the shared-database lock when the reset and seed are added: run it alone.
- Reconciliation (Task 10) is reviewed separately and is not in this stack.
