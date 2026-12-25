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
| 10. Reconciliation v1 | P13-01, P13-02 | Separate branch, on its own PRs #148-#150, not in this stack. Its open questions are all in OQ-96 (see Finance and Tech lead below). |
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

### Go-live blockers at a glance

These must be closed before any live money moves. Each one is repeated under its owner below.

- **I-4 (final review, new; OQ-96 (i), (j)): no acquirer settlement sweep.** Nothing moves settled card money from
  `PAYIN_CLEARING` to `SAFEGUARD_BANK`, so reconciliation can count card money twice (once in clearing,
  once on the bank statement). Fixed partly in #149 (Task 10); the sweep itself is not built. Finance and
  Tech lead.
- **I-3 (final review, new): a refund could double a late payout.** A payout reference replaced after
  "not found" can still be paid for `payout.late_watch_hours`. Fixed in #147: no refund is offered or
  made while that watch runs (OQ-88 g). Still a blocker: a late payment the watch sees is only alerted
  and not recorded, so once the window ends a refund is offered again even though the old reference was
  paid (Ops must act inside the window). After the watch, only the partner statement shows a late
  payment, and the 72 h value is a Placeholder.
- **OQ-88 (b)** the returned-payout reversal posting needs Finance sign-off; **OQ-88 (n)** the MLRO
  cannot stop a corrected recipient's matched payout (release only).
- **OQ-86 (d), OQ-88 (f)** no route or screen for the second approver; **OQ-90 (d)** no step-up on MLRO
  decisions; **OQ-91** no payer-name matching; **OQ-87 (b), (c), (d)** card amount, retry and Ops
  refund of held suspense money (a frozen transfer's duplicate capture stays there, OQ-87 j);
  **OQ-87 (a)** Finance sign-off of `UNMATCHED_REFUND_OWED` / `UNMATCHED_REFUND_SETTLED`; **OQ-87 (e)**
  holiday calendar; **OQ-85** refund posting decisions; **OQ-79** live payout partner.
- **OQ-75, OQ-76, OQ-77** dead-letter replay, screening and FX booking are still demo slices (status in
  21); **OQ-82** no void at the acquirer; **OQ-83** step-up leftovers; **OQ-84 (4)** no acquirer capture
  time on the card port.
- **OQ-96** reconciliation v1 (Task 10): clearing suspense to a customer is not built, and the
  single-person suspense override needs Finance's decision.
- Go-live items: **OQ-74** customers can read audit events, **OQ-99** complaints contact,
  **OQ-98** messaging (live provider must dedupe on `notify-<id>`), **OQ-100** receipt gaps, **OQ-101** accessibility tooling, **OQ-103** demo decisions (stray-capture
  notice).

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
- **OQ-88 (b)** **Blocker:** a returned payout is posted as a reversal of P-06 (no template in spec 10):
  Finance sign-off before live. **OQ-88 (c)** a refund after a failed payout is treated as the
  provider's fault (fee back).
- **I-4 (final review)** **Blocker:** no acquirer settlement sweep from `PAYIN_CLEARING` to
  `SAFEGUARD_BANK`, so reconciliation can count card money twice; fixed partly in #149.
- **OQ-96 (a), (d)** Reconciliation v1: the matching window `recon.match_window_business_days` (1,
  Placeholder) and whether the suspense override needs a second approver; clearing suspense to a
  customer (S10-04) is not built (**blocker**).
- **OQ-84** `payments.card_unconfirmed_minutes`, `payments.card_unconfirmed_max_hours` and
  `limits.requote_tolerance_bps` (with Product).
- **OQ-79 (f)** The partner fee (₦50.00) and payout delay are mock configuration, not a tariff.

### MLRO

- **OQ-90 (a)** The SLA clocks (24 h first line, 72 h MLRO) and the 30-minute screening replay are
  Placeholders, and their change control is not agreed.
- **OQ-90 (b), (c), (o)** Only the MLRO reads cases and reasons; reject, freeze and unfreeze are MLRO
  only; first line never releases a screening match (it hands on). To confirm.
- **OQ-90 (d)** **Blocker:** no step-up on the MLRO's decisions (a platform step-up is needed).
- **OQ-88 (n)** **Blocker:** a corrected recipient that matches screening can only be released; there is
  no reject or freeze move from FX_BOOKED, so the MLRO cannot stop that payout (spec 07 change, with
  Product). The money is held meanwhile.
- **OQ-76** **Blocker:** screening is still a slice: no rules, manual-approval threshold or match records
  (P8-02, P8-04..06).
- **OQ-91** Payer-name matching (BR-PI-04) is not built (with the Tech lead). **Blocker** for live pay-in.
- **OQ-103 (a)** The demo story of scene 2 (first line hands on, the MLRO releases). Go-live item.

### Product

- **OQ-86 (i)** "A refund in any currency other than GBP always needs a second approver" is a builder
  invention: sign off or drop.
- **OQ-88 (d)** BR-TR-25 "else the current rate" is not built: if the naira is no longer held, Ops decide.
- **OQ-88 (j)** The failure screen (M20) does not show the refund amount.
- **OQ-97** Topping up a short payment is not built (refund only).
- **OQ-98** Messaging leaves out stored address/body, delivery webhooks, preferences, inbox, other
  business members, the template library, and expired/cancelled notices.
- **OQ-100** Go-live item: no receipt PDF, no bank reference, no refund confirmation document.
- **OQ-103 (c)** Go-live item: whether, and how, the payer is told that a stray capture was refunded.
- **OQ-99** Go-live item (Client compliance): the complaints contact on the receipt is a `[PLACEHOLDER]`.

### Ops

- **OQ-87 (e)** A UK bank-holiday calendar (refunds of unmatched money count weekends only).
- **OQ-87 (c), (d)** No retry tool for a refused unmatched refund, and no refund or match path for another
  customer's payment held in suspense. **Blockers** for live pay-in.
- **OQ-86 (k), (l), (n)** No Ops tool for a refund still unknown after 78 checks, or for a refund the
  job refused after its liability was posted. Alerts are log lines only (no alert pipeline).
- **OQ-88 (d), (g), (k), (l)** Ops decide when the naira is no longer held, reconcile a payout that is
  paid after "not found", decide after a second FX refusal, and restart payouts waiting for liquidity.
- **I-3 (final review)** **Blocker:** while a replaced payout reference is watched (`payout.late_watch_hours`,
  72, Placeholder) no refund is offered or made (fixed in #147, OQ-88 g); after the watch only the partner
  statement shows a late payment.
- **OQ-75, OQ-77 (b)** **Blockers:** Ops have no route or screen to replay a dead-lettered message
  (`replayDeadLetter` exists as a service only); a second dead-lettered screening, and any dead-lettered
  FX booking, wait with a log alert.
- **OQ-86 (d), OQ-88 (f)** **Blockers:** the second approver of a refund above the threshold and of
  "payout not found" has no route or screen; those stay waiting (fail closed).

### Tech lead

- **OQ-74** Go-live item: customers can read audit events under RLS; add a restrictive policy before
  release.
- **OQ-79** Payout is a slice of the live flow: confirm the reference format and the partner's statuses
  with the live partner. **Blocker** for live connectors.
- **OQ-75, OQ-77** **Blockers:** status in 21 (built: one automatic screening replay, one staff re-book;
  not built: a replay route, booking replay, a treasury rule for currency booked after a cancel).
- **OQ-82** **Blocker:** the card port has no void, so an authorised payment of an expired transfer is
  not undone at the acquirer (a later capture is refunded from suspense).
- **OQ-83** **Blocker:** step-up rows are never cleaned up, the code hash is unkeyed (HMAC with a Vault
  key), and previews cannot read the mock code.
- **OQ-84 (4)** **Blocker:** the card port gives no acquirer capture time, so `captured_at` is our own
  processing time and a late webhook can make an in-time capture look late.
- **OQ-96 (b), (e)** Reconciliation v1 reconciles the safeguarding bank only, through a mock
  `AccountsPort`; platform routes have no `Idempotency-Key` store.
- **OQ-87 (b), (h), (i)** The card port must report the captured amount (**blocker**); the payment
  timer's 300 s / 12 recheck values are invented; align `failed()` with the payment window.
- **OQ-88 (a), (h)** `payout.call_timeout_seconds` (30, Placeholder); a live return feed.
- **OQ-101** Go-live item: accessibility; axe-core is a new dependency (colour contrast is not checked).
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
