# Customer Onboarding on the Website Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new person can join a tenant on its website, verify their email and phone, set up two-step sign-in, pass ID checks (mock provider), and send their first transfer within their tier's limits. They can also reset a forgotten password and see and end their sessions. Staff can review the ID checks that need a person.

**Architecture:**
- Sign-up and password reset go through the API (BFF, as `/v1/me/login` does). The API creates the tenant-scoped Supabase Auth alias login (OQ-38) and the identity account, customer and customer-user link in one transaction. It then verifies email and phone with its own one-time codes, delivered through the existing email and SMS ports.
- A new `kyc` module owns `kyc.*`. It talks to the ID provider only through a new `KycPort`, which has an offline mock using the magic first names in 12 §6. It drives a new customer state machine (07 §5) and a KYC applicant state machine (07 §6).
- Limits move out of `create-transfer.ts` into a tier and limit service (P9-04).

**Tech Stack:** The existing stack, plus three dependencies the user approved on 30 Nov 2026 for C2-01: `libphonenumber-js`, `@zxcvbn-ts/core` and `@zxcvbn-ts/language-common`. Breached passwords are checked with the HIBP range API (k-anonymity) behind a port with an offline mock. It fails open and records a metric. **No other new dependency. No live provider: mocks only.**

**Spec:**
- `docs/specs/04a-stories-customer.md`: C2-01, C2-02 (type choice only), C2-05, C2-06, C2-08, C3-01, C3-02, C3-04.
- `04d-stories-platform-core.md`: P9-01, P9-04, P10-01..03 (the existing documents module is reused).
- `04b`: T4-01.
- `06-business-rules.md`: §6.1 tiers, BR-KYC-01..09, BR-SE-01/02, BR-AML-16.
- `07-state-machines.md`: §5 customer, §6 KYC, §8 document.
- `09-data-model.md`: §4 kyc and documents; `content.legal_document` and `content.acceptance`; `customer.person_identity`.
- `11-api-spec.md`: §3.2.
- `12-integrations.md`: §4.5, §6 (KYC magic values).
- `23-ui-screen-inventory.md`: M02, M03, M05–M07, W01, and §2 routes.
- `25-platform-settings-catalogue.md`: `security.*`, `kyc.*`.

## Global Constraints

- **CLAUDE.md is binding:** rules 1–16, "Never do", and the branch, PR and test conventions. Never merge PRs or push to `main`.
- **State changes only through state machines** in `packages/core/state-machines`:
  - customer (new, 07 §5);
  - KYC applicant (new, 07 §6: `NOT_STARTED → IN_PROGRESS → SUBMITTED → AUTO_APPROVED | PENDING_REVIEW → APPROVED | REJECTED | INFO_REQUESTED → SUBMITTED`; `APPROVED → EXPIRED`);
  - account (existing: `INVITED → ACTIVE`).
  Each transition writes history and `jobs.outbox_event` in the same transaction, with optimistic locking.
- **No enumeration:** sign-up with an existing email, a reset for an unknown email and a wrong code all give the same response as the success path (C2-01 AC3; 13).
- **One-time codes (BR-SE-02):** 6 digits, valid 10 minutes, 5 tries, resend after 60 s, at most 5 an hour. Only hashes are stored, and the code is never logged.
- **Passwords:** at least `security.pwd` (12) characters, zxcvbn score ≥ 3, not in the breached list.
- **Compliance UX (rule 12):** a customer never sees a provider label, screening result or reason code. Rejections read "We couldn't verify your document — try again with a clear photo" (C3-01 AC4).
- **PII:** names, DOB, address and document numbers are stored encrypted (`customer.encrypted_text`, ADR-016), with HMAC search hashes. Never in logs. Fake data only in seeds and tests; the mock KYC magic names are fine.
- **Settings over code (rule 10):** every value below that 25 doesn't already hold becomes a registry entry, marked **Placeholder** where the spec says `[PLACEHOLDER]` or `[CONFIG]`. After each settings change, update the setting count in `packages/core/src/settings/settings.test.ts` and `supabase/tests/13_platform_setting.test.sql`, and the placeholder list.
- **New open questions start at OQ-104.** Record every decision this plan makes in `docs/specs/21-open-questions.md`. Never invent Finance, MLRO or Product sign-off.
- **Branches:** one task per branch, `feat/<storyId>-short-name`, cut from fresh `main`. Stack only where a task needs an unmerged one. **Before telling the user a PR is ready, its base must be `main`.**
- **PR bodies:** start with the attribution lines and end with the Claude Code footer.
- **Shared local DB:** run DB work only through `supabase-turn.sh`.

## Review Focus

1. **Two sign-ups for the same email at the same tenant at the same moment.** Expect exactly one account, and both callers get the same generic answer. Test in Task 2.
2. **A code guessed across resends.** The per-hour cap must hold across new challenges, not only within one. Test in Task 1.
3. **A provider webhook delivered twice, late, or for an applicant already decided by a person.** Expect no second transition and no tier change. Test in Task 5.
4. **A customer who is still `REGISTERED` or `KYC_PENDING_REVIEW` calling the transfer, quote and recipient routes directly.** Expect `CUSTOMER_NOT_ACTIVE`, and no money path reachable. Test in Task 8.
5. **A reset link used twice, or after a newer link was sent.** Expect it refused, and the password unchanged. Test in Task 4.

---

### Task 1: One-time codes, password policy, phone numbers and legal acceptance (C2-01 foundations, P18-01 part)

**Files:**
- Create in `apps/api/src/modules/identity/`: `otp.ts`, `password-policy.ts`, `phone.ts` (with tests).
- Create the port `integrations/ports/breached-password.ts` and its mock `mocks/mock-breached-password.ts`.
- Create `apps/api/src/modules/content/legal.ts` (a new `content` module, 08 §4).
- Migration: `identity.otp_challenge`, `content.legal_document`, `content.acceptance`, with RLS and grants. Seed TERMS and PRIVACY v1 (platform-wide, `tenant_id null`). pgTAP file.
- Add the three approved dependencies to `apps/api`.

**Interfaces:**
- **One-time codes:**
  - `issueOtp(trx, { tenantId, accountId, channel: 'EMAIL' | 'SMS', purpose: 'SIGNUP' | 'PASSWORD_RESET' }, ports): Promise<{ challengeId: string }>`
  - `verifyOtp(trx, { challengeId, code }): Promise<'OK' | 'WRONG' | 'EXPIRED' | 'LOCKED'>`
  - Values come from settings: `security.otp_ttl_seconds` (600), `security.otp_max_attempts` (5), `security.otp_resend_seconds` (60) and `security.otp_max_per_hour` (5). These are BR-SE-02 values, so they are not Placeholders.
- **Passwords:** `checkPassword(password, { email, breached }): Promise<{ ok: true } | { ok: false; reason: 'TOO_SHORT' | 'TOO_WEAK' | 'BREACHED' }>`
- **Breached-password port:** `BreachedPasswordPort.isBreached(sha1Prefix5, suffix): Promise<boolean | null>`. `null` means unavailable: the check fails open and increments the metric `password.breach_check_unavailable`.
- **Phone numbers:** `normalisePhone(input, defaultCountry = 'GB'): string | null` returns E.164.
- **Legal documents:**
  - `currentLegal(trx, tenantId): Promise<{ terms: LegalDoc; privacy: LegalDoc }>` (a tenant's own version wins over the platform one);
  - `recordAcceptance(trx, ctx, accountId, docIds, ip)`.

- [ ] **Step 1: Failing tests**
  - `BR-SE-02 a code is 6 digits and expires after 10 minutes`
  - `BR-SE-02 the sixth wrong code locks the challenge`
  - `BR-SE-02 a resend within 60 s is refused`
  - `BR-SE-02 the sixth code in an hour is refused even across new challenges` (Review Focus 2)
  - `only the hash of a code is stored`
  - `C2-01 AC1 a password of 11 characters is too short`
  - `zxcvbn score 2 is too weak`
  - `a breached password is refused`
  - `the breach check failing lets the password through and counts the metric`
  - `+44 7700 900123 and 07700900123 normalise to +447700900123`
  - `acceptance records the exact legal document versions`
  - pgTAP: RLS isolation of `otp_challenge` and `acceptance`.
- [ ] **Step 2: Run them; expect FAIL.**
- [ ] **Step 3: Implement.** Store the code as an HMAC, as `step-up.ts` does, and send it through the existing `EmailPort` and `SmsPort` with a deterministic reference `otp:<challengeId>:<n>`. The mock breached list is a fixed set of fake passwords; the `password123456` family is breached.
- [ ] **Step 4: Run unit tests, pgTAP, lint, typecheck and format; expect PASS.**
- [ ] **Step 5: Commit** `C2-01: one-time codes, password policy, phone numbers and legal acceptance`.

---

### Task 2: Sign-up API (C2-01, C2-02 type choice)

**Files:**
- Create `apps/api/src/http/routes/me-signup.ts` (+ integration test) and `apps/api/src/modules/identity/signup.ts`.
- Create the customer state machine: `packages/core/src/state-machines/customer.ts` (+ test).
- Modify `packages/db/admin` (a `createAuthUser` helper; the only place allowed a service client) and `app.ts`/`index.ts` deps.
- Run `pnpm api:generate`.

**Interfaces:**
- **Routes:**
  - `POST /v1/me/signup { type: 'INDIVIDUAL' | 'BUSINESS', email, phone, password, residenceCountry, acceptedLegalIds: string[], marketingConsent: boolean }` returns `202 { signupId }` every time.
  - `POST /v1/me/verify-otp { signupId, channel, code }` returns `200 { emailVerified, phoneVerified }`.
  - `POST /v1/me/otp/resend { signupId, channel }`
- **Customer state machine:** `CUSTOMER_TRANSITIONS` covering `REGISTERED>KYC_IN_PROGRESS`, `KYC_IN_PROGRESS>KYC_PENDING_REVIEW`, `KYC_PENDING_REVIEW>ACTIVE`, `KYC_PENDING_REVIEW>KYC_IN_PROGRESS` (retry or info request), `KYC_PENDING_REVIEW>REJECTED` and `KYC_IN_PROGRESS>REJECTED`, each with an event name, plus `advanceCustomer(trx, ctx, customerId, event, to, reason)` in `modules/customers`.
  - 07 §5 lists only states, so these transitions are derived. Record that as **OQ-104**.
- **Signup service:** `signup(db, deps, input, host)` creates, in one transaction:
  - the auth user (alias email from `loginAlias`);
  - `identity.user_account` (status `INVITED`, actor `CUSTOMER`);
  - `customer.customer` (status `REGISTERED`, tier `T0`, `residence_country`, `marketing_consent`) and the ACTIVE `customer_user` link (memory: P1-01 requires this);
  - the acceptances;
  - an email code and an SMS code.
  When both codes are verified, the account moves `INVITED → ACTIVE` (existing transition). Record as **OQ-105**: "an account is INVITED until both codes are verified; sign-in refuses it until then".
  - A BUSINESS sign-up creates type `BUSINESS` with the user as `BIZ_OWNER` and continues to the existing KYB flow.

- [ ] **Step 1: Failing tests**
  - `C2-01 AC1 a residence country that is not an enabled sending country is refused`
  - `C2-01 AC3 the same email at another tenant is a separate customer`
  - `C2-01 AC3 an existing email gets the same 202 and no second account, and the owner gets an email that someone tried to sign up`
  - `two concurrent sign-ups for one email create one account` (Review Focus 1)
  - `C2-01 AC2 both codes verified make the account ACTIVE and the customer stays REGISTERED at T0`
  - `an INVITED account cannot sign in`
  - `C2-02 a business sign-up creates a BUSINESS customer with the user as BIZ_OWNER`
  - `marketing consent is stored separately and defaults to false`
  - `the password is never logged or returned`
  - unit tests for every customer transition, and that undeclared ones are refused.
- [ ] **Step 2: Run them; expect FAIL.**
- [ ] **Step 3: Implement.** Resolve the tenant from the host, as `me-login.ts` does. Rate-limit by IP and email (429). If the auth user is created but the database transaction fails, delete the auth user again.
- [ ] **Step 4: Run tests, pgTAP, `api:generate`, lint and typecheck; expect PASS.**
- [ ] **Step 5: Commit** `C2-01, C2-02: sign-up API with email and phone codes`.

---

### Task 3: Sign-up screens on the website (M02, M03, two-step set-up)

**Files:**
- Create `apps/customer-web/src/app/(public)/signup/` (`page.tsx`, `actions.ts`), `(public)/verify/`, and `(public)/signup/two-step/` (TOTP enrolment).
- Add i18n keys in `packages/i18n` and an E2E test.

**Interfaces:**
- Consumes the Task 2 routes and the existing two-step (TOTP) pages and `@nexus/web-auth`.
- Produces this route flow: `/signup → /verify → /signup/two-step → /onboarding/kyc/personal`.
- The second factor for a new customer is an authenticator app (TOTP), the same one sign-in already asks for. SMS as a second factor comes later. Record as **OQ-106**, which needs Product sign-off.

- [ ] **Step 1: Failing tests**
  - DOM: `the T&Cs box is unticked and required`, `marketing consent is a separate unticked box`, `the password meter shows why a password is refused`.
  - E2E: `a new customer signs up, enters both codes from the mock outbox, sets up the authenticator and lands on the ID check`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** the pages from mockups M02 and M03, using design tokens and i18n keys only. Resend buttons are disabled for 60 s.
- [ ] **Step 4: Run console and website unit tests and E2E; expect PASS.**
- [ ] **Step 5: Commit** `C2-01: sign-up and code screens on the website`.

---

### Task 4: Forgot password (C2-05) and anti-ATO limits (BR-AML-16)

**Files:**
- Create `apps/api/src/modules/identity/password-reset.ts`, `security-events.ts`, `apps/api/src/http/routes/me-password-reset.ts`, and `apps/customer-web/src/app/(public)/forgot-password/` (with a reset page).
- Migration: `identity.password_reset` (token hash, expires, used_at) and `identity.security_event`, with RLS and pgTAP.

**Interfaces:**
- **Routes:**
  - `POST /v1/me/password-reset { email }` returns 202 every time, and emails a link valid 30 minutes and usable once.
  - `POST /v1/me/password-reset/complete { token, smsCode, newPassword }`
- **Security events:**
  - `recordSecurityChange(trx, ctx, accountId, kind: 'PASSWORD' | 'EMAIL' | 'PHONE' | 'MFA' | 'DEVICE')`
  - `atoWindow(trx, tenantId, customerId): Promise<{ until: Date; capMinor: bigint } | null>`
  - Settings: `security.ato_hours` 24 and `security.ato_limit` £500. BR-AML-16 marks both `[CONFIG]`, so they are Placeholders.
- **On completion:**
  - all sessions are revoked, reusing the deactivation's sign-out-everywhere code;
  - a notification goes to the email (the "old channel");
  - a security event is recorded.

- [ ] **Step 1: Failing tests**
  - `C2-05 an unknown email gets the same 202`
  - `the link works once`
  - `a newer link makes the older one invalid` (Review Focus 5)
  - `an expired link is refused`
  - `the SMS code is required`
  - `resetting signs out every session`
  - `BR-AML-16 a reset opens a 24 h window capping transfers at £500` (`atoWindow` returns it)
  - `the new password follows the password policy`
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** Store only the token hash; the link is `${webUrl}/forgot-password/reset#<token>`. Change the password through `packages/db/admin`.
- [ ] **Step 4: Run tests, pgTAP and E2E (`reset from the mock outbox`); expect PASS.**
- [ ] **Step 5: Commit** `C2-05: forgot password with email link and phone code, sessions revoked`.

---

### Task 5: KYC module, provider port and webhooks (P9-01)

**Files:**
- Create in `apps/api/src/modules/kyc/`: `index.ts`, `applicants.ts` and `webhook.ts`.
- Create `integrations/ports/kyc.ts` and `mocks/mock-kyc.ts`.
- Create the applicant state machine: `packages/core/src/state-machines/kyc-applicant.ts`.
- Migration: `kyc.applicant`, `kyc.check` and `kyc.tier_change` as in 09 §4, with RLS forced, grants and pgTAP.
- Modify the webhook route so it accepts provider `mock-kyc` (verify signature → store `provider_event` → enqueue → 200).

**Interfaces:**
- **Port (12 §4.5):**
  - `KycPort.createApplicant({ externalRef, level: 'basic-kyc', firstName, lastName }): Promise<{ providerApplicantId }>`
  - `sdkToken(providerApplicantId, level): Promise<{ token, expiresAt }>`
  - `getResult(providerApplicantId): Promise<{ answer: 'GREEN' | 'RED' | 'AMBER' | 'PENDING', labels: string[] }>`
  - `parseWebhook(rawBody, headers): KycEvent | null`
  - **Mock (12 §6):** first name `Green` auto-approves, `Red` rejects, `Amber` goes to review. A mock "complete" call emits a signed webhook to our route, as the card mock does.
- **Module:**
  - `startApplicant(trx, ctx, customerId)`
  - `onKycEvent(db, event)` is idempotent per provider event id. It ignores an event for an applicant already decided by a person (Review Focus 3).
  - `applicantFor(trx, ctx, customerId)`
  - Results and redacted raw data go to `kyc.check`. The mock's document images are copied into the `documents` bucket through the documents module (P9-01 retention).

- [ ] **Step 1: Failing tests**
  - `P9-01 the applicant carries our external_ref`
  - `a webhook is stored, acknowledged and processed once`
  - `a duplicate webhook does nothing`
  - `a webhook for an applicant a reviewer already decided does nothing`
  - `a bad signature is refused`
  - unit tests for every applicant transition
  - pgTAP isolation for the three tables.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** The adapter is picked from `CONNECTOR_MODE`; the mock is refused in production (EC-ST-14).
- [ ] **Step 4: Run tests and pgTAP; expect PASS.**
- [ ] **Step 5: Commit** `P9-01: KYC module, provider port with mock, webhooks`.

---

### Task 6: KYC wizard API and decisions (C3-01, BR-KYC-06..09)

**Files:**
- Create `apps/api/src/modules/kyc/wizard.ts`, `decide.ts` and `apps/api/src/http/routes/customer-kyc.ts` (+ integration tests).
- Migration: `customer.person_identity` (platform scope, 09) if missing, and the settings below. pgTAP.

**Interfaces:**
- **Routes:**
  - `GET /v1/customer/kyc` returns `{ status, steps: [{ key, done }], tasks: [] }`. The statuses shown to the customer are `NOT_STARTED | IN_PROGRESS | VERIFYING | APPROVED | RETRY | UNDER_REVIEW | REJECTED`.
  - `PUT /v1/customer/kyc/steps/{personal|address|purpose}`
  - `POST /v1/customer/kyc/sdk-token`
  - `POST /v1/customer/kyc/submit`
- **Customer transitions:**
  - the first step saved moves the customer to `KYC_IN_PROGRESS`;
  - submitting moves them to `KYC_PENDING_REVIEW`;
  - the decision moves them to `ACTIVE` (tier T1 plus a `kyc.tier_change` row), back to `KYC_IN_PROGRESS` (retry), or to `REJECTED`.
- **Decision logic:** `decideAutomatically(trx, ctx, applicantId)`:
  - **BR-KYC-06:** auto-approve only when the result is GREEN, screening is clear (existing screening port), the risk band is LOW and `kyc.auto` is on. Otherwise the applicant goes to `PENDING_REVIEW` (Task 9's queue).
  - **BR-KYC-07:** after `kyc.max_attempts` (3, `[CONFIG]`, so a Placeholder) failed attempts the customer is `REJECTED`.
  - **BR-KYC-08:** the customer must be 18 or over and resident in an enabled sending country.
  - **C3-01 address step:** a previous address is required if they've lived at the current one for less than `kyc.address_history_years` (3, `[CONFIG]`, Placeholder).
  - **BR-KYC-09:** a duplicate is detected by doc-number hash, or by a hash of the normalised name and DOB, across tenants. It links to the same `person_identity`. If the existing customer is blocked or exited, the case goes to the MLRO. Record the minimal matching as **OQ-107**; P8-06's full matching comes later.

- [ ] **Step 1: Failing tests**
  - `C3-01 AC1 a saved step resumes on another device`
  - `BR-KYC-08 a DOB under 18 is refused`
  - `C3-01 an address under 3 years needs a previous address`
  - `BR-KYC-06 Green + clear screening + LOW risk is ACTIVE at T1`
  - `BR-KYC-06 Green with a screening hit goes to review`
  - `Amber goes to review`
  - `BR-KYC-07 the third Red rejects onboarding`
  - `C3-01 AC4 the customer sees RETRY, never a provider label`
  - `BR-KYC-09 a second customer with the same document at another tenant links to one person_identity`
  - `BR-KYC-09 a duplicate of an exited customer goes to the MLRO`
  - `every customer status change writes history and an outbox event`
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** Personal and address fields are stored encrypted in `customer.individual_profile`.
- [ ] **Step 4: Run tests, pgTAP and `api:generate`; expect PASS.**
- [ ] **Step 5: Commit** `C3-01: KYC wizard API and automatic decisions`.

---

### Task 7: KYC wizard screens (M05–M07, `/onboarding/kyc/{step}`)

**Files:**
- Create `apps/customer-web/src/app/(app)/onboarding/kyc/[step]/` covering `personal`, `address`, `purpose`, `identity`, `selfie` and `review`.
- Create `components/kyc/mock-sdk.tsx` (mock mode only) and a `Verifying…` page.
- Add a home banner for `KYC_PENDING_REVIEW` (M07).
- Add i18n keys and E2E tests.

**Interfaces:**
- Consumes the Task 6 routes.
- **Routing:** a customer who isn't ACTIVE is sent from `/home` and `/send` to their next KYC step.
- **Mock SDK:** in mock mode it shows a document-type choice and a "capture" button, and calls the mock's complete. The real Sumsub WebSDK comes later behind the same component props `{ token, onDone }`.

- [ ] **Step 1: Failing tests**
  - E2E: `a Green customer finishes the wizard and can open Send`
  - E2E: `an Amber customer sees "We're checking your details" and cannot send`
  - E2E: `a Red customer sees the generic retry message`
  - DOM: `the occupation is chosen from a list`, `the review page shows every answer with edit links`.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** from mockups M05–M07, with save and resume per step.
- [ ] **Step 4: Run tests; expect PASS.**
- [ ] **Step 5: Commit** `C3-01: KYC wizard screens on the website`.

---

### Task 8: Tiers and limits (P9-04), `GET /v1/me/limits`

**Files:**
- Create `apps/api/src/modules/kyc/limits.ts` and `apps/api/src/http/routes/me-limits.ts`.
- Create the website page `/profile/limits` (read-only part).
- Modify `modules/transfers/create-transfer.ts`, replacing the inline `kyc.tier1` with `limitsFor`.
- Add the settings below.

**Interfaces:**
- **Limit service:** `limitsFor(trx, ctx, customerId): Promise<{ tier, perTransfer: Money, rolling30: { cap, used, remaining }, rolling365: { cap, used, remaining }, atoCap: Money | null }>`.
  - Usage is summed across every customer linked to the same `person_identity` (BR-KYC-01).
  - The Task 4 ATO window caps it further.
- **Settings:** 06 §6.1 values not yet in the registry, all Placeholders (OQ-27):
  - `kyc.tier1_per_transfer` £1,000 and `kyc.tier1_yearly` £12,000;
  - `kyc.tier2_per_transfer` £15,000 and `kyc.tier2_yearly` £100,000;
  - `kyc.tier3_per_transfer` £25,000, `kyc.tier3_monthly` £60,000 and `kyc.tier3_yearly` £500,000.

- [ ] **Step 1: Failing tests**
  - `T0 cannot send`
  - `BR-KYC-01 a T1 customer's second transfer over the 30-day cap is refused`
  - `BR-KYC-01 usage at a linked customer of another tenant counts`
  - `BR-AML-16 during the ATO window a £600 transfer is refused`
  - `a REGISTERED or KYC_PENDING_REVIEW customer gets CUSTOMER_NOT_ACTIVE from quote, recipient and transfer routes` (Review Focus 4)
  - `GET /v1/me/limits returns used and remaining as strings`
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** with indexed rolling sums (09 §257), money in bigint.
- [ ] **Step 4: Run tests; expect PASS.**
- [ ] **Step 5: Commit** `P9-04: tier and limit service, limits page`.

---

### Task 9: KYC review queue for staff (T4-01)

**Files:**
- Create `apps/api/src/modules/kyc/review.ts`.
- Create the tenant routes `/v1/tenant/compliance/kyc[/{id}]` and the platform routes `/v1/platform/compliance/kyc[/{id}]`, with their auth middleware scoped to those paths.
- Create the console pages `/t/[tenantSlug]/compliance/kyc` and `/admin/compliance/kyc`.

**Interfaces:**
- **Who reviews:** an applicant in `PENDING_REVIEW` is a queue item. It goes to the tenant's first line where the tenant reviews (CF-08, the same rule `openCase` uses), otherwise to the MLRO. The `compliance.case` table is transfer-only (`transfer_id not null`), so the queue lives in the kyc module. Record as **OQ-108**.
- **Decision:** `decideKyc(trx, ctx, applicantId, decision: 'APPROVE' | 'REQUEST_INFO' | 'REJECT' | 'ESCALATE', { tier?, reasonCode?, templateKey?, rationale })`. It requires a step-up token, and the SLA uses `comp.sla_first_line_hours` and `comp.sla_mlro_hours`.
- **Detail view:**
  - document images open through a signed view URL with a reason; every view is written to `document.access_log`;
  - provider labels and screening results are shown to staff only;
  - personal data is masked to what the role allows.

- [ ] **Step 1: Failing tests**
  - `T4-01 approve sets the tier and makes the customer ACTIVE`
  - `reject records an internal reason code and the customer sees the generic message`
  - `escalate moves the item to the MLRO and the first line can no longer decide it`
  - `a decision without a step-up token is refused`
  - `a tenant cannot see another tenant's applicants`
  - `viewing a document image writes an access log row`
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement** the list (oldest first, with SLA) and the detail with decision buttons from the API `actions` array.
- [ ] **Step 4: Run tests and pgTAP; expect PASS.**
- [ ] **Step 5: Commit** `T4-01: KYC review queue for first line and MLRO`.

---

### Task 10: Information requests (C3-04) and raising a limit (C3-02)

**Files:**
- Create `apps/api/src/modules/kyc/tasks.ts`.
- Migration: `kyc.info_request` (applicant or upgrade, `doc_type` keys, status), with RLS and pgTAP.
- Create the website pages `/onboarding/kyc/tasks` and the "Raise my limit" action on `/profile/limits`.
- Notifications go through `notify.message` (customer notices, C11-03).

**Interfaces:**
- **Customer view:** `REQUEST_INFO` (Task 9) creates tasks such as "Upload proof of address". The customer uploads through the existing documents module (`requestUpload` / `completeUpload`, malware scan, only CLEAN leaves quarantine). When every task is done, the applicant goes back to `SUBMITTED` and then `PENDING_REVIEW`.
- **Raise my limit:** `POST /v1/customer/kyc/upgrade-requests { targetTier: 'T2' }` (needs `kyc.poa` documents) creates a review item of kind `TIER_UPGRADE` in the Task 9 queue. Approving it writes `kyc.tier_change` T1 → T2.

- [ ] **Step 1: Failing tests**
  - `C3-04 a requested document shows as a task and uploading it returns the applicant to review`
  - `an INFECTED upload does not complete the task`
  - `C3-02 the limits page shows usage and what the next tier needs`
  - `C3-02 an approved upgrade raises the tier and the 30-day cap`
  - `the customer is notified of the outcome without any reason`
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement.** **Step 4: Run tests and E2E; expect PASS.**
- [ ] **Step 5: Commit** `C3-04, C3-02: information requests and raising a limit`.

---

### Task 11: Sessions on the website (C2-06, C2-08)

**Files:**
- Create `apps/api/src/http/routes/me-sessions.ts` and a security-definer SQL function `identity.my_sessions()` (no direct read of `auth.*` from app roles otherwise).
- Create the website components `components/session/idle-guard.tsx` and the page `/profile/security`.

**Interfaces:**
- **Routes:** `GET /v1/me/sessions`, `DELETE /v1/me/sessions/{id}`, and `DELETE /v1/me/sessions` ("sign out everywhere").
- **Idle sign-out (BR-SE-01):** after `security.sesscust_web` minutes (15) with a warning 60 seconds before (C2-08).

- [ ] **Step 1: Failing tests**
  - `C2-08 the warning shows 60 s before sign-out and "Stay signed in" resets the timer`
  - `after 15 idle minutes the website signs out`
  - `a customer sees only their own sessions`
  - `ending one session leaves the others`
  - `sign out everywhere ends all of them`
- [ ] **Step 2: Run; expect FAIL.** **Step 3: Implement.** **Step 4: Run tests; expect PASS.**
- [ ] **Step 5: Commit** `C2-06, C2-08: sessions and idle sign-out on the website`.

---

### Task 12: Onboarding journeys, demo and handover

**Files:**
- Create `e2e/onboarding-journeys.spec.ts`, `docs/demo/handover-onboarding.md`, and a new scene in `docs/demo/transfer-journey.md`.

- [ ] **Step 1: Journeys**
  - (a) Sign up → codes → authenticator → KYC Green → first transfer within T1.
  - (b) Amber → first line approves → send.
  - (c) Red three times → rejected, with the generic copy throughout.
  - (d) Info request → upload → approved.
  - (e) Forgot password → every session ends → a £600 transfer is refused for 24 h.
- [ ] **Step 2: Run the full suite** (unit, integration, pgTAP, E2E) and `scripts/ledger-invariants.sql`; expect all to pass.
- [ ] **Step 3: Write the handover** listing every OQ from OQ-104, with its owner, and the go-live blockers: a live Sumsub adapter, live HIBP, MLRO sign-off of tier values (OQ-27), SMS as a second factor, passkeys (C2-04), new-device detection (C2-07), DSAR (P17-03).
- [ ] **Step 4: Commit** `P22-05: onboarding journeys, demo scene and handover`.

---

## Order and lanes

| Lane | Tasks | Notes |
|---|---|---|
| A | 1 → 2 → 3, then 4 | Sign-up and password reset |
| B | 5 → 6 → 7 | KYC; starts at once, independent of lane A until Task 7's E2E needs Task 3 |
| C | 11 | Independent |
| Then | 8 (after 4 and 6), 9 (after 6), 10 (after 9), 12 last | |

Settings counts and spec 25 conflict between lanes. Each PR must carry `main` merged in before it's handed over.
