# 17 — Notifications and Content

## 1. Event → notification matrix (customer)
| Event key | Email | SMS | Push (M3) | In-app | Notes |
|-----------|:-----:|:---:|:---------:|:------:|-------|
| `auth.otp` | ✓ | ✓ | – | – | OTP only, no marketing |
| `auth.new_device` | ✓ | ✓ | ✓ | ✓ | "This wasn't me" link |
| `auth.password_changed` / `mfa_changed` / `contact_changed` | ✓ (old + new) | ✓ | ✓ | ✓ | |
| `kyc.submitted` | ✓ | – | ✓ | ✓ | |
| `kyc.approved` | ✓ | ✓ | ✓ | ✓ | |
| `kyc.info_requested` | ✓ | ✓ | ✓ | ✓ | |
| `kyc.rejected` | ✓ | – | ✓ | ✓ | generic wording |
| `kyc.document_expiring` (30 d) / `expired` | ✓ | – | ✓ | ✓ | |
| `transfer.awaiting_payment` | ✓ | – | ✓ | ✓ | with deadline |
| `transfer.funds_received` | ✓ | – | ✓ | ✓ | |
| `transfer.delayed` (24 h) | ✓ | ✓ | ✓ | ✓ | generic |
| `transfer.completed` | ✓ (+ receipt PDF) | ✓ | ✓ | ✓ | recipient optional SMS [CONFIG] |
| `transfer.action_needed` (requote, top-up, payout failed, returned) | ✓ | ✓ | ✓ | ✓ | |
| `transfer.refunded` / `expired` / `cancelled` | ✓ | – | ✓ | ✓ | |
| `transfer.approval_requested` (biz approvers) | ✓ | – | ✓ | ✓ | |
| `wallet.credited` / `withdrawal_completed` | ✓ | – | ✓ | ✓ | |
| `support.ticket_reply` | ✓ | – | ✓ | ✓ | |
| `complaint.acknowledged` / `final_response` | ✓ | – | – | ✓ | regulatory wording |
| `legal.terms_updated` | ✓ | – | – | ✓ | re-acceptance if material |
| `marketing.*` | ✓ | ✓ | ✓ | ✓ | consent required, unsubscribe |

Staff notifications (email + in-console): case assigned, SLA breach, approval requested (maker-checker), invoice issued, statement ready, low prefund, recon break, provider incident, tenant go-live request.

## 2. Rules
- Security/transactional messages cannot be disabled (service messages); others per preference.
- Quiet hours (21:00–08:00 recipient local) for marketing only.
- No sensitive data in SMS/push (no full account numbers, no compliance reasons). Amounts allowed.
- Every message logged (`notify.message`) with provider status; bounces suppress email; SMS failures retry once via alternate provider.
- Templates: Client library (S14-02) with tenant overrides (T13-04) restricted to copy, not variables/legal text.
- Variables: `{{customer.firstName}}`, `{{transfer.ref}}`, `{{transfer.send}}`, `{{transfer.receive}}`, `{{recipient.displayName}}`, `{{tenant.brandName}}`, `{{tenant.supportEmail}}`, `{{links.transfer}}`, `{{principal.disclosure}}` …

## 3. Content managed in-platform
- Help centre (articles, categories, search) — Client master + tenant overrides.
- Legal documents (terms, privacy, cookies, complaints, fees) — versioned with acceptance records.
- Seed help articles (SUP-03): How to send money; Fees and exchange rates explained; How long does a transfer take; Why is my transfer under review (generic); Verifying your identity; Accepted documents; Adding a recipient & name check; What if I entered wrong details; Cancelling & refunds; Paying by bank (Open Banking); Paying by card; Wallet top-up & withdraw; Business accounts & approvals; Security & scams; Making a complaint; Closing your account; Data & privacy; Limits and how to raise them.

## v2.0 additions (finalized mockups)
- New events: `rate_alert.triggered` (push/email, quiet hours apply), `chat.agent_replied` (push if app closed), `chat.ticket_created` (email with reply time), `business.info_requested` (email + B04 to-do), `business.person_invited` (email/SMS link), `document.expiring` (30 days before), `card.blocked_24h`, `setting.maintenance_on` (banner).
- Always-on categories and quiet hours: BR-NT-01..04. Inbox history 12 months.
- Delivery: email via **Postmark** (Supabase Send Email hook for auth emails, API for the rest); SMS via Twilio/Termii (Send SMS hook for OTP); push via Expo.
- Help content: "From Nexus" regulated articles are platform-owned and locked (BR-HC-01); tenant articles versioned (T18).
