# Demo: sending money, end to end (local, mock connectors)

Presenter script for the transfer journey: a customer sends money from the UK to Nigeria, pays by card
and sees it delivered (scene 1); a second transfer is held for review, the tenant's staff hand it on and
the platform's MLRO releases it (scene 2); then four transfers go wrong and each one fails safely
(scene 3). Everything runs on one laptop. **Fake data and mock providers only** (`CONNECTOR_MODE=mock`):
no real money, no real bank, no real customer. Total time: about 9 minutes for scenes 1 and 2, about 10
more for scene 3. The handover notes for the fail-safe work are in `handover-fail-safe.md`.

## 1. Before the day (once per laptop)

1. Docker Desktop running. Node 22, pnpm 9 (`pnpm i` once in the repository).
2. `supabase start` (first start downloads images; later starts take under a minute).
3. Env files (all local-only values, see `apps/api/.env.example`; none is committed):
   - `apps/api/.env.local`: the local `DATABASE_URL*` (all on `127.0.0.1`), `SUPABASE_URL`,
     `SUPABASE_PUBLISHABLE_KEY`, `FIELD_ENC_KEY`, `LOGIN_ALIAS_KEY`, `PLATFORM_DOMAIN=nexus.test`,
     `AUTH_HOOK_SECRET`, `CONNECTOR_MODE=mock`, `MOCK_CARD_WEBHOOK_SECRET` and
     `MOCK_CARD_CHALLENGE_URL` (mock card), and the worker pair that makes transfers move on:
     `JOB_TOKEN_SECRET=local-only-fake-job-token-secret-0000` (must equal the secret `supabase/seed.sql`
     stores, so keep exactly that value) and `CRON_SECRET` (any local value of 16+ characters).
     With both set and `CONNECTOR_MODE=mock`, the API drains its work queues every 5 seconds. Without
     them a paid transfer never leaves "Payment received".
   - `apps/customer-web/.env.local` and `apps/console/.env.local`: `NEXT_PUBLIC_SUPABASE_URL`,
     `NEXT_PUBLIC_SUPABASE_ANON_KEY` (`API_URL` and `PUBLISHABLE_KEY` from `supabase status -o env`) and
     `NEXUS_API_URL=http://localhost:3002`.
   - `supabase/.env`: the same `AUTH_HOOK_SECRET` as the API.
4. Optional mock setting: `MOCK_PAYOUT_DELAY_SECONDS` (default 10) is how long the pretend bank takes
   to pay out. Leave it at the default; the timings below assume it.

## 2. Start (15 minutes before the audience)

From the repository root:

```
pnpm demo:reset     # about 1 minute: clean database, sample customers, funded pretend payout partner
pnpm dev            # API :3002, customer website :3000, console :3001 (leave this window open)
```

`pnpm demo:reset` refuses to run unless every database URL it would really use (the shell environment
first, then `apps/api/.env.local`) is on this machine (`localhost`, `127.0.0.1` or `[::1]`), and it stops if
the API is still running (stop `pnpm dev` first). It resets under the shared-database lock script
`supabase-turn.sh`, expected next to the repository folder (`../supabase-turn.sh`); set
`SUPABASE_TURN_SCRIPT` to its path if it lives elsewhere. Without it the reset does not run. It always returns to the
same starting point: one customer, no transfers.

Use the development servers (`pnpm dev`); they start fastest and the warm-up below covers their first-visit compile.

**Two browser windows, side by side (use different addresses so the two sign-ins do not clash):**

| Window | Address | Sign in as |
| --- | --- | --- |
| Customer | `http://localhost:3000` | `tunde.a@mail.test` / `local-customer-only-password` |
| Staff | `http://127.0.0.1:3001` | `grace@nexus.test` / `local-staff-only-password` |
| MLRO (scenes 2 and 3) | `http://127.0.0.1:3001/admin/compliance/queues` in a **private window** (or another browser profile) | `amara.mlro@nexus.test` / `local-mlro-only-password` |

(Fake, local-only logins, published in `apps/api/scripts/seed-sample-customers.ts` and
`supabase/seed.sql`.) All three ask for a 6-digit two-step code after the password. Print it with
`pnpm demo:code customer`, `pnpm demo:code staff` or `pnpm demo:code mlro` (valid for the 30-second
window it shows; a code can be used once per person). The MLRO is platform staff, not the tenant's: a
private window keeps her session apart from Grace's on the same address.

**Second check on sensitive actions (step-up).** Paying a transfer, adding a recipient and releasing a
held transfer from the tenant's panel each ask for one more thing: a 6-digit code that the product emails to the person
("Confirm it is you"). In the demo nothing is really emailed; the message lands in the mock outbox
(`MOCK_OUTBOX_DIR`, default the temp folder's `nexus-mock-outbox`). Print the newest code with
`pnpm demo:code stepup customer` (Tunde) or `pnpm demo:code stepup staff` (Grace), right after the page
asks for it. The code is for that one action, works once, and lasts 5 minutes by default (setting `security.stepup_ttl_seconds`); five wrong codes end it
(the page then offers a new code). It needs `CONNECTOR_MODE=mock` (already in the env file above). The MLRO's decisions in the compliance
queue do **not** ask for a code yet (OQ-90 d, a go-live blocker): say so if asked.

**Warm up** (development servers compile each page the first time, which takes 5 to 10 seconds):
sign in to both windows now, then in the customer window visit Home, Send money, Recipients and Activity once,
and in the staff window visit Overview, Transactions and Customers once, and open the MLRO's queue once.
Then reload Send money.

**Freeze the shared database.** The local Supabase is shared with other working sessions, and
`supabase-turn.sh` in any of them runs a `db reset`, which would wipe the demo mid-scene. After
`pnpm demo:reset` has finished, ask every other session to pause (no `supabase-turn.sh`, no
integration or pgTAP runs, no `supabase db reset`) until the demo is over. The lock cannot hold the
database for you: it is treated as stale after 20 minutes. If anyone resets by mistake, follow
"Anything else" in section 8.

Check before starting: customer window, Activity says "No transfers here yet"; staff window,
Transactions says "0 transfers".

### Morning checklist (the day of the demo)

- [ ] Docker and `supabase start` are running; no other session will reset the database.
- [ ] `pnpm demo:reset` finished cleanly (stop `pnpm dev` before it).
- [ ] One dry run: `pnpm test:e2e:journey` passes (it needs the reset database, so run it, then `pnpm demo:reset` again).
- [ ] `apps/console/.env.local` has `NEXUS_API_URL=http://localhost:3002` (and `apps/customer-web/.env.local` too).
      After `pnpm dev`, the console footer reads "Transfers and customers are real data from the local database ..."; if it
      says "Sample data" the console is not connected: fix the env file and restart.
- [ ] Both windows signed in and warmed up; Activity empty and Transactions at "0 transfers".
- [ ] When you finish each scene in the console, close the transfer panel (Esc or the close button): an open panel keeps
      reading the transfer in the background for up to 10 minutes.

## 3. Scene 1: send, pay, delivered (about 3 minutes)

*Say: "Tunde lives in London and wants to send money to his mother in Lagos."*

1. **Customer window, Home.** Point at the greeting ("Good morning, Tunde"), the balances (£0.00), the
   today's rate (1 GBP = 1,976.00 NGN, from a simulated rate feed) and "Sent in the last 30 days:
   £0.00 of £15,000.00". *Say: "The customer, his limits and his recipients come from the database; the exchange
   rate and the providers behind it are simulated for this demo."*
2. Click **Send money**. Click **Mama Adebayo** (GTBank ending 6785). Type **50** in "You send". Choose the
   reason **Family support**.
   - The right-hand panel shows **Mama gets exactly ₦98,800.00**, fee £3.00, rate 1 GBP = 1,976.00 NGN,
     total £53.00. *Say: "One price, no hidden charges: the rate and the fee are on the screen before he commits."*
   - Pay only by **debit card** and only these amounts (£50 now, £100 in scene 2). Do not open **Pay by bank**
     or **GBP wallet**: they are not connected.
   - The panel says the rate is locked for 15 minutes once he confirms.
3. Click **Confirm and pay · £53.00**. The panel shows the reference (`NX-…`) and "Waiting for your
   payment". Click **Pay by card · £53.00**.
4. On the card page, type: card number **4242 4242 4242 4242**, expiry **12/30**, security code **123**, name
   **Tunde Adebayo**. Click **Pay £53.00**. *Say: "Debit cards only, and no card surcharge."*
   The page now says **Confirm it is you** and asks for a 6-digit code (nothing has been taken yet).
   Run `pnpm demo:code stepup customer`, type the code, click **Confirm**. *Say: "Moving money asks
   for one more proof, a code sent to his email, tied to this payment only."*
5. The transfer page opens and updates by itself (no reloading):
   **Payment received** (a few seconds) -> **Sending to bank** -> **Delivered: ₦98,800.00 delivered**,
   all six steps Done. It takes about 22 seconds from Pay (Sending to bank shows after about 10);
   talk through the steps while it moves:
   payment received, security checks, changed to naira, sent to the bank, delivered.
6. **Staff window, Transactions.** Reload. The row shows the same reference, **Tunde Adebayo (GB)**,
   Mama Adebayo, £50.00, ₦98,800.00, Card, **Delivered**. Click the reference: the panel shows the
   quote ("Your revenue": £0.20), the timeline (each step with who or what did it), the payout attempt
   (partner reference, Accepted) and "Compliance: Checks passed". *Say: "Staff see the same facts,
   plus the revenue and the audit trail."*

## 4. Scene 2: held for review, released by the MLRO (about 4 minutes)

*Say: "Some transfers need a person to look at them. Our screening flags a name that resembles a
sanctions-list entry, and money does not move until the right person decides."*

1. **Customer window, Send money.** Click **Test Sanction** (GTBank ending 4515). Type **100**,
   reason **Family support**. The panel shows **₦197,600.00**. Click **Confirm and pay · £103.00**, then
   **Pay by card**, same card as before (4242 4242 4242 4242, 12/30, 123, Tunde Adebayo), **Pay £103.00**,
   then the emailed code as in scene 1 (`pnpm demo:code stepup customer`).
2. The transfer page shows **Under review** within about 5 seconds of Pay: Payment received is Done,
   **Security checks: Under review**, the rest "Not yet". *Say: "The customer is told only that it is
   under review. He is never told why, and never sees compliance reasons."*
3. **Staff window, Transactions.** Reload. The **On hold** chip shows 1. The new row says **On hold**.
   Click its reference. The panel shows the timeline stopping at "On hold", "Compliance: Under review"
   and **Hand on for review**. There is no Release button: a possible sanctions match is never cleared
   by the tenant's own staff (EC-CO-06), only by the platform's MLRO.
4. In **Reason for handing on** type: `Possible match on the sanctions list: for the MLRO to decide.`
   (10 to 500 characters; kept in the audit log, never shown to the customer). Click **Hand on for
   review**. The form goes away: the hold is now the MLRO's. (No emailed code: handing on moves no
   money.)
5. **MLRO window** (`/admin/compliance/queues`). Reload. The queue lists the case for the same `NX-…`
   reference, "Possible sanctions or PEP match", with its "Decide by" time. Click it. The case shows
   why it was held and what happened so far. In **Reason** type: `Name checked against the list: a
   different person, safe to release.` and click **Release**. The case closes as **Cleared**, with the
   reason. *Say: "The decision, the person and the reason are recorded; the tenant and the customer
   never see the reason."*
6. The money moves on by itself: Sending to bank, then **Delivered** 20 to 30 seconds after the
   release. **Customer window:** the page changes from "Under review" to **Delivered: ₦197,600.00
   delivered**. *Say: "From a held transfer to delivered, with a recorded human decision in between."*

## 5. Scene 3: when things go wrong, the money is safe (about 10 minutes)

*Say: "Real payments fail: a bank refuses an account, a card bank approves too late, compliance says
no. In each case the money is either delivered or given back, never lost and never paid twice."*

Each part starts from the customer window, Send money. The pretend bank refuses the account of the
sample recipient **Bola Adebayo** (GTBank ending 0013): any transfer to Bola fails at the bank. Every
payment asks for the emailed code (**step-up**), as in scene 1: after **Pay £…**, the page says
**Confirm it is you**; run `pnpm demo:code stepup customer`, type the code, click **Confirm**.

**3a. The bank cannot pay the account; the customer fixes it (about 2 minutes).**

1. Send **50** to **Bola Adebayo**, Family support, pay by card **4242 4242 4242 4242** (12/30, 123,
   Tunde Adebayo), then the emailed code.
2. Within about 10 seconds the transfer page shows **Action needed**: "Your money is safe with us. The
   bank couldn't pay this account. Choose what you'd like to do." *Say: "We say no more than 'the bank
   could not pay this account', and the money stays with us."* (Optional: the staff panel shows
   **Payout failed**.)
3. Click **Fix the account details**, then **Send to Mama Adebayo · GTBank ••••6785**. No new payment
   and no new rate: the same naira go to the new recipient, under a new payout reference, after the new
   recipient has been screened.
4. About 20 seconds later: **₦98,800.00 delivered**. *Say: "One transfer, paid exactly once."*

**3b. The same failure; the customer takes the refund (about 2 minutes).**

1. Send **50** to **Bola Adebayo** again (card, code). Wait for **Action needed**.
2. Click **Get a full refund**, then **Refund me**. The page shows **Refund in progress**.
3. About a minute later (the refund goes to the card at once; its status is checked after 60 seconds)
   the page shows **Refunded**. *Say: "The bank's fault, so the fee comes back too: all £53.00 goes
   back to the card."* (Which failures count as the customer's fault, and who then pays the fee, is
   open: OQ-17, OQ-88 c.)

**3c. The card bank approves after the transfer has expired (about 2 minutes, with a time jump).**

1. Send **50** to **Mama Adebayo**, but pay with the card **4000 0000 0000 3220** (12/30, 123), then the
   emailed code. The pretend bank's **Approve this payment** page opens. **Copy its address** and leave
   it.
2. The rate is locked for 15 minutes. Instead of waiting, run `pnpm demo:jump`: it makes the newest
   transfer's waiting timers due now, and the worker runs them within 5 seconds. Open Activity: the
   transfer is **Expired**, and its unfinished card payment is cancelled.
3. Now the card bank approves after all: paste the copied address, click **Approve**. The transfer stays
   **Expired** and nothing is delivered. Behind the scenes the money is put in suspense (it funds
   nothing) and its refund to the card is scheduled 5 business days later
   (`payments.unmatched_refund_days`).
4. Run `pnpm demo:jump` again, and once more about 5 seconds later (for the refund's status check). The
   money is back on the card. *Say: "Money that arrives late or twice never pays a transfer by accident:
   it waits in suspense and goes back."* The customer is not told about this refund yet (section 7).

**3d. A held transfer is rejected by the MLRO; the customer is refunded (about 3 minutes).**

1. Send **100** to **Test Sanction** (card, code). The page shows **Under review**.
2. **MLRO window**: reload the queue and open the new case. In **Reason** type: `Confirmed match on the
   sanctions list: the transfer must not be paid.` and click **Reject and refund**. The case closes as
   **Rejected**. (No emailed code yet: OQ-90 d.)
3. **Customer window:** **Refund in progress**, then about a minute later **Refunded**. The page never
   says rejected, sanctions, compliance or case: only "Under review", then the refund. Its history
   reads "Processing", "Refund in progress", "Refunded", like any cancel by support: never "Cancelled". *Say: "The
   customer is never told why (rule 12): telling him could tip off a criminal."*

**Remaining limits and go-live blockers (scene 3).** Say these if asked; the full list, by owner, is in
`handover-fail-safe.md`.

- **Go-live blockers:** no step-up on the MLRO's decisions (OQ-90 d); no screen for the second approver
  of a refund above £1,000 or of "payout not found" (OQ-86 d, OQ-88 f); payout is still a slice of the
  live flow (OQ-79); unmatched card money needs the captured amount from the acquirer, a retry tool and
  an Ops path for another customer's payment (OQ-87 b-d); payer-name matching is not built (OQ-91);
  customers can read audit events under RLS (OQ-74, before release).
- **Finance to decide:** the fee on a customer-caused failure or cancellation after FX (OQ-17); the
  trade cost and rounding (OQ-78); the refund postings and rates (OQ-85); refund fee and approval values
  (OQ-86 a-c); the two new journal types for refunding unmatched money (OQ-87 a); the posting for a
  returned payout and the fault rule for refunds after a failed payout (OQ-88 b, c); the partner's real
  tariff (OQ-79 f: the ₦50.00 fee here is mock configuration).
- **Live only:** real acquirer, payout partner, screening, FX dealer and email; a live return feed
  (OQ-88 h); delivery webhooks and a second SMS provider (OQ-98); the bank-holiday calendar (OQ-87 e).
- **Not built yet:** top-up of a short payment (OQ-97); the refund amount on the failure screen
  (OQ-88 j); a receipt PDF, bank reference and refund confirmation (OQ-100); the complaints contact
  (OQ-99); colour-contrast checks (OQ-101); stopping a corrected recipient's payout on a match
  (OQ-88 n, MLRO / Product).

## 6. What is real and what is mocked

Real (read from the local database and API, built in this module; the data is real in the sense that it is stored and processed by the product, the rates and providers are simulated): the customer's name, limits and
recipients; the quote, fee and rate; card payment (mock acquirer); the transfer, its steps and status
history; screening and the hold; FX booking and payout to the (mock) Nigerian bank; the ledger
postings behind each step; the console's Transactions list, counts, transfer panel, release and hand-on, and
the Customers pages; the audit log entries. Scene 3: the failed payout and the customer's choice
(correct the recipient or refund), the new payout attempt, the refunds and their ledger postings, the
suspense posting and refund of a late card capture, the compliance case, the MLRO queue and decision,
the step-up code on every payment.

Mock providers (offline, deterministic; they stand in for real ones): the card acquirer (and its
3-D Secure page, the "Approve this payment" page of 3c; refunds to the card are accepted at once and
reported settled on the first status check), the FX dealer, the name enquiry, the screening list (a
surname of "Sanction" is a potential match, everything else is clear), the payout partner (pays out after
10 seconds; refuses any account ending 0013, and amounts ending 13 kobo, OQ-102) and the email outbox
(step-up codes). The time jump (`pnpm demo:jump`) is a demo tool, not a product feature: it only makes
waiting timers due now.

Still sample data (not connected yet; say so if asked):

- **Send money**: the list of corridors, reasons and pay-in methods, and the **principal disclosure**
  under the button: "[PLACEHOLDER licensed principal] ... (FRN [PLACEHOLDER])". The name and the
  FCA reference number of the licensed principal are **to be agreed** and have not been invented.
- **Console Overview**: the figures, charts and attention list (the page says "Sample figures"), the
  tenant record and the staff display name and role ("Grace Eke", Admin).
- Staff names on timeline entries read "by staff" (real staff names are not stored yet).

The console footer reads "Transfers and customers are real data from the local database. Rates and
providers are simulated; the overview figures are sample." That is the honest summary; leave it visible.

## 7. Known limits (say these before someone asks)

- **Step-up codes come from the mock outbox, not a real inbox.** The email and its sender are simulated; a live
  email provider is a separate story. Passkeys are not offered yet: the only method is the emailed code.
  Editing an existing recipient is not built yet, so there is nothing to show for it.
- **Pay by bank and GBP wallet** are shown on Send money but are not connected: only the debit card
  pays. The Send page says so if chosen.
- **3-D Secure** (the bank's approval screen) is not shown in this demo; the card 4242 passes without it.
- The receipt has no PDF and no bank reference yet (OQ-100); there is no "tell the recipient".
- Only the first-line compliance mode lets the tenant release its own holds (the demo tenant "nexus" is set that way by the seed).
- Other test cards, only if asked: `4000 0000 0000 0002` is declined by the bank (the page says nothing was taken and the rate is still locked);
  Mastercard credit and Amex are refused (debit cards only).
- Amounts: use £50 and £100 (they convert to whole naira). The pretend bank's amount triggers (naira
  ending in 13, 77 or 99 kobo) cannot be reached from the website at the sample rate (1,976.00 is a whole
  number of naira per pound), so scene 3 uses the recipient Bola Adebayo instead (OQ-102).
- Scene 3: the MLRO decides without an emailed code (OQ-90 d); the customer gets no message about the
  refund of a late card capture (3c) and no refund confirmation document (OQ-100 c); the failure screen
  does not show the refund amount (OQ-88 j); a refund above £1,000 would wait for a second approver who
  has no screen yet (OQ-86 d). The fee and FX rules for refunds are demo values (OQ-17, OQ-85, OQ-86).

## 8. If something goes wrong

| What you see | What to do |
| --- | --- |
| Transfer stays on "Payment received" or "Sending to bank" for more than 90 seconds | The worker is off. Check `pnpm dev` is running and `JOB_TOKEN_SECRET` and `CRON_SECRET` are in `apps/api/.env.local`; restart `pnpm dev`. Then reload the transfer page. |
| "Confirm it is you" appears but `pnpm demo:code stepup ...` finds no code | The API is not in mock mode or writes its outbox elsewhere: check `CONNECTOR_MODE=mock` and `MOCK_OUTBOX_DIR` in `apps/api/.env.local` (and in your shell, for the command), restart `pnpm dev`, then start the payment again. |
| "That code can no longer be used" | Five wrong codes, or five minutes passed. Click **Send a new code**, then run `pnpm demo:code stepup ...` again. |
| Sign-in code refused | It was already used in this 30-second window. Wait for the next window and run `pnpm demo:code ...` again. |
| Staff window shows the customer's session, or you are signed out of one | Use `localhost:3000` for the customer and `127.0.0.1:3001` for staff; never the same host for both. |
| A page is very slow the first time | Development servers compile on first visit. Warm up as in section 2. |
| "Something went wrong" page on the website | Reload. If it persists, check the `pnpm dev` window for the error, then restart. |
| Page says the session ended / sends you to log in | Sign in again (code from `pnpm demo:code`). |
| Anything else, or the data looks wrong | Stop `pnpm dev` (Ctrl+C), run `pnpm demo:reset`, run `pnpm dev`, warm up. About 2 minutes. |
| The MLRO queue is empty | Reload it: the queue is read when the page opens. Check you are signed in as `amara.mlro@nexus.test` (anyone else sees an empty queue). |
| 3c: the transfer is not Expired after `pnpm demo:jump` | The timer is set a few seconds after the payment started: run `pnpm demo:jump` again. |
| 3b, 3d: "Refund in progress" for more than 2 minutes | Run `pnpm demo:jump` (it also brings the refund's status check forward), then reload. |
| You want to show scene 2 again | Just send another £100 to Test Sanction: it holds every time. Run `pnpm demo:reset` first only if you also want the lists and counts back to empty. |

Before the end of the day: stop `pnpm dev` with Ctrl+C. `supabase stop` if the laptop is shared.

## 9. The automated version

`pnpm test:e2e:journey` plays all three scenes in a browser against production builds, with no human
(needs the same env files and `pnpm demo:reset`), one test at a time (`e2e/transfer-journey.spec.ts` for
scenes 1 and 2, `e2e/failure-journeys.spec.ts` for scene 3). Scene 3 uses `e2e/local-db.ts` for what a
browser cannot do: the time jumps of 3b, 3c and 3d (the same as `pnpm demo:jump`) and reading the journals
to check them. After a run, `scripts/ledger-invariants.sql` checks the ledger (every journal balances,
balances match their lines, no transfer is both refunded and paid out, settled suspense is empty). It reads each step-up code from the mock outbox
(`e2e/mock-outbox.ts`) the way `pnpm demo:code stepup` does. Differences from this script: it opens the staff panel
for the first scene's transfer by its direct address (`?transfer=<id>`) rather than by clicking, and
then clicks the row in the list once to check that works; it signs in from saved sessions. It is not
part of `pnpm test:e2e`, because that run has no worker and no sample data in CI yet.
