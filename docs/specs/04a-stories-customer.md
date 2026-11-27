# 04a — Epics & User Stories: Customer App (web + mobile)

**Format.** `ID · Title · Priority · Modules · Rules`. Priority: **M2** = must be in UAT at end of month 2 (web) · **M3** = by mobile go-live (end of month 4) · **Post** = after launch / change request. Unless stated, a story applies to **web and mobile**; mobile delivery is M3 regardless of tag.
Acceptance criteria (AC) use Given/When/Then shorthand. Every story also inherits the **global AC** below.

### Global AC (apply to every customer story)
- G1 Tenant branding (logo, colours, name, legal footer with agent disclosure BR-TN-07) applied from the host / app tenant context.
- G2 All texts via i18n keys; amounts formatted per BR-MN-04; dates in user TZ.
- G3 WCAG 2.2 AA: keyboard reachable, labels, contrast, focus states, screen-reader names.
- G4 Errors show human messages mapped from API error codes ([11](11-api-spec.md) §4); no stack traces.
- G5 Every state-changing request sends an `Idempotency-Key`; double-click/tap safe.
- G6 Analytics event emitted for funnel steps ([18](18-reporting-and-analytics.md) §4).
- G7 Works on latest two versions of Chrome, Safari, Edge, Firefox; iOS 16+, Android 10+.

---

## EPIC C1 — Public site (tenant-branded)
**C1-01 · Landing page · M2 · C1,P2**
As a visitor I want a branded landing page with a live rate calculator so I can see what my recipient gets.
- AC1 Given host `{tenant}.{domain}` (or custom domain) When opened Then tenant brand, hero, corridors list, CTA Sign up/Log in show.
- AC2 Calculator: choose send country/currency + destination; enter amount; shows indicative rate, fee, recipient gets, delivery estimate; refreshes every 30 s; clearly labelled "indicative".
- AC3 Unknown host → platform "brand not found" page (no tenant data leaked). Suspended tenant → maintenance page.

**C1-02 · Legal pages · M2 · C1,P18** — T&Cs, privacy, cookies, complaints, fees page, agent disclosure; versioned per tenant; cookie consent banner (strictly necessary / analytics / marketing) with stored consent.

**C1-03 · SEO & metadata · M3** — per-tenant title, description, favicon, OG image; `robots` disabled on UAT/Dev.

## EPIC C2 — Sign-up & sign-in
**C2-01 · Sign up (individual) · M2 · C2,P1**
- AC1 Fields: email, mobile (E.164 with country picker, default GB), password (min 12, zxcvbn ≥ 3, not in breached list), country of residence (enabled sending countries only), accept T&Cs + privacy (versioned record), marketing consent (separate, unticked).
- AC2 OTP sent to email and SMS (6 digits, 10 min expiry, 5 attempts, resend after 60 s, max 5/hour).
- AC3 Email unique **per tenant** (same email can exist in another tenant as a separate customer). Existing email → generic "check your email" (no enumeration).
- AC4 On success customer state `REGISTERED`, lands on KYC start.

**C2-02 · Sign up as business · M2 · C2,C4** — choice "Personal / Business" at start; business path creates customer type `BUSINESS` with the user as `BIZ_OWNER`, continues to KYB (C4).

**C2-03 · Log in · M2** — email + password then second factor (TOTP, SMS OTP, or passkey); "remember this device" 30 days; generic error on failure; lockout after 5 failures for 15 min (progressive); CAPTCHA after 3 failures.

**C2-04 · Passkey · M2 (web), M3 (mobile)** — register passkey after login; log in with passkey only (phishing-resistant); manage passkeys in C13.

**C2-05 · Forgot password · M2** — email link (30 min single-use) + OTP to phone; resetting revokes all sessions; triggers anti-ATO limit reduction (BR-AML-16) and notification.

**C2-06 · Session management · M2** — (v2.0: web idle 15 min with warning at 14, app lock 5 min, per S14; BR-SE-01) idle 10 min web warning at 9 *(superseded)*; mobile biometric/PIN re-auth after 5 min in background; refresh token rotation; logout everywhere.

**C2-07 · New device detection · M2** — login from unseen device → OTP step-up + email "new sign-in" alert with "This wasn't me" link that freezes the account.

**C2-08 · Web portal sign-in & session (W01) · M2 · BR-SE-01/02** — email + password + code (two-step) or passkey where supported; 15-minute idle sign-out with a 60-second warning; same account, limits and rates as the app.

## EPIC C3 — Individual KYC
**C3-01 · KYC wizard · M2 · C3,P9,P10**
Steps: (1) personal details (legal first/middle/last name, DOB ≥ 18, nationality, occupation from list, employment status); (2) address (UK postcode lookup / manual; EU manual; time at address; previous address if < 3 years [CONFIG]); (3) purpose of account + expected monthly amount band + source of funds; (4) ID document via provider SDK (passport, driving licence, national ID/residence permit); (5) liveness selfie via provider SDK; (6) review & submit.
- AC1 Save & resume: progress saved per step; resume on any device.
- AC2 Provider applicant created with our `external_ref`; results arrive by webhook; screen shows `Verifying…` then outcome.
- AC3 BR-KYC-06 auto-approve or pending; BR-KYC-07 retries; BR-KYC-09 duplicate linkage.
- AC4 Rejected reasons shown generically ("We couldn't verify your document — try again with a clear photo"), never compliance reasons.
- AC5 Address and name changes later require document + review.

**C3-02 · Upgrade tier · M2 · C13,P9** — "Raise my limit": shows current tier, usage vs limits (30d/365d), requirements for next tier; upload documents (proof of address, payslips, bank statements); creates review case; notifies outcome.

**C3-03 · Re-verification · M3** — on document expiry or periodic review, banner + blocked send with clear CTA; re-run doc/liveness only.

**C3-04 · Information request · M2** — when compliance requests info, customer sees task list ("Upload proof of address"), uploads, status returns to review.

## EPIC C4 — Business onboarding (KYB)
**C4-01 · Company search · M2 · C4,P9** — country (UK default) + registration number or name → registry lookup (Companies House / Kyckr / Dojah CAC) → prefill legal name, number, incorporation date, registered address, status, SIC, officers, PSCs. Dissolved/struck-off → block.
**C4-02 · Business details · M2** — trading name/address, website, industry (with prohibited list BR-KYB-03), description, expected monthly volume, countries/currencies, typical counterparties, purpose.
**C4-03 · Directors & UBOs · M2** — list from registry editable; add UBO ≥ 25% (individual or corporate → drill to individuals); each person: name, DOB, nationality, address, ownership %, role; invite each to complete KYC by email link (or owner uploads ID + selfie link sent to them). Progress tracker.
**C4-04 · Business documents · M2 · P10** — certificate of incorporation, proof of business address, ownership chart, optional financials, board resolution/authorisation; drag-drop upload; required list per country.
**C4-05 · Submit & status · M2** — submit → `PENDING_REVIEW`; status page with outstanding items; notifications.
**C4-06 · Business users & roles · M2 · C4,P1** — owner invites users (email), assigns BIZ role; each user does own login + MFA; directors acting as users must be KYC'd [CONFIG].
**C4-07 · Approval policy · M2** — owner sets NONE / ONE / TWO approvers and threshold; changes require owner + MFA; audit logged.
**C4-08 · Maker-checker transfers · M2 · BR-TR-30/31** — maker creates; approvers notified; approver sees full details + indicative vs live rate; approve → re-quote/lock → pay; reject with reason; self-approval impossible.
**C4-10 · Eligibility & applicant (B01) · M2 · BR-KYB-06/07/08** — Ltd and LLP only at launch (others: "coming soon" with email capture); applicant confirms they are a director or uploads a letter of authority; company chosen from Companies House search; registry fields read-only.
**C4-11 · People verify themselves (B02) · M2 · BR-KYB-09** — directors and ≥ 25% owners listed from registry; already-verified people shown as verified; others get their own link (email/SMS), status per person, resend, reminder after 48 h; applicant cannot complete someone else's ID check.
**C4-12 · Instant upload checks (B03) · M2 · BR-KYB-10** — checklist by company type; drag and drop; type/size/date checks on arrival with plain-language errors; virus scan status; encrypted UK storage.
**C4-13 · Application status & to-dos (B04) · M2 · BR-KYB-11** — timeline (submitted → in review → decision), expected decision date (2 business days from complete), reviewer requests appear as to-dos with upload; declined shows neutral wording only.
**C4-14 · Business document library (B05) · M3 · BR-DOC-01..06** — folders, current/old versions, expiry dates with reminders, access history, owner grants per member and folder, download logged; old versions cannot be deleted.
**C4-09 · Bulk payments by CSV · Post** — template download, upload, row validation report, single funding, partial failure handling.

## EPIC C5 — Dashboard
**C5-01 · Home · M2** — greeting, verification banner (if not ACTIVE), wallet balances (if wallet), quick actions (Send, Add money, Convert, Withdraw, Request), favourite recipients (quick send), live rate for the main corridor, monthly limit meter, last 5 transfers with status, "needs action" cards (top-up, requote, failed payout).
**C5-02 · Empty states · M2** — new customer sees onboarding checklist.

## EPIC C6 — Recipients (contacts)
**C6-01 · List & search · M2** — saved recipients with country flag, bank, masked account, verified badge; search; favourites.
**C6-02 · Add recipient (NG bank) · M2 · BR-RC-01..04,BR-NG-03**
- AC1 Select country → currency → payout method (bank) → bank from searchable directory → NUBAN (10 digits, check-digit validated) → **name enquiry** → show returned account name → customer confirms → relationship + optional phone/email.
- AC2 Match logic BR-RC-03; unverified path; mismatch path.
- AC3 Recipient screened; potential match → recipient `PENDING_REVIEW` (customer sees "We're checking this recipient").
- AC4 Biz: maker-created recipients follow approval policy.
- AC5 Step-up (SCA) when adding a recipient.
**C6-03 · Edit / delete · M2** — edit re-runs name enquiry & screening, creates new version; delete = soft delete; in-flight transfers unaffected.
**C6-04 · Recipient for other corridors · M2 (config)** — dynamic form from `corridor.recipient_schema` (e.g. GB sort code/account with CoP, EUR IBAN/BIC) — used for reverse corridor and wallet withdrawals.
**C6-05 · Own account recipient · M2** — mark recipient as "my own account" (relationship SELF) — needed for withdrawals and some purposes.

## EPIC C7 — Send money (core)
**C7-01 · Step 1 Select contact · M2** — choose saved (or "New recipient" → C6-02 inline) ; quick-send from dashboard skips to amount with country/currency/bank prefilled.
**C7-02 · Step 2 Select country · M2** — enabled destination countries for tenant; Nigeria first; disabled countries hidden.
**C7-03 · Step 3 Select currency & amount · M2 · BR-FX-01..05,BR-QT-01**
- AC1 Send currency defaults from residence (GBP/EUR); receive currency from corridor (NGN).
- AC2 Toggle "You send" / "They receive"; indicative quote updates (debounce 300 ms) showing rate, fee, total to pay, recipient gets, delivery estimate.
- AC3 Min/max and remaining limit validated inline (show remaining allowance).
- AC4 Promo code field (validates and shows discount).
- AC5 Rates unavailable (BR-FX-07/08) → disabled with message.
**C7-04 · Step 4 Select bank · M2** — prefilled for saved recipient; for new recipient bank chosen in C6 flow. (Deck step order preserved: contact → country → currency → bank → account; UI may merge steps 4–5 into the recipient form when recipient is new.)
**C7-05 · Step 5 Enter/confirm account · M2** — account number + name check (from C6-02) or confirm saved verified account; mismatch blocks.
**C7-06 · Purpose & details · M2 · BR-TR-02/03** — purpose dropdown; source of funds if threshold; supporting document upload if required; optional reference for recipient (max 18 chars, partner limit).
**C7-07 · Review · M2 · BR-TX-01** — full breakdown, recipient, payment method selection (OB/card/wallet with balance), disclosure, scam warning (contextual: "Has someone asked you to send money urgently?"), T&C tick if first transfer. "Confirm and pay" **locks the quote (15 min countdown)**.
**C7-08 · Pay & SCA · M2** — OB: bank picker → redirect/app-to-app → return → "Payment processing"; Card: hosted fields + 3DS2; Wallet: biometric/PIN or OTP confirmation; on success → tracking screen.
**C7-09 · Lock expiry handling · M2 · BR-QT-06, BR-TR-12** — countdown ends before pay → "Rate expired — refresh"; funds late → requote screen with accept/refund (C11-04).
**C7-10 · Send again · M2** — from history: prefill recipient, amount, purpose; new quote.
**C7-11 · Scheduled / recurring transfers · Post**.

## EPIC C8 — Pay-in methods
**C8-01 · Open Banking (UK: TrueLayer; EU: Yapily) · M2 (sandbox/mock), live per contract** — bank selection list with logos, remember last bank, handle cancellation at bank (back to review with lock still running), mobile app-to-app redirect (M3).
**C8-02 · Card · M2 (behind flag)** — hosted fields, 3DS2, saved cards (token, last4, brand, expiry), delete card, debit-only rule (BR-PI-03), card name check.
**C8-03 · Manual bank transfer · M3 (behind flag, needs virtual account)** — show account details + unique reference + amount + deadline; matching by reference.
**C8-04 · Payment failure UX · M2** — declined/3DS failed/OB rejected → retry with same lock if valid or choose another method.
**C8-05 · Card declined (M25) · M2 · BR-PI-10** — screen says nothing was taken, likely reasons in plain words, primary action Pay by bank, secondary try another debit card; decline code logged not shown; 3 declines in 24 h on one card → card blocked 24 h with message.
**C8-06 · Debit-only and no-fee display (M24, W06) · M2 · BR-PI-07/08/09** — saved card needs CVC only; new card checked as typed (credit cards refused before 3DS); fee line identical to Pay by bank; hosted fields (SAQ A).

## EPIC C9 — Wallet (flag `wallet.enabled`, CF-03)
**C9-01 · Balances · M2** — per-currency balance, available vs pending.
**C9-02 · Add money · M2** — OB/card top-up; limits; pending card hold info (BR-WL-06).
**C9-03 · Convert · M3** — between enabled wallet currencies with quote & lock.
**C9-04 · Withdraw · M2** — to verified own account (BR-WL-05), cooling-off first time, SCA.
**C9-05 · Wallet statement · M2** — movements from ledger; download PDF/CSV.
**C9-06 · Add currency · M3**.
**C9-07 · Pay from wallet (M23) · M2 · BR-WL-12** — after "Slide to pay": balance before/after, SCA, hold placed on approve; shortfall → top up the difference by bank/debit card then continue with the same lock if still valid.
**C9-08 · Wallet disclosures and caps (M21, M22, W05) · M2 · BR-WL-10/11** — "safeguarded, not FSCS protected" on wallet and top-up; top-up free; cap check before payment; first-party name check.

## EPIC C10 — Receive & payment requests
**C10-01 · Own account details · Post (needs principal virtual accounts, OQ-14)** — show sort code/account or IBAN for receiving into wallet.
**C10-02 · Request money by link · M3 behind `modules.req` (new scope: the finalized S14 shows it On; default Off in prod until OQ-37)** — create request (amount, note), share link; payer flow; status; cancel; reminders.
**C10-03 · Receive from Nigeria (reverse corridor) · Post (flag corridor.NG-GB)** — sender in NG via partner collection; recipient in UK paid to bank/wallet.

## EPIC C11 — History & tracking
**C11-01 · List · M2** — filters (status, date, recipient, amount), search by reference; infinite scroll; status chips (customer labels from [07](07-state-machines.md)).
**C11-02 · Detail & timeline · M2** — timeline: created, paid, checks, converted, sent to bank, delivered (with timestamps); amounts; recipient; payment method; reference; partner reference after delivery (customer-safe); actions available by state.
**C11-03 · Receipt · M2** — PDF receipt (BR-TX-02) downloadable and emailed at completion.
**C11-04 · Action needed flows · M2** — top-up (AWAITING_TOP_UP), accept new rate (REQUOTE_REQUIRED), fix recipient or refund (PAYOUT_FAILED/RETURNED).
**C11-05 · Cancel · M2** — available while BR-RF-01 applies; confirmation dialog; refund timeline shown.
**C11-06 · Export CSV · M3** — up to 12 months (W04); web activity rows open a side panel with timeline and PDF receipt.

## EPIC C12 — Reports & statements
**C12-01 · Monthly statement · M2** — PDF per month: opening/closing wallet balance, all transfers and wallet movements, generated from ledger.
**C12-02 · Spending insights · M3** — by month, country, recipient, purpose charts.

## EPIC C13 — Profile, limits, security
**C13-01 · Profile · M2** — view details; edit phone/email (OTP both old & new, anti-ATO); address change requires proof document.
**C13-02 · Limits · M2** — tier, used vs remaining (per-transfer, 30d, 365d), upgrade CTA.
**C13-03 · Security · M2** — change password, MFA methods, passkeys, trusted devices (revoke), active sessions (sign out).
**C13-04 · Documents on file · M2** — list of uploaded docs with status and expiry; upload new version.
**C13-05 · Preferences · M2** — notification channels per category, marketing consent toggles, language (English only now), theme (light/dark — mobile).
**C13-06 · Close account · M3** — BR-WL-08; reasons survey; confirmation; data retention notice.
**C13-07 · Data rights request · M3** — request copy of my data (DSAR) / erasure → creates support case for Client (SLA 1 month).

## EPIC C14 — Notifications
**C14-01 · Transfer status notifications · M2** — email + SMS (configurable) + push (M3) + in-app for: created/awaiting payment, payment received, under review (generic), delivered, failed/action needed, refunded, expired.
**C14-02 · Security notifications · M2** — new device, password changed, MFA changed, email/phone changed (to old and new).
**C14-03 · Notification centre · M2** — in-app list, unread badge, mark read, deep link.
**C14-04 · Marketing messages · M3** — only with consent; unsubscribe link (PECR).
**C14-05 · Rate alerts · M3 · BR-RA-01/02 (new scope, S14 `modules.alerts`)** — set target customer rate per corridor from the amount screen or wallet; list/cancel; push/email when reached (respecting quiet hours); tapping opens a fresh quote.
**C14-06 · Notification centre rules (M26, W07) · M2 · BR-NT-01..03** — always-on categories shown locked; email/SMS settings on web; items deep-link to their screen; 12-month history.

## EPIC C15 — Help & support
**C15-01 · Help centre (M27, W08) · M2 · BR-HC-01..03** — tenant-branded articles (Nexus regulated articles locked), search with no-result logging, categories, available before login from Welcome, "Talk to us" at the bottom.
**C15-02 · Contact support · M2** — create ticket (category, linked transfer optional, message, attachments); view tickets & replies; email notifications.
**C15-03 · Complaint · M2 · BR-CP-01..03** — "Make a complaint" form distinct from support; acknowledgement; tracking; final response with FOS info.
**C15-04 · Built-in support chat (M28, W08) · M3** — chat on every web page and in the app; Realtime updates; attachments (images/PDF); human-only mode when the assistant is off; history on the customer record. Assistant stories **C15-05…07** are in [26](26-ai-support-assistant.md).

## EPIC C16 — Mobile app specifics (M3) — see [22](22-mobile-app.md)
**C16-01 · Tenant resolution** — first launch: invite link / QR / tenant code / email lookup → tenant theme cached; branded builds bypass this.
**C16-02 · Biometric unlock & transaction confirmation (Face ID/Touch ID/Android BiometricPrompt) + app PIN fallback.**
**C16-03 · Push notifications (APNs/FCM via provider) with deep links.**
**C16-04 · Native KYC SDK (camera) integration.**
**C16-05 · App-to-app Open Banking redirect (universal links / app links).**
**C16-06 · Forced/optional update (min version from API).**
**C16-07 · Jailbreak/root detection → warn or block [CONFIG]; screenshot blocking on sensitive screens (Android FLAG_SECURE).**
**C16-08 · Light/dark mode in tenant colours.**
**C16-09 · Offline handling: read-only cached history; send disabled offline.**
