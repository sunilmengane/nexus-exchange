# 07 — State Machines

> Implement each machine as an explicit transition table in code (`packages/core/src/state-machines/*.ts`). A transition is only valid if listed here. Every transition: (1) runs in one DB transaction with optimistic locking (`version` column), (2) writes a `*_status_history` row, (3) writes an outbox event `{aggregate}.{new_status}`, (4) is idempotent (re-applying the same transition with the same causation id is a no-op). Invalid transitions throw `InvalidStateTransition` and are logged as errors.

## 0. Step execution on serverless (v2.0)
Each step handler runs inside a job invocation that may be killed at any time (function timeout, deploy, crash). Rules:
1. **Before an external call**, record intent in the same transaction as a sub-state or attempt row (e.g. `payout_attempt.status = SUBMITTING`, with our deterministic reference) and commit.
2. **Make the call** with that reference as the provider idempotency key.
3. **Record the result** and transition in a new transaction.
4. **On re-run** (message re-delivered after the visibility timeout), a handler that finds an attempt in `SUBMITTING` must **query the provider by our reference** before doing anything; if the provider has it, record that result; if the provider cannot say, move to the "unknown" path (`PAYOUT_PENDING_CONFIRMATION`, BR-TR-24), never resubmit automatically.
5. Timers are pgmq delayed messages; a timer handler re-reads the aggregate and does nothing if the state has moved on.

## 1. Transfer

### 1.1 States
| State | Meaning | Customer-facing label | Terminal |
|-------|---------|----------------------|---------|
| `DRAFT` | Business maker saved, not submitted | Draft | |
| `PENDING_APPROVAL` | Waiting for business approver(s) | Awaiting approval | |
| `AWAITING_PAYMENT` | Quote locked; waiting for customer to pay | Waiting for your payment | |
| `PAYMENT_PROCESSING` | Pay-in initiated (OB authorised / card auth / bank transfer pending) | Payment processing | |
| `AWAITING_TOP_UP` | Under-paid bank transfer | Action needed | |
| `REQUOTE_REQUIRED` | Funds arrived after lock & rate moved beyond tolerance | Action needed: confirm new rate | |
| `FUNDS_RECEIVED` | Funds settled in safeguarding / wallet debited | Payment received | |
| `SCREENING` | Automated sanctions/AML/fraud checks running | Checking | |
| `ON_HOLD` | Compliance/fraud hold (case open) | Under review | |
| `READY_FOR_FX` | Cleared, waiting for FX booking | Processing | |
| `FX_BOOKED` | Currency bought | Processing | |
| `AWAITING_LIQUIDITY` | Partner prefund insufficient | Processing | |
| `PAYOUT_SUBMITTED` | Sent to payout partner, acknowledged | Sending to bank | |
| `PAYOUT_PENDING_CONFIRMATION` | Ambiguous/unknown partner status | Sending to bank | |
| `COMPLETED` | Partner confirmed credit to recipient | Delivered | ✓ (can → `RETURNED`) |
| `PAYOUT_FAILED` | Partner definitively rejected | Action needed | |
| `RETURNED` | Credited then returned by beneficiary bank | Action needed | |
| `REFUND_PENDING` | Refund initiated | Refund in progress | |
| `REFUNDED` | Refund settled | Refunded | ✓ |
| `CANCELLED` | Cancelled before funds received | Cancelled | ✓ |
| `EXPIRED` | No payment within 24 h / approval expired | Expired | ✓ |
| `REJECTED` | Compliance rejected (funds then go `REFUND_PENDING` or `FROZEN`) | Cancelled | |
| `FROZEN` | Funds frozen by MLRO (sanctions/SAR consent) | Under review | |

### 1.2 Transitions
| From | Event / trigger | To | Guard / side effects |
|------|-----------------|----|---------------------|
| — | `create` (individual) | `AWAITING_PAYMENT` | BR-TR-01; quote locked; ledger: none |
| — | `create` (business, approval needed) | `PENDING_APPROVAL` | indicative quote |
| — | `saveDraft` (business) | `DRAFT` | |
| `DRAFT` | `submit` | `PENDING_APPROVAL` / `AWAITING_PAYMENT` | policy |
| `PENDING_APPROVAL` | `approve` (final) | `AWAITING_PAYMENT` | re-quote + lock (BR-TR-30) |
| `PENDING_APPROVAL` | `reject` | `CANCELLED` | |
| `PENDING_APPROVAL` | `approvalTimeout` | `EXPIRED` | 7 days |
| `AWAITING_PAYMENT` | `payInInitiated` | `PAYMENT_PROCESSING` | |
| `AWAITING_PAYMENT` | `walletDebited` | `FUNDS_RECEIVED` | ledger hold→post |
| `AWAITING_PAYMENT` | `cancel` | `CANCELLED` | |
| `AWAITING_PAYMENT` | `paymentTimeout` (24 h) | `EXPIRED` | |
| `PAYMENT_PROCESSING` | `fundsSettled` within lock | `FUNDS_RECEIVED` | ledger pay-in posting |
| `PAYMENT_PROCESSING` | `fundsSettled` after lock, within tolerance | `FUNDS_RECEIVED` | BR-TR-12 |
| `PAYMENT_PROCESSING` | `fundsSettled` after lock, beyond tolerance | `REQUOTE_REQUIRED` | ledger pay-in posting |
| `PAYMENT_PROCESSING` | `fundsShort` | `AWAITING_TOP_UP` | ledger pay-in posting |
| `PAYMENT_PROCESSING` | `paymentFailed` (declined, 3DS fail, OB rejected) | `AWAITING_PAYMENT` | if lock valid, else `EXPIRED` |
| `PAYMENT_PROCESSING` | `cancel` | `CANCELLED` | only if provider confirms not executed |
| `PAYMENT_PROCESSING` | `paymentTimeout` | `EXPIRED` | |
| `AWAITING_TOP_UP` | `fundsSettled` (sum ≥ total) | `FUNDS_RECEIVED` | |
| `AWAITING_TOP_UP` | `customerChoseRefund` / timeout 48 h | `REFUND_PENDING` | |
| `REQUOTE_REQUIRED` | `requoteAccepted` | `FUNDS_RECEIVED` | new quote snapshot linked |
| `REQUOTE_REQUIRED` | `customerChoseRefund` / timeout 48 h | `REFUND_PENDING` | |
| `FUNDS_RECEIVED` | `startScreening` (auto) | `SCREENING` | |
| `SCREENING` | `screeningClear` & no rule hit & mode AUTO | `READY_FOR_FX` | |
| `SCREENING` | `screeningHit` / `ruleHold` / manual-approval threshold | `ON_HOLD` | case created |
| `ON_HOLD` | `release` (reviewer) | `READY_FOR_FX` | permission per CF-08 |
| `ON_HOLD` | `reject` | `REJECTED` | MLRO or first-line where allowed |
| `ON_HOLD` | `freeze` (MLRO) | `FROZEN` | |
| `FROZEN` | `unfreeze` (MLRO) | `READY_FOR_FX` / `REFUND_PENDING` | |
| `REJECTED` | `autoRefund` | `REFUND_PENDING` | unless frozen |
| `READY_FOR_FX` | `fxBooked` | `FX_BOOKED` | ledger FX posting |
| `READY_FOR_FX` | `cancelBySupport` | `REFUND_PENDING` | full refund |
| `FX_BOOKED` | `submitPayout` ok | `PAYOUT_SUBMITTED` | partner pinned |
| `FX_BOOKED` | `insufficientLiquidity` | `AWAITING_LIQUIDITY` | |
| `FX_BOOKED` | `cancelBySupport` | `REFUND_PENDING` | BR-RF-02 |
| `AWAITING_LIQUIDITY` | `liquidityRestored` | `FX_BOOKED` → resubmit | |
| `FX_BOOKED`/`PAYOUT_SUBMITTED` | `submitAmbiguous` (timeout/5xx) | `PAYOUT_PENDING_CONFIRMATION` | poller starts |
| `PAYOUT_SUBMITTED` / `PAYOUT_PENDING_CONFIRMATION` | `payoutSucceeded` | `COMPLETED` | ledger payout posting; revenue recognised |
| `PAYOUT_SUBMITTED` / `PAYOUT_PENDING_CONFIRMATION` | `payoutFailed` (definitive) | `PAYOUT_FAILED` | ledger reversal of payout reservation |
| `PAYOUT_PENDING_CONFIRMATION` | `partnerSaysNotFound` after 2 h + Ops confirm | `FX_BOOKED` | Ops-only, maker-checker, new attempt number |
| `PAYOUT_FAILED` | `recipientCorrected` | `FX_BOOKED` | new recipient snapshot; re-screen; NIP verify |
| `PAYOUT_FAILED` | `refund` | `REFUND_PENDING` | |
| `COMPLETED` | `payoutReturned` | `RETURNED` | |
| `RETURNED` | `recipientCorrected` | `FX_BOOKED` | |
| `RETURNED` | `refund` | `REFUND_PENDING` | |
| `REFUND_PENDING` | `refundSettled` | `REFUNDED` | ledger refund posting, revenue reversal |
| `REFUND_PENDING` | `refundFailed` | `REFUND_PENDING` (attempt+1) + Ops alert | |

### 1.3 Timers
| Timer | Default | Action |
|-------|---------|--------|
| Quote lock | 15 min | UI countdown; after expiry new payments require re-quote |
| Payment timeout | 24 h | `EXPIRED` |
| Requote/top-up decision | 48 h | auto-refund |
| Approval timeout | 7 days | `EXPIRED` |
| Payout confirmation poller | backoff to 72 h | escalate at 2 h |
| Hold SLA | 24 h first-line / 72 h MLRO | escalation alerts |
| "Taking longer" notice | 24 h from funds received | notification |

## 2. Payment (pay-in) — `payment_intent`
`CREATED → REQUIRES_ACTION (redirect/3DS) → AUTHORISED → CAPTURED/EXECUTED → SETTLED` ; failures: `FAILED`, `CANCELLED`, `EXPIRED`; late capture: `CANCELLED | EXPIRED → CAPTURED` (the acquirer took the money after we cancelled; recorded, never funds the transfer, posted to suspense and refunded, P6-02, OQ-70, OQ-82); post-settle: `REFUND_PENDING → REFUNDED (partial|full)`, `CHARGEBACK_OPEN → CHARGEBACK_WON | CHARGEBACK_LOST`; a chargeback opens from `CAPTURED`, `SETTLED`, `REFUND_PENDING` (it arrived while our refund of unmatched money waited: the refund is then never sent, Ops is alerted, P6-02) or `REFUNDED`.
Rules: webhook-driven; out-of-order events ignored if they would move backwards (state rank); duplicate events deduped by provider event id.

## 3. Payout — `payout_attempt`
`CREATED → SUBMITTING → SUBMITTED → (PENDING_CONFIRMATION) → SUCCEEDED | FAILED`; `SUCCEEDED → RETURNED`. One transfer may have many attempts; at most one attempt may be in a non-terminal state at a time (DB partial unique index).

## 4. FX trade — `fx_trade`
`REQUESTED → BOOKED → SETTLED` | `FAILED`. Batch trades allocate to transfers via `fx_trade_allocation`.

## 5. Customer
| State | Meaning |
|-------|---------|
| `REGISTERED` | Email/phone verified, no KYC |
| `KYC_IN_PROGRESS` | Wizard started |
| `KYC_PENDING_REVIEW` | Submitted, needs review |
| `ACTIVE` | Approved (tier ≥ T1) |
| `RESTRICTED` | Limited (e.g. document expired, re-KYC due) — can receive/withdraw, cannot send |
| `FROZEN` | Compliance/fraud freeze — read-only |
| `REJECTED` | Onboarding rejected |
| `CLOSING` | Closure requested, balance being returned |
| `CLOSED` | Closed by customer |
| `CLOSED_BY_COMPLIANCE` | Exited |

## 6. KYC check / KYB application
KYC: `NOT_STARTED → IN_PROGRESS → SUBMITTED → AUTO_APPROVED | PENDING_REVIEW → APPROVED | REJECTED | INFO_REQUESTED → SUBMITTED`; `APPROVED → EXPIRED` (doc expiry / periodic review due).
KYB: `DRAFT → SUBMITTED → REGISTRY_VERIFIED → PARTIES_PENDING (directors/UBOs KYC) → PENDING_REVIEW → APPROVED | REJECTED | INFO_REQUESTED`.

## 7. Recipient
`DRAFT → PENDING_VERIFICATION (name enquiry) → VERIFIED | UNVERIFIED | NAME_MISMATCH → (PENDING_APPROVAL biz) → ACTIVE`; `ACTIVE → BLOCKED` (sanctions) ; `→ DELETED` (soft).

## 8. Document
`UPLOADED → SCANNING → (INFECTED → REJECTED) | PENDING_REVIEW → APPROVED | REJECTED | EXPIRED`; new version supersedes old (`SUPERSEDED`).

## 9. Compliance case
`OPEN → IN_REVIEW → (INFO_REQUESTED) → ESCALATED_TO_MLRO → DECIDED(CLEARED|REJECTED|EXIT|SAR_FILED) → CLOSED`. SAR sub-state: `DRAFT → FILED → CONSENT_PENDING → CONSENT_GRANTED | CONSENT_REFUSED`.

## 10. Tenant
`DRAFT → ONBOARDING (KYB, contract, branding) → PENDING_APPROVAL (checklist complete) → LIVE ↔ SUSPENDED → OFFBOARDING → CLOSED`. Guards: BR-TN-02 for `PENDING_APPROVAL → LIVE` (maker-checker).

## 11. Invoice (tenant billing)
`DRAFT → ISSUED → PARTIALLY_PAID → PAID` | `OVERDUE` | `VOID` (checker) ; credit notes reference invoices.

## 12. Wallet transaction
Top-up: `PENDING → COMPLETED | FAILED`; Withdrawal: `REQUESTED → (COOLING_OFF) → SUBMITTED → COMPLETED | FAILED → REVERSED`; Convert: atomic (`COMPLETED`).

## 13. Complaint / ticket
Ticket: `NEW → OPEN → PENDING_CUSTOMER → ESCALATED (tenant→client→OnPoint) → RESOLVED → CLOSED`.
Complaint: `RECEIVED → ACKNOWLEDGED → INVESTIGATING → HOLDING_RESPONSE_SENT → FINAL_RESPONSE_SENT → CLOSED` (+ FOS referral flag).

## 14. Pricing change request (maker-checker)
`PROPOSED → APPROVED (scheduled) → ACTIVE → SUPERSEDED` | `REJECTED` | `WITHDRAWN`.

## 15. Ledger adjustment / settlement run
`PROPOSED → APPROVED → POSTED` | `REJECTED`.
