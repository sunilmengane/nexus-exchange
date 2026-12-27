# Finish the Customer Website Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every remaining M2 customer story works on the website, against mocks. A visitor sees the tenant's landing page, live calculator, legal pages and help centre. A customer can choose a country, send again, cancel, and pay by bank or from their wallet. They can add money, withdraw to their own account, and download statements. They can manage recipients, their profile, documents, security and notification settings, read a notification centre, and raise support tickets and complaints.

**Architecture:**
- Public pages call new `/v1/public/*` routes. The API resolves the tenant from the Host (`resolveHost`) and runs inside `withTenant()` as `app_user`, with no customer. Unknown host means "brand not found"; a suspended tenant means maintenance (C1-01 AC3).
- New bounded contexts get one schema each (08 §4): `content` (started by the onboarding plan with `legal.ts`), `support`, plus new tables in `notify`, `wallet` and `identity`.
- Wallet money moves only through `LedgerService` with spec 10 templates P-02 and P-11. Wallet transactions get a state machine (07 §12). Pay-in for top-ups reuses the payment-intent machinery (P6-01) with a new purpose `WALLET_TOP_UP`.
- Pay by bank completes the existing `OpenBankingPort` (C8-01) and its mock. It goes from the payment route to the webhook to the P-01 posting, like the card path.

**Tech Stack:** The existing stack. **No new dependency without asking.** Four are needed, and each task below has a no-dependency default:
- a PDF library (statements, C9-05, C12-01; the same gap as OQ-100);
- a WebAuthn library (passkeys, C2-04);
- MJML (P12-02);
- a markdown renderer (legal and help bodies).

**Spec:**
- `04a`: C1-01, C1-02, C2-04, C2-07, C5-02, C6-03..05, C7-02, C7-04, C7-08, C7-10, C8-04, C9-02, C9-04, C9-05, C9-07, C9-08, C11-05, C12-01, C13-01, C13-03..05, C14-01..03, C14-06, C15-01..03.
- `04d`: P2-03, P12-02, P18-01.
- `06`: BR-RF-01..03, BR-RC-05/06/09, BR-SE-02/03, BR-WL-01..12, BR-PI-04/05, BR-TN-07, BR-NT-01..03, BR-HC-01..03, BR-CP-01..04, BR-AML-16.
- `05`: EC-PI-01..05/07/15, EC-WL-01..07, EC-RC-05, EC-SE-01, EC-RF-01/02.
- `07`: §1.2 (cancel, payInInitiated, walletDebited, paymentFailed), §5, §12 wallet transaction, §13 ticket and complaint.
- `09`: §2 `identity.device`, §9, §13, §17 (`content.article_version`, `content.search_log`).
- `10`: §3 P-01, P-02, P-11; §5 (statements from the ledger).
- `11`: §3.1, §3.2, §3.6. `12`: §2 (`AccountsPort.createPayment`, `confirmationOfPayee`), §6.
- `17`: §1–3. `23`: M01, M07, M08, M10, M12–M14, M16, M21–M23, M26, M27, W02, W03, W05, W07, W08, §2 routes. `25`: `modules.wallet`, `payin.*`, `limits.wallet_max_t1`, `security.newdev`, `comp.cookie`, `notify.*`.

**Built on the onboarding plan (`2026-12-25-customer-onboarding.md`), not repeated here:**
- `issueOtp` / `verifyOtp`, `checkPassword`, `currentLegal` / `recordAcceptance` (its Task 1);
- `recordSecurityChange` / `atoWindow` (Task 4);
- `advanceCustomer` and the customer state machine (Task 2);
- `GET /v1/customer/kyc` (Task 6);
- `limitsFor` and `/profile/limits` (Task 8);
- the review queue (Task 9);
- "Raise my limit" (Task 10);
- `/v1/me/sessions` and `/profile/security` sessions (Task 11).

## Global Constraints

- **CLAUDE.md is binding:** rules 1–16, "Never do", and the branch, PR and test conventions. Never merge PRs or push to `main`.
- **Money (rule 1):** amounts are bigint minor units, strings in JSON. Caps, holds and statement totals are computed in `packages/core/money`, never in JS numbers.
- **Ledger (rule 2):** only P-01, P-02 and P-11 as written in spec 10. Wherever this plan meets a flow spec 10 does not cover, it stops and flags it for Finance (Tasks 8 and 10). It never adds a template on its own authority.
- **State changes (rule 3)** go only through `packages/core/state-machines`:
  - transfer (existing);
  - wallet transaction (new, 07 §12): top-up `PENDING → COMPLETED | FAILED`; withdrawal `REQUESTED → COOLING_OFF → SUBMITTED → COMPLETED | FAILED → REVERSED`;
  - ticket and complaint (new, 07 §13);
  - customer (onboarding).
  Each transition writes history and `jobs.outbox_event` in the same transaction, with optimistic locking.
- **RLS:** every new tenant table has `tenant_id`, `app.enable_tenant_rls()`, grants in the same migration, and a pgTAP isolation file. Customer-readable tables also get an own-customer policy.
- **Compliance UX (rule 12):** a held, frozen or rejected transfer reads "Under review" or "Cancelled" on every new surface: the inbox, statements, ticket links and the cancel dialog. No message tells a review apart.
- **Settings over code (rule 10):** each value 25 lacks becomes a registry entry with type, default, risk and owner. Mark it **Placeholder** where 06 says `[CONFIG]` or `[confirm adviser]`. After each change, update the counts in `packages/core/src/settings/settings.test.ts` and `supabase/tests/13_platform_setting.test.sql`.
- **New open questions:** Task N uses the placeholder range **OQ-2N0..2N9** (Task 10 uses OQ-2100..2109, and so on). Task 15 renumbers them after the last id the onboarding plan used. Never invent Finance, MLRO, Product or adviser sign-off.
- **Branches, PRs and the database:**
  - one task per branch (`feat/<storyId>-short-name`), cut from fresh `main`, under 400 changed lines; split a task into (1/2) and (2/2) if needed;
  - PR bodies start with the attribution lines and end with the Claude Code footer;
  - run DB work only through `supabase-turn.sh`.

## Review Focus

1. **Two wallet payments, or a wallet payment and a withdrawal, for the same balance at the same moment.** Expect exactly one reservation, the other `INSUFFICIENT_FUNDS`, and `available` never negative (EC-WL-01, BR-WL-03). Test in Task 9.
2. **A card top-up followed at once by a withdrawal of that money.** Expect it refused during the BR-WL-06 hold, with the time it becomes available shown (EC-WL-03). Test in Task 10.
3. **A Pay by bank webhook that arrives before the redirect, twice, or after the lock has expired.** Expect one P-01 posting. An early webhook shows the current state, and a late one follows EC-PI-05. A failed payment returns to `AWAITING_PAYMENT` only while the lock is valid. Test in Task 6.
4. **A transfer in `ON_HOLD` or `FROZEN`, seen through the inbox, the monthly statement, a ticket that links it, and the cancel action.** Expect only "Under review", no cancel button, and no reason anywhere. Test in Task 14.
5. **A "This wasn't me" link used twice, after it expired, or by another account.** Expect one freeze of the right customer only, every session signed out, and nothing that unfreezes. Test in Task 13.

---

### Task 1: Public tenant config, corridors and calculator API (P2-03, C1-01 API)

**Files:**
- Create `apps/api/src/http/routes/public-site.ts` (+ integration test) and `apps/api/src/modules/tenancy/public-config.ts`.
- Migration: `platform.principal_entity` (09 §1, platform-scope, read through a security-definer function). Add support and complaints contact columns to `tenancy.tenant` (expand only), with pgTAP.

**Interfaces:**
- **Routes:**
  - `GET /v1/public/tenant-config` returns `{ brandName, legalName, principalDisclosure, supportContact, complaintsContact, features: { wallet, help, chat }, legalLinks }`. The disclosure is rendered from the BR-TN-07 template.
  - `GET /v1/public/corridors` returns the enabled corridors only.
  - `POST /v1/public/quotes/indicative` reuses `indicativeQuote` and is labelled indicative.
- **Shared helper:** `enabledCorridors(trx): Promise<PublicCorridor[]>` in `tenancy`, also consumed by Task 5.
- **IP limit:** the setting `security.public_quote_per_minute` (Placeholder). The IP rule itself is P1-06's firewall rule.
- Replaces the website's sample `tenantConfig` (closes OQ-99's endpoint half). Seed values are FAKE. **OQ-210:** the principal FRN and contacts are Placeholders until the Client supplies them.

- [ ] **Step 1: Failing tests:** `C1-01 AC3 an unknown host gets BRAND_NOT_FOUND and no tenant data`; `C1-01 AC3 a suspended tenant gets MAINTENANCE_MODE`; `BR-TN-07 the disclosure names brand, legal name, role, principal and FRN`; `a disabled corridor is not listed`; `the public quote is refused past the per-IP limit (429)`; `the public quote carries no customer data`; pgTAP: `principal_entity` cannot be read directly by app roles.
- [ ] **Step 2: Run them; expect FAIL.** **Step 3: Implement.** The tenant comes from Host only, never from a parameter. **Step 4: Run tests, pgTAP, `api:generate`, lint and typecheck; expect PASS.**
- [ ] **Step 5: Commit** `P2-03, C1-01: public tenant config, corridors and indicative quote`.

---

### Task 2: Landing page, legal pages and cookie consent (C1-01, C1-02, P18-01 legal)

**Files:**
- Replace `apps/customer-web/src/app/page.tsx` (it currently redirects to `/home`) with the landing page.
- Create `(public)/legal/[type]/page.tsx` and `components/public/{calculator,cookie-banner,site-footer}.tsx`.
- Create `apps/api/src/modules/content/legal-public.ts`.
- Migration: seed COOKIES, COMPLAINTS and FEES documents (bodies `[PLACEHOLDER]`), and `content.cookie_consent` with RLS and pgTAP.

**Interfaces:**
- **Legal routes:**
  - `GET /v1/public/legal/{type}` returns the current version through onboarding `currentLegal` (extended to all five types). A tenant's own version wins (P18-01 override).
  - `POST /v1/public/cookie-consent { anonymousId, analytics, marketing, version }` stores the consent. Strictly necessary cookies are always on, and the banner only shows when `comp.cookie` is on.
- **Calculator:** refreshes every 30 s (C1-01 AC2) and shows rate, fee, recipient gets and delivery estimate, labelled "Indicative".
- **Agent disclosure:** the footer shows it on every public page (G1).
- **OQ-220:** the body format. The default is a small escaped markdown subset (headings, paragraphs, lists, links) rendered in `packages/ui`, with no new dependency. **OQ-221:** the anonymous id is a first-party cookie, and consent links to the account at sign-in.

- [ ] **Step 1: Failing tests:** DOM: `C1-01 AC2 the calculator refreshes every 30 s and says indicative`, `C1-01 AC1 Sign up and Log in show`, `the footer shows the disclosure`; `C1-02 a tenant's own terms replace the platform's`; `the banner's analytics and marketing boxes are unticked by default`; `a script tag in a legal body is shown as text`; E2E: `a visitor sees the brand, gets a quote and opens the fees page`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement** from M01 and the W01 public header, using design tokens and i18n keys. **Step 4: Run unit, pgTAP and E2E tests; expect PASS.**
- [ ] **Step 5: Commit** `C1-01, C1-02: landing page, legal pages and cookie consent`.

---

### Task 3: Help centre (P18-01 articles, C15-01)

**Files:**
- Create `apps/api/src/modules/content/articles.ts` and `http/routes/public-help.ts`.
- Create `(public)/help/page.tsx` and `(public)/help/[slug]/page.tsx`.
- Migration: `content.article`, `content.article_version` and `content.search_log` (09 §13, §17) with RLS and pgTAP. Seed the 17 §3 article titles with `[PLACEHOLDER]` bodies, marked NEXUS + locked.

**Interfaces:**
- **Routes:** `GET /v1/public/help/articles?q&category` and `GET /v1/public/help/articles/{slug}` (11 §3.6). Only `PUBLISHED` versions are served, and a tenant article never replaces a locked Nexus one (BR-HC-01).
- **Search log:** `logSearch(trx, { query, resultsCount, clickedArticleId?, channel: 'WEB' })` normalises the query: lower case, digits and emails stripped, so no personal data (BR-HC-03).
- **"Talk to us":** links to `/support/new` when signed in, otherwise to the contact details from Task 1.
- Tenant article editing is T14 (console) and out of scope. **OQ-230:** the category list.

- [ ] **Step 1: Failing tests:** `BR-HC-01 a tenant article with a Nexus slug does not replace it`; `a draft version is never served`; `BR-HC-03 a search with no result is logged without the email typed in it`; `another tenant's article is not found`; DOM: `the help centre works signed out`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement** from M27 and W08 (help half only; chat is C15-04, M3). **Step 4: Run tests and pgTAP; expect PASS.**
- [ ] **Step 5: Commit** `C15-01, P18-01: help centre with search logging`.

---

### Task 4: Contact support and complaints (C15-02, C15-03)

**Files:**
- Create `apps/api/src/modules/support/` (`tickets.ts`, `complaints.ts`, `index.ts`) and `http/routes/customer-support.ts`.
- Create the state machines `packages/core/src/state-machines/{ticket,complaint}.ts`.
- Create the website pages `(app)/support/`, `(app)/support/[ticketId]/` and `(app)/complaints/new/`.
- Migration: `support.ticket`, `support.ticket_message` and `support.complaint` (09 §13) with RLS (own customer) and pgTAP.

**Interfaces:**
- **Routes:**
  - `GET/POST /v1/customer/tickets` and `GET/POST /v1/customer/tickets/{id}/messages`. A ticket has a category, an optional `transferId` of the customer's own, a message, and attachments through the documents module.
  - `POST /v1/customer/complaints { type: 'PAYMENT_SERVICE' | 'OTHER', transferId?, description }`
- **Complaints:**
  - on receipt the complaint moves `RECEIVED → ACKNOWLEDGED` and sends the `complaint.acknowledged` email (BR-CP-02, 1 business day);
  - `deadline_at` comes from the settings `support.complaint_payment_days` 15, `support.complaint_payment_extended_days` 35 and `support.complaint_other_weeks` 8. All three are Placeholders, because 06 says "confirm adviser";
  - the final-response view always shows the FOS text (BR-CP-03, `[PLACEHOLDER]` copy).
- Internal messages (`internal = true`) are never returned to a customer. Staff handling is T7 (console) and out of scope. A test helper posts a staff reply.
- **OQ-240:** business days ignore bank holidays until a calendar exists (the same gap as OQ-96). **OQ-241:** the ticket category list.

- [ ] **Step 1: Failing tests:** `C15-02 a ticket linked to another customer's transfer is refused`; `an internal note is never shown to the customer`; `C15-03 a payment-service complaint is due in 15 business days`; `the acknowledgement email goes out once`; unit tests for every ticket and complaint transition; pgTAP isolation for the three tables.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement.** **Step 4: Run tests, pgTAP and E2E; expect PASS.**
- [ ] **Step 5: Commit** `C15-02, C15-03: support tickets and complaints`.

---

### Task 5: Send money gaps, empty states and cancel (C7-02, C7-04, C7-10, C5-02, C11-05)

**Already there:** W02 is one page covering recipient, amount, purpose, method and review (C7-01, C7-03, C7-05..07). It is fixed to `GB-NG-BANK` (`send/page.tsx`). "Send again" links to a blank `/send`. The cancel route and button exist for `AWAITING_PAYMENT` (07 §1.2).

**Files:**
- Modify `apps/customer-web/src/app/(app)/send/page.tsx`, `components/send/send-money-form.tsx`, `components/transfers/transfer-actions.tsx` and `(app)/home/page.tsx`.
- Create `components/home/onboarding-checklist.tsx`.

**Interfaces:**
- **C7-02:** a country choice from Task 1's `enabledCorridors`. Nigeria comes first and disabled corridors are hidden. With a single corridor the choice is preselected and shown read-only.
- **C7-04:**
  - the bank line comes from the saved recipient;
  - "New recipient" opens `/recipients/new?returnTo=/send`, and the new recipient comes back preselected.
- **C7-10:** `/send?again=<transferId>` prefills recipient, amount and purpose from `GET /v1/customer/transfers/{id}` and always takes a new quote. A deleted or blocked recipient is dropped, with a message.
- **C5-02:** a customer with no transfers sees a checklist:
  - verify identity (from onboarding `GET /v1/customer/kyc`);
  - add a recipient;
  - send a first transfer;
  - add money (only when `modules.wallet` is on).
- **C11-05:** a confirm dialog shows that nothing was taken, or the refund timeline. The button shows only when the API's `actions` include `CANCEL`.
- **OQ-250 (spec conflict):** BR-RF-01 lets the customer cancel for free before `FX_BOOKED`, but 07 §1.2 and 05 UC give the customer `cancel` only before funds arrive, and leave `cancelBySupport` to support. A self-cancel from `ON_HOLD` would also reveal a review (rule 12).
  - **Default:** keep 07 as it is. After funds arrive and before FX, show "Ask us to cancel", which opens a Task 4 ticket of category `CANCELLATION`.

- [ ] **Step 1: Failing tests:** DOM: `C7-02 a disabled corridor is not offered`; DOM: `C7-10 send again fills recipient, amount and purpose and asks for a new quote`; DOM: `C7-10 a deleted recipient is not prefilled`; DOM: `C5-02 a new customer sees the checklist and no empty table`; DOM: `EC-RF-01 cancelling asks to confirm and says nothing was taken`; DOM: `an ON_HOLD transfer shows neither Cancel nor Ask us to cancel`; E2E: `send again from a delivered transfer`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement** from W02, M08 and M07. **Step 4: Run tests; expect PASS.**
- [ ] **Step 5: Commit** `C7-02, C7-10, C5-02, C11-05: country, send again, checklist and cancel`.

---

### Task 6: Pay by bank and payment failure (C7-08 Open Banking, C8-01 journey, C8-04)

**Already there:** the `OpenBankingPort`, its mock and its webhook events (C8-01), card pay with 3-D Secure, and M25. Commit 10a2f93 deliberately left out `/send/pay/bank`; M13 needs it now.

**Files:**
- Create `apps/api/src/modules/payments/open-banking-payment.ts` and `ob-webhook.ts`.
- Modify `modules/transfers/pay-transfer.ts` and the `payment` route in `customer-transfers.ts`.
- Create `GET /v1/customer/ob-banks` and the website pages `(app)/send/pay/bank/` and `(app)/send/pay/return/`.

**Interfaces:**
- **Payment route:** `POST /v1/customer/transfers/{id}/payment` (🔐, Idempotency-Key) accepts `{ method: 'OPEN_BANKING', bankId, returnUrl }` and returns `{ status: 'REQUIRES_ACTION', redirectUrl }`. The intent id is the provider reference (rule 5), and `payInInitiated` moves the transfer to `PAYMENT_PROCESSING`.
- **Webhook:**
  - `payment.settled` goes through the existing `handlePaymentEvent`: P-01 into `PAYIN_CLEARING`, then to `FUNDS_RECEIVED`;
  - a failed payment triggers `paymentFailed`, back to `AWAITING_PAYMENT` while the lock is valid, otherwise `EXPIRED` (07 §1.2);
  - the return page only reads the state (BR-PI-05).
- **C8-04:**
  - a decline, a failed 3-D Secure or a rejection by the bank shows "Try again" with the same lock while it is valid, or "Choose another method";
  - an abandoned bank journey returns to review with the countdown still running (EC-PI-01);
  - an OB provider that is down hides the method (EC-PI-15).
- The remembered last bank is a non-secret preference cookie. **OQ-260:** the payer-name match BR-PI-04 remains unbuilt (OQ-91).

- [ ] **Step 1: Failing tests:** `EC-PI-02 a webhook before the redirect: the return page shows Payment received`; `EC-PI-03 a duplicate settled webhook posts P-01 once` (Review Focus 3); `EC-PI-05 a settlement after expiry goes to suspense and refund`; `EC-PI-07 a failure inside the lock returns to AWAITING_PAYMENT`; `a failure after the lock expires the transfer`; `EC-PI-01 cancelling at the bank keeps the countdown`; `EC-PI-15 with OB down only card and wallet show`; `the amount is the transfer's own, never the client's`; E2E: `pay by bank with the mock bank`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement** from M13 and M12. **Step 4: Run tests, pgTAP and E2E; expect PASS.**
- [ ] **Step 5: Commit** `C7-08, C8-04: pay by bank and payment failure handling`.

---

### Task 7: Wallet activity and monthly statements (C9-05, C12-01)

**Already there:** wallet balances (C9-01, `listWallets`, W05) read through `LedgerService.balance`.

**Files:**
- Create `apps/api/src/modules/wallet/activity.ts`, `modules/ledger/customer-movements.ts` and `http/routes/customer-statements.ts`.
- Create the website pages `(app)/wallet/[ccy]/` and `(app)/statements/`.
- Migration: the security-definer function `ledger.customer_account_movements(p_currency, p_from, p_to)`. It answers only for the caller's own `CUSTOMER_WALLET` accounts. pgTAP.

**Interfaces:**
- **Ledger read:** `LedgerService.customerAccountMovements(trx, { currency, from, to })` returns `{ opening, closing, entries: [{ at, journalType, reference, amountMinor, side }] }`. This is 10 §5: the statement equals the entries on `CUSTOMER_WALLET_{C}_*`.
- **Routes:**
  - `GET /v1/customer/wallets/{ccy}/transactions?cursor`
  - `GET /v1/customer/statements?month=YYYY-MM&format=csv|html`. CSV streams; HTML is a print page.
  - C12-01 adds the month's transfers through `customer-queries.ts`, with customer labels only (rule 12).
- **Months** are in Europe/London.
- **OQ-270:** no PDF without a new dependency. The default is a printable page (as the receipt does) plus CSV; a PDF library goes to approval together with OQ-100.

- [ ] **Step 1: Failing tests:** `10 §5 opening plus movements equals closing and the ledger balance at month end`; `a movement at 00:30 on 1 Dec London time falls in December`; `a customer cannot read another customer's movements (pgTAP)`; `C12-01 a held transfer appears as Under review`; `the CSV amounts are minor-unit strings formatted per BR-MN-04`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement** from M21 and W05. **Step 4: Run tests and pgTAP; expect PASS.**
- [ ] **Step 5: Commit** `C9-05, C12-01: wallet activity and monthly statements from the ledger`.

---

### Task 8: Add money, caps and disclosures (C9-02, C9-08)

**Files:**
- Create `apps/api/src/modules/wallet/top-up.ts`, `wallet-tx.ts`, `limits.ts`, and `packages/core/src/state-machines/wallet-tx.ts`.
- Modify `customer-wallets.ts`. Create the website page `(app)/wallet/add/`.
- Migration: `wallet.wallet_tx` (09 §9, plus `withdrawable_after`), the payment-intent purpose `WALLET_TOP_UP` and `wallet_tx_id`, with RLS and pgTAP.

**Interfaces:**
- **Routes:**
  - `POST /v1/customer/wallets/{ccy}/top-ups` (🔐, Idempotency-Key) takes `{ amount, method: 'CARD' | 'OPEN_BANKING', … }` and creates `wallet_tx` TOPUP `PENDING` plus a payment intent through the existing card or Task 6 OB service.
  - `GET /v1/me/wallet/limits` returns `{ cap, balance, headroom }` (11 §3.6).
- **On settlement:**
  - P-11 top-up posts in one transaction, with the idempotency key `TOPUP:{walletTxId}`;
  - `wallet_tx` moves to `COMPLETED`;
  - the customer gets the `wallet.credited` notice.
- **Caps (BR-WL-11, EC-WL-02):** a top-up past the cap is refused before payment with `WALLET_CAP_EXCEEDED { allowedMax }`.
  - T1 uses `limits.wallet_max_t1`; 25 has nothing for T2 and T3, so `limits.wallet_max_t2` and `limits.wallet_max_t3` are added as Placeholders (**OQ-280**).
  - **BR-WL-06:** card money has `withdrawable_after` = now + `wallet.card_topup_hold_hours` (Placeholder, `[CONFIG]`).
- **Disclosures:** "Safeguarded, not covered by the FSCS" (BR-WL-10) shows on add money, and the fee line reads free (C9-08).
- **Wallet switched off for the tenant:** no new top-ups, but spend and withdraw stay allowed (EC-WL-07).
- **Missing ledger template, Finance to confirm (OQ-281):** P-11 debits `SAFEGUARD_BANK`, but card and OB money first lands in `PAYIN_CLEARING_{PROVIDER}` (P-01). The default debits the same account as P-01. Do not build this until Finance answers.
- **OQ-282:** the first-party name check (C9-08) depends on BR-PI-04, which is not built (OQ-91).

- [ ] **Step 1: Failing tests:** `EC-WL-02 a top-up over the T1 cap is refused before any payment, with the allowed maximum`; `P-11 a settled card top-up credits the wallet once`; `a failed top-up posts nothing and marks FAILED`; `BR-WL-06 card money is not withdrawable until the hold ends`; `EC-WL-07 wallet off: top-up refused, balance still shown`; DOM: `BR-WL-10 the FSCS notice shows on add money`; unit tests for the wallet-transaction transitions; pgTAP for `wallet_tx`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement** from M22 and W05. **Step 4: Run tests, pgTAP and `ledger-invariants.sql`; expect PASS.**
- [ ] **Step 5: Commit** `C9-02, C9-08: add money with caps and disclosures`.

---

### Task 9: Pay from wallet (C9-07, C7-08 wallet)

**Files:**
- Create `apps/api/src/modules/wallet/pay-from-wallet.ts` and `http/routes/me-wallet-pay.ts`.
- Create the website page `(app)/send/pay/wallet/`. This is lane C's only file in lane B's folder; land it after Task 6.

**Interfaces:**
- **Route:** `POST /v1/me/wallet/pay { transferId }` (🔐, Idempotency-Key, 11 §3.6).
  - In one transaction it locks the balance row (10 §4), places the P-02 hold the moment the customer approves (BR-WL-12), moves the transfer `walletDebited → FUNDS_RECEIVED`, captures P-02 (key `P-02:{transferId}`), and writes `wallet_tx` SPEND.
  - A shortfall returns `{ shortfall }` and places no hold.
- **Shortfall:** a top-up of the difference through Task 8, by bank or debit card only, never credit. Then it continues with the same lock if it is still valid, otherwise C7-09's expiry.
- **Screen (M23):** balance before and after, and the step-up code (13 §3).

- [ ] **Step 1: Failing tests:** `EC-WL-01 two concurrent wallet payments for one balance: one succeeds, the other INSUFFICIENT_FUNDS` (Review Focus 1); `BR-WL-12 a payment without a step-up token is refused`; `a repeat with the same key pays once`; `a shortfall places no hold and returns the difference`; `after a shortfall top-up the same lock is used while valid`; `a FROZEN wallet cannot pay`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement.** **Step 4: Run tests and `ledger-invariants.sql`; expect PASS.**
- [ ] **Step 5: Commit** `C9-07: pay a transfer from the wallet`.

---

### Task 10: Withdraw to my own account (C9-04)

**Files:**
- Create `apps/api/src/modules/wallet/withdraw.ts` and `withdraw-job.ts` (worker).
- Extend `integrations/ports/accounts.ts` and its mock with `createPayment` and `getPayment` (12 §2, FPS out) and `confirmationOfPayee`.
- Create the website page `(app)/wallet/withdraw/`.
- Migration: `wallet.withdrawal_account` (09 §9) with RLS and pgTAP.

**Interfaces:**
- **Route:** `POST /v1/customer/wallets/{ccy}/withdrawals { recipientId, amount }` (🔐, Idempotency-Key).
  - The recipient must be `SELF` (Task 11) and pass CoP, otherwise the request is refused (EC-WL-04).
  - The available balance excludes card money still in hold (BR-WL-06).
- **States and postings:**
  1. `REQUESTED` places a hold.
  2. On a first use of the account it goes to `COOLING_OFF` until `wallet.withdraw_cooling_off_hours` (24, Placeholder, `[CONFIG]`).
  3. `SUBMITTED` posts P-11: Dr `CUSTOMER_WALLET` / Cr `WITHDRAWAL_PAYABLE`, then calls `createPayment` with the reference `WD:{walletTxId}`.
  4. Settlement posts Dr `WITHDRAWAL_PAYABLE` / Cr `SAFEGUARD_BANK`.
- **Unknown outcome:** a timeout is never retried. The job asks by our reference (rules 6 and 7).
- **Missing ledger template, Finance to confirm (OQ-2100):** 07 §12 has `FAILED → REVERSED`, but P-11 gives no posting for a failed or returned withdrawal. The default is a reversal of the submit journal (10 §1), the same approach as OQ-88(b). Do not build this until Finance answers.

- [ ] **Step 1: Failing tests:** `EC-WL-03 card money in hold cannot be withdrawn` (Review Focus 2); `EC-WL-04 a CoP mismatch blocks the withdrawal`; `BR-WL-05 the first withdrawal to a new account waits 24 h`; `a submit that times out is asked about, never sent again`; `P-11 postings balance and run once per key`; unit tests for the withdrawal transitions.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement** from W05. **Step 4: Run tests, pgTAP and `ledger-invariants.sql`; expect PASS.**
- [ ] **Step 5: Commit** `C9-04: withdraw to a verified own account`.

---

### Task 11: Recipients: edit, delete, other corridors, own account (C6-03, C6-04, C6-05)

**Already there:** the list (C6-01), adding a Nigerian bank recipient with the name check (C6-02), `recipient_version`, `deleted_at`, `relationship 'SELF'`, `pricing.corridor.recipient_schema`, and the recipient state machine.

**Files:**
- Create `apps/api/src/modules/recipients/{edit-recipient,delete-recipient,schema-form}.ts` and modify `customer-recipients.ts`.
- Create the website page `(app)/recipients/[id]/` and `components/recipients/dynamic-fields.tsx`.
- Migration: seed `recipient_schema` for GB (sort code and account, CoP) and EUR (IBAN and BIC) on disabled corridors only.

**Interfaces:**
- **Routes:**
  - `PATCH /v1/customer/recipients/{id}` (🔐, BR-SE-03) writes a new version, re-runs the name check and screening, and leaves in-flight snapshots unchanged (EC-RC-05).
  - `DELETE /v1/customer/recipients/{id}` soft-deletes (BR-RC-05).
  - `GET /v1/customer/recipients/schema?corridor=` (C6-04) drives the form.
- **Own account (C6-05):** a recipient marked "This is my own account" is `SELF` only if the name check matches the customer's own name. That match is what lets Task 10 use it.
- **OQ-2110:** GB CoP runs through `AccountsPort.confirmationOfPayee` (Task 10's mock). If Task 10 is not merged, C6-04 ships with the schema form and NG only.

- [ ] **Step 1: Failing tests:** `EC-RC-05 an edit leaves the in-flight transfer's snapshot unchanged`; `an edit without a step-up token is refused`; `BR-RC-09 an edited account under 60 % match is not saved`; `delete hides the recipient and keeps its versions`; `C6-04 the GB form asks for sort code and account from the schema`; `C6-05 SELF needs a name match with the customer`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement** from W03 and M10. **Step 4: Run tests and pgTAP; expect PASS.**
- [ ] **Step 5: Commit** `C6-03, C6-04, C6-05: edit, delete, schema-driven and own-account recipients`.

---

### Task 12: Profile and documents on file (C13-01, C13-04; C13-02 link)

**Already there:** `GET /v1/me/profile` returns the name only. C13-02 is covered by the onboarding `/profile/limits`; this task only links it.

**Files:**
- Create `apps/api/src/modules/customers/profile-change.ts` and extend `me-account.ts`.
- Create `http/routes/customer-documents.ts`.
- Create the website pages `(app)/profile/` and `(app)/profile/documents/`.

**Interfaces:**
- **Profile:** `GET /v1/me/profile` returns name, masked email and phone, address, and tier. `PATCH /v1/me/profile` (🔐) takes `{ email? | phone? | address? }`.
  - **Email or phone:** onboarding `issueOtp` (new purpose `CONTACT_CHANGE`) to both the old and the new address. When both verify, the change is applied, the auth alias is updated through `packages/db/admin`, and `recordSecurityChange('EMAIL' | 'PHONE')` opens the BR-AML-16 window. Notices go to both addresses (C14-02).
  - **Address:** stored as pending with a proof-of-address upload. It goes to the onboarding review queue as kind `ADDRESS_CHANGE` (**OQ-2120**).
- **Documents:** `GET /v1/customer/documents` returns status and expiry, and upload uses `POST /customer/documents/upload-url` and `/{id}/complete` (11 §3.2, existing `requestUpload` and `completeUpload`).

- [ ] **Step 1: Failing tests:** `C13-01 an email change needs codes from both old and new`; `a phone change opens the anti-ATO window`; `an address change waits for a CLEAN proof document`; `C13-04 only the customer's own documents are listed`; `an INFECTED upload never shows as on file`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement.** **Step 4: Run tests and E2E; expect PASS.**
- [ ] **Step 5: Commit** `C13-01, C13-04: profile changes and documents on file`.

---

### Task 13: Security: new device, password, passkeys and security notices (C2-07, C2-04, C13-03, C14-02)

**Files:**
- Create `apps/api/src/modules/identity/{devices,this-wasnt-me,change-password}.ts` and `http/routes/me-devices.ts`.
- Extend the onboarding `/profile/security` page with password, two-step, passkeys and devices.
- Migration: `identity.device` (09 §2; `fingerprint_hash` = HMAC of a random httpOnly device id) and `identity.freeze_token`, with RLS and pgTAP.

**Interfaces:**
- **New device (C2-07, BR-SE-02):** when `security.newdev` is on, a sign-in from an unseen device needs a step-up code, then sends `auth.new_device` with a "This wasn't me" link (valid once, `security.freeze_link_hours` Placeholder).
  - The link freezes the customer through onboarding `advanceCustomer(… 'ACTIVE' → 'FROZEN')`, ends every session and opens a Task 4 ticket.
  - A trusted device lasts `security.device_trust_days` 30 (C2-03).
- **Devices and password:**
  - `GET/DELETE /v1/me/devices` (11 §3.2);
  - `POST /v1/me/password` (🔐) uses onboarding `checkPassword` and `recordSecurityChange('PASSWORD')`.
- **Passkeys (C2-04):** WebAuthn registration and sign-in are **blocked on a new dependency** (`@simplewebauthn/server` and `/browser`), or on Supabase Auth support (**OQ-2130**). Until then the page shows no passkey section.
- **C14-02:** password, two-step, email, phone and device changes send always-on notices (BR-NT-01).

- [ ] **Step 1: Failing tests:** `C2-07 a sign-in from a new device asks for a code and sends the alert`; `a trusted device is not asked again within 30 days`; `EC-SE-01 a new device plus a new recipient plus over £1,000 needs step-up` (BR-RC-06); `the freeze link works once, only for its own account, and signs out everywhere` (Review Focus 5); `a password change notifies and opens the ATO window`; `revoking a device asks for a code next time`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement.** **Step 4: Run tests, pgTAP and E2E; expect PASS.**
- [ ] **Step 5: Commit** `C2-07, C13-03, C14-02: device check, password change and security notices`.

---

### Task 14: Notification centre, preferences and branded email (C14-01, C14-03, C14-06, C13-05, P12-02)

**Already there:** transfer notices by email and SMS (P12-01: `notify.message`, `transfer-notice.ts`) for funds received, taking longer, action needed, payout failed, refund started and done, and delivered.

**Files:**
- Create `apps/api/src/modules/notifications/{inbox,preferences,email-layout}.ts` and `http/routes/me-notifications.ts`.
- Modify `packages/core/src/messaging/transfer-notice.ts` and the worker's consumer.
- Create the website pages `(app)/notifications/` and `(app)/profile/preferences/`, and the unread badge in `customer-shell.tsx`.
- Migration: `notify.inbox_item` and `notify.preference` (09 §13), with own-user RLS, a pg_cron purge after `notify.inbox_retention_months`, and pgTAP.

**Interfaces:**
- **Inbox:** `GET /v1/me/inbox?cursor`, `POST /v1/me/inbox/{id}/read` and `/read-all`. Each item carries a deep link (C14-06).
- **Preferences:** `GET/PUT /v1/me/notification-preferences`. Security, transfer problems and legal come back `locked: true` and cannot be turned off (BR-NT-01). Marketing defaults off and goes through `POST /v1/me/consents`. Language is English only (C13-05).
- **C14-01:** add `awaiting_payment` (with the deadline), `expired` and `cancelled` (17 §1). Every notice also writes an inbox item. Non-locked categories obey preferences.
- **P12-02:** `renderEmail({ brand, disclosure, bodyText })` returns `{ text, html }`: a table-based HTML layout with the tenant name and disclosure, plain text kept. `EmailPort` gets an optional `html`. No MJML (dependency, **OQ-2140**), and no logo until `tenant_branding` exists.
- **OQ-2141 (spec conflict):** C14-01 lists "under review (generic)", but 17 §1 has no such event and P12-01 sends nothing for `ON_HOLD` (rule 12). The default is no message. **OQ-2142:** how the 17 §1 events group into preference categories.

- [ ] **Step 1: Failing tests:** `BR-NT-01 the security category cannot be turned off`; `a transfer update switched off sends no email but still writes the inbox item`; `BR-NT-03 items older than 12 months are purged`; `a customer reads only their own inbox`; `rule 12 an ON_HOLD transfer creates no inbox item and its statement line and ticket link read Under review` (Review Focus 4); `the HTML email escapes variables and carries the disclosure`.
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement** from M26 and W07. **Step 4: Run tests, pgTAP and E2E; expect PASS.**
- [ ] **Step 5: Commit** `C14-01, C14-03, C14-06, P12-02: notification centre, preferences and branded email`.

---

### Task 15: Website journeys, demo and handover

**Files:** Create `e2e/customer-website-journeys.spec.ts`, `docs/demo/handover-customer-website.md`, and a new scene in `docs/demo/transfer-journey.md`.

- [ ] **Step 1: Journeys**
  - (a) A visitor quotes on the landing page, opens the terms and searches help, all signed out.
  - (b) Pay by bank, then send again.
  - (c) Add money by card, pay from the wallet, then try to withdraw during the hold (refused).
  - (d) Edit a recipient while a transfer is in flight.
  - (e) A new-device sign-in followed by "This wasn't me".
  - (f) A complaint is acknowledged and shows in the inbox.
- [ ] **Step 2: Run the full suite** (unit, integration, pgTAP, E2E) and `scripts/ledger-invariants.sql`; expect all to pass.
- [ ] **Step 3: Renumber** every OQ-2N0..2N9 after the last id the onboarding plan used, and record them in `21-open-questions.md` with owners. Write the handover: Finance (OQ-281, OQ-2100), the four dependencies, BR-PI-04, staff support and help editing (T7, T14), and a live CoP/FPS adapter.
- [ ] **Step 4: Commit** `P22-05: customer website journeys, demo scene and handover`.

---

## Order and lanes

| Lane | Tasks | Owns |
|---|---|---|
| A — public and content | 1 → 2 → 3 → 4 | `(public)/` except login and signup, root `page.tsx`, `components/public`, `(app)/support`, `(app)/complaints`; `modules/content` (new files), `modules/support`, `modules/tenancy/public-config.ts`, `routes/public-*`, `customer-support.ts` |
| B — send and pay | 5 (after 1), 6 | `components/send`, `(app)/send`, `transfer-actions.tsx`, `(app)/home`; `modules/transfers/pay-transfer.ts`, `modules/payments/open-banking-*`, `customer-transfers.ts` |
| C — wallet | 7 → 8 (OB top-up after 6) → 9 (after 6) → 10 (after 11) | `modules/wallet`, `modules/ledger/customer-movements.ts`, `(app)/wallet`, `(app)/statements`, `(app)/send/pay/wallet`, `customer-wallets.ts`, `customer-statements.ts`, `ports/accounts.ts` |
| D — recipients and account | 11 → 12 → 13 → 14 | `modules/recipients`, `components/recipients`, `(app)/recipients`, `modules/identity` (new files), `modules/customers/profile-change.ts`, `modules/notifications`, `(app)/profile/*`, `(app)/notifications`, `me-*` routes, `customer-documents.ts`, `customer-shell.tsx` |
| Then | 15 last | |

- **Wait for the onboarding plan:** Task 2 needs its Task 1, Task 12 its Tasks 1, 4 and 9, and Task 13 its Tasks 4 and 11. Start lanes B and C, Task 1 and Task 11 at once.
- **Shared files that conflict between lanes:** the settings registry and its two counts, spec 25, `packages/i18n` messages, `apps/api/src/app.ts` route registration, `lib/api/schemas.ts` and the generated contract. Use a unique migration timestamp per task. Each PR must carry `main` merged in before it is handed over.
