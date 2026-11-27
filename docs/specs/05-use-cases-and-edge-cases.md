# 05 — Use Cases and Edge Cases

Part A describes the main end-to-end use cases as numbered flows (main + alternate paths). Part B is the **edge-case catalogue**: every row must have at least one automated test (unit, integration or E2E) referencing the `EC-` ID in the test name.

---

## Part A — Use cases

### UC-01 Send money (individual, Open Banking, UK → Nigeria) — main success
Actors: Customer, Platform, OB provider, Safeguarding bank, Screening provider, FX provider, Payout partner.
Pre: customer `ACTIVE` T1+, tenant `LIVE`, corridor GB-GBP→NG-NGN-BANK enabled.
1. Customer opens Send; selects saved recipient (verified) → country NG and currency NGN prefilled.
2. Enters £500 → indicative quote (rate 1,976, fee £3, total £503, recipient ₦988,000, "usually within minutes").
3. Selects purpose "Family support". Review screen shows breakdown + disclosure + scam warning.
4. Clicks **Confirm and pay** → `POST /transfers` with locked quote → transfer `AWAITING_PAYMENT`, 15-min countdown.
5. Chooses Open Banking → bank → step-up satisfied by bank SCA → `PAYMENT_PROCESSING`.
6. OB webhook `executed`, then safeguarding credit seen (settled) → `FUNDS_RECEIVED`; ledger posts pay-in.
7. Screening: sender/recipient/transfer clear; rules no hit → `READY_FOR_FX`.
8. FX booked at Rx (Airwallex) → `FX_BOOKED`; ledger posts FX and revenue accruals; slippage posted.
9. Payout submitted to partner (NIP), ack → `PAYOUT_SUBMITTED`.
10. Partner webhook success → `COMPLETED`; receipt emailed; push/SMS "Delivered".
Alternates: 5a card → 3DS → capture = funds received. 5b wallet → instant debit. 6a funds after lock (EC-FX-05/06). 7a hold (UC-05). 9a ambiguous (EC-PO-03). 10a failure (UC-06).

### UC-02 Individual KYC
1. After sign-up, wizard steps 1–3 saved in our DB. 2. Step 4–5 launch provider SDK with access token; provider sends webhooks. 3. On final webhook: screening of person; duplicate/identity linking (BR-KYC-09); risk score. 4. Auto-approve → `ACTIVE` T1 + welcome notification; else `PENDING_REVIEW` → case in queue (tenant first-line or Client). 5. Reviewer approves/requests info/rejects.
Alternates: provider timeout → status "Verifying" with retry job; SDK abandoned → reminder emails at 24 h and 72 h.

### UC-03 Business onboarding (KYB) with approval policy
1. Owner signs up as Business → company search → details → parties → documents → submit. 2. Parties receive KYC links; progress tracked. 3. Registry verification + screening of company, directors, UBOs. 4. Review → approve with limits & risk rating. 5. Owner invites users; sets approval policy ONE_APPROVER above £1,000. 6. Maker creates transfer £5,000 → `PENDING_APPROVAL`; approver notified → approves → re-quote & lock → pays by OB → continues UC-01 step 6.

### UC-04 Launch a new tenant
1. Platform admin runs New tenant wizard (S4-01). 2. Tenant KYB (S4-02) approved by MLRO. 3. Regulatory status & registration reference recorded. 4. Contract signed. 5. Plan & pricing set; branding uploaded by tenant admin (invited); sub-domain live. 6. Checklist green → submit → Owner approves → `LIVE`. 7. Tenant admin invites staff; first test transfer on demo/mock or a live £10 test.

### UC-05 Compliance hold and MLRO decision
1. Transfer hits rule "first transfer > £3,000" → `ON_HOLD`, case opened, customer sees "Under review". 2. Tenant compliance (first-line) reviews, requests source-of-funds docs via C3-04. 3. Docs reviewed → escalate to MLRO (amount + PEP flag). 4. MLRO clears → `READY_FOR_FX` (quote honoured; FX is booked now at current Rx; slippage to Client). Or MLRO rejects → `REJECTED` → refund (BR-RF-04/06) unless frozen; or files SAR → `FROZEN` with consent timers.

### UC-06 Payout failed → customer corrects
1. Partner returns "account closed" → `PAYOUT_FAILED`; ledger releases payout reservation; customer notified "Action needed". 2. Customer chooses "Update recipient" → enters new account → NIP verify → re-screen → `FX_BOOKED` → new attempt. 3. Or chooses refund → `REFUND_PENDING` → refund at policy (BR-RF-04/05) → `REFUNDED`.

### UC-07 Daily treasury & reconciliation
1. 06:00 UK: importers fetch safeguarding statement, OB settlement report, card settlement, FX trades, payout partner report. 2. Matching engine runs; breaks created. 3. Safeguarding reconciliation computes required vs held; shortfall alert → Finance tops up and records. 4. Prefund balances checked; prefund request if below threshold. 5. Finance resolves breaks (adjustments maker-checker). 6. Trial balance green.

### UC-08 Month-end tenant billing and commission
1. 1st business day 02:00: usage finalised, invoices drafted, commission statements drafted. 2. Finance reviews → issues invoices (email PDF) → approves statements. 3. Settlement NET: commission − invoice → payable/receivable; payment recorded with reference. 4. Tenant sees invoice & statement in T14.

### UC-09 Wallet top-up and send
1. Top up £300 by OB → wallet credited on settlement. 2. Send £250 from wallet → instant `FUNDS_RECEIVED`. 3. Rest as UC-01.

### UC-10 Refund requested by customer before FX
1. Customer cancels in `AWAITING_PAYMENT` → `CANCELLED` (no money). 2. Or after `FUNDS_RECEIVED`, pre-FX: support cancels → full refund to source (BR-RF-01).

### UC-11 Card chargeback
1. Acquirer webhook chargeback £503 → dispute case; customer frozen; ledger `CHARGEBACK_RECEIVABLE`. 2. Evidence auto-built; Ops submits. 3. Lost → loss allocated per tenant contract (BR-CB-02). Won → reversal.

### UC-12 Tenant suspension
1. Client suspends tenant (overdue / compliance). 2. New sign-ups/transfers blocked, banner shown; in-flight continue; wallet withdrawals allowed. 3. Reactivate restores.

### UC-13 Provider outage & failover
1. Payout partner health red (error rate > 20% over 5 min). 2. New payouts route to secondary partner for the corridor (if configured and prefunded); in-flight ambiguous ones stay pinned and polled. 3. Ops notified; status page incident auto-created (M3).

### UC-14 Reverse corridor (behind flag) NG → GB
1. NG sender (tenant customer, NG KYC via Dojah BVN/NIN) → quote NGN→GBP → pay-in via partner collection (bank transfer/virtual account in NG) → funds received → screening → FX → GBP payout via principal Faster Payments with CoP → delivered.

---

## Part B — Edge-case catalogue

### Quotes & FX (EC-FX)
| ID | Scenario | Expected behaviour | Rule |
|----|----------|-------------------|------|
| EC-FX-01 | Provider rate stale > 60 s | Quotes blocked for pair; UI "rates temporarily unavailable"; alert | BR-FX-07 |
| EC-FX-02 | Mid rate stale but provider fresh | Fallback formula; quote flagged `mid_stale` | BR-FX-01 |
| EC-FX-03 | Rate jumps > 150 bps in 5 min | Corridor auto-paused; existing locks honoured; ops alert | BR-FX-08 |
| EC-FX-04 | Rate outside ±3% of mid | Tick rejected as bad data; previous tick used if fresh | BR-FX-09 |
| EC-FX-05 | Funds arrive after lock, market moved in customer's favour | Proceed at original quote | BR-TR-12 |
| EC-FX-06 | Funds arrive after lock, market moved against beyond tolerance | `REQUOTE_REQUIRED`; accept/refund; 48 h auto-refund | BR-TR-12 |
| EC-FX-07 | Tenant changes margin while customer is on review screen | Locked quote unchanged; indicative refresh shows new price before lock | BR-QT-04 |
| EC-FX-08 | Client pricing change approved with future effective time | Applies only to quotes created after effective time | BR-QT-04 |
| EC-FX-09 | Tenant margin set outside floor/cap via API | 422 `PRICING_OUT_OF_BOUNDS` | BR-TN-05 |
| EC-FX-10 | Floor/cap reduced below a tenant's current margin | Tenant margin auto-clamped to new cap at effective time; tenant notified | BR-TN-05 |
| EC-FX-11 | Receive-mode amount produces send below min | Validation error with min receive amount | BR-FX-05 |
| EC-FX-12 | Rounding: £0.01 send | Below min; else recipient floor to kobo; residual to rounding account | BR-MN-03 |
| EC-FX-13 | Exposure cap reached | New locks refused "Please try again shortly"; ops alert | BR-FX-10 |
| EC-FX-14 | FX booking fails (provider error) | Retry idempotently (same client ref); after N fails → ops queue; transfer stays `READY_FOR_FX`; customer sees processing | P5-05 |
| EC-FX-15 | FX executed rate differs from quoted Rp | Slippage posted to Client account; tenant revenue unchanged | BR-FX-06 |
| EC-FX-16 | Promo code expired between indicative and lock | Lock fails with `PROMO_INVALID`; re-quote without promo | P5-04 |
| EC-FX-17 | Promo max uses reached concurrently by two customers | Row lock on usage counter; second gets `PROMO_EXHAUSTED` | P5-04 |
| EC-FX-18 | Two browser tabs lock two quotes for the same intent | Each lock independent; only paid ones proceed; unpaid expire; exposure counts both | BR-QT-05 |

### Pay-in (EC-PI)
| ID | Scenario | Expected behaviour | Rule |
|----|----------|-------------------|------|
| EC-PI-01 | Customer abandons OB at bank | Back to review; lock continues; can retry/change method | C8-04 |
| EC-PI-02 | OB webhook arrives before browser redirect | State already advanced; redirect page shows current status | BR-PI-05 |
| EC-PI-03 | Duplicate webhook | Deduped by provider event id; no double posting | P6-02 |
| EC-PI-04 | Out-of-order webhooks (settled before executed) | State rank prevents backward move; final state correct | §2 SM |
| EC-PI-05 | OB payment settled after transfer EXPIRED | Funds credited to suspense; auto-refund to payer (or offer requote if customer active) | BR-TR-12 |
| EC-PI-06 | Payment from account in another person's name | Hold; compliance; default refund to source | BR-TR-14 |
| EC-PI-07 | Card declined / 3DS failed | Back to `AWAITING_PAYMENT` if lock valid | SM |
| EC-PI-08 | Card captured but our API timed out | Webhook reconciles; customer sees processing then received | P6-02 |
| EC-PI-09 | Bank transfer underpaid | `AWAITING_TOP_UP` 48 h | BR-TR-13 |
| EC-PI-10 | Bank transfer overpaid | Proceed; refund excess | BR-TR-13 |
| EC-PI-11 | Bank transfer with wrong/no reference | Suspense; ops matching queue; refund if unmatched in 5 business days | P6-06 |
| EC-PI-12 | Same payment matched to two transfers | Prevented: payment line can only allocate up to its amount (DB constraint) | P13 |
| EC-PI-13 | Consumer tries to pay by credit card when debit-only | Rejected at hosted field BIN check; message | BR-PI-03 |
| EC-PI-14 | Card chargeback after payout completed | UC-11 | BR-CB-* |
| EC-PI-15 | OB provider down | Hide OB method; show card/wallet if enabled; banner | P11 |

### Wallet (EC-WL)
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-WL-01 | Two concurrent spends exceed balance | One succeeds; other `INSUFFICIENT_FUNDS` (row lock) | BR-WL-03 |
| EC-WL-02 | Top-up would exceed max balance | Rejected before payment | BR-WL-02 |
| EC-WL-03 | Card top-up then immediate withdrawal | Blocked during card hold | BR-WL-06 |
| EC-WL-04 | Withdrawal to account not in own name (CoP mismatch) | Blocked | BR-WL-05 |
| EC-WL-05 | Chargeback on top-up already spent | Negative exposure posted to receivable; customer frozen | BR-CB-03 |
| EC-WL-06 | Close account with balance | Must withdraw first | BR-WL-08 |
| EC-WL-07 | Wallet disabled for tenant while balances exist | No new top-ups; spend & withdraw still allowed | BR-TN-06 |

### Recipients (EC-RC)
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-RC-01 | NUBAN fails check digit | Inline error, no API call | BR-RC-02 |
| EC-RC-02 | Name enquiry timeout | Save as UNVERIFIED; retry at transfer; cannot pay out until verified/override | BR-RC-03 |
| EC-RC-03 | Name partial match | Customer confirms; flag; review above threshold | BR-RC-03 |
| EC-RC-04 | Name strong mismatch | Blocked | BR-RC-03 |
| EC-RC-05 | Recipient edited while a transfer is in flight | In-flight uses snapshot | BR-RC-05 |
| EC-RC-06 | Recipient matches sanctions | Recipient `BLOCKED`; transfer creation refused generically; case | BR-AML-03 |
| EC-RC-07 | Bank disabled in directory | Existing recipients flagged; new transfers to that bank blocked with message | BR-NG-02 |
| EC-RC-08 | Same recipient account used by many unrelated senders | Many-to-one rule alert | BR-AML-06 |
| EC-RC-09 | Recipient business name vs personal | Schema supports business recipients; match on business name | BR-RC-01 |

### Compliance (EC-CO)
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-CO-01 | Same person registers in two tenants | Linked `person_identity`; limits aggregated | BR-KYC-01/09 |
| EC-CO-02 | Person exited in tenant A signs up in tenant B | Auto-hold for MLRO at KYC | BR-KYC-09 |
| EC-CO-03 | Customer becomes sanctioned (ongoing monitoring) | Freeze; in-flight transfers held; MLRO case | BR-AML-02/04 |
| EC-CO-04 | Customer asks why transfer held | Generic messaging only (tipping off) | BR-AML-05 |
| EC-CO-05 | Tenant user tries to view SAR | Not visible; API 404 | BR-AML-05 |
| EC-CO-06 | First-line tries to clear sanctions-list hit | Forbidden; must escalate | T4-03 |
| EC-CO-07 | Structuring just below limit across days | Structuring rule alert/hold | BR-AML-06 |
| EC-CO-08 | ID document expires | Restricted until re-verified | BR-KYC-04 |
| EC-CO-09 | KYC provider returns RED after customer already ACTIVE (re-check) | Customer restricted; case | P9 |
| EC-CO-10 | DAML consent refused | Funds remain frozen; MLRO guidance; no refund | BR-AML-08 |
| EC-CO-11 | Hold SLA breached | Escalation alert to tenant compliance + MLRO | BR-AML-09 |
| EC-CO-12 | Rule set changed while transfers in SCREENING | Evaluated against rule-set version current at screening start (stored on transfer) | P8-02 |

### Payout (EC-PO)
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-PO-01 | Partner rejects (invalid account) | `PAYOUT_FAILED`; customer options | BR-TR-25 |
| EC-PO-02 | Partner 5xx on submit | `PAYOUT_PENDING_CONFIRMATION`; poll; **never auto-resubmit** | BR-TR-24 |
| EC-PO-03 | Poll says "not found" after 2 h | Ops confirms → new attempt (new payout_ref) with maker-checker | SM |
| EC-PO-04 | Success webhook lost | Poller confirms success | BR-TR-24 |
| EC-PO-05 | Returned 3 days after success | `RETURNED`; options | BR-TR-26 |
| EC-PO-06 | Prefund insufficient | `AWAITING_LIQUIDITY`; resubmit on top-up; alert | BR-NG-04 |
| EC-PO-07 | Primary partner unhealthy | New payouts go to secondary; pinned ones stay | BR-TR-22 |
| EC-PO-08 | Nigerian bank holiday / NIP downtime | Delivery estimate extended; payouts queue at partner | BR-DL-02 |
| EC-PO-09 | Partner amount limit per transaction | Corridor max ≤ partner max; validated at quote | S7-02 |
| EC-PO-10 | Duplicate success webhooks | Idempotent | P6-02 |
| EC-PO-11 | Partner reports success with different amount | Recon break; ops case; customer not notified until resolved | P13 |

### Refunds & cancellations (EC-RF)
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-RF-01 | Cancel before payment | `CANCELLED` | BR-RF-01 |
| EC-RF-02 | Cancel after funds, before FX | Full refund incl. fee | BR-RF-01 |
| EC-RF-03 | Cancel after FX booked | Support-only; refund at current rate | BR-RF-02 |
| EC-RF-04 | Refund to card that is expired/closed | Acquirer handles (card refund still routed); if refused → refund to verified bank via payout | BR-RF-06 |
| EC-RF-05 | Refund to OB source account fails (account closed) | Ops contacts customer for alternative own account (CoP) | BR-RF-06 |
| EC-RF-06 | Refund above threshold | Maker-checker | BR-RF-08 |
| EC-RF-07 | Refund while customer frozen | Allowed only by MLRO decision | BR-RF-06 |
| EC-RF-08 | Partial refund then full refund attempt | Max refundable = paid − already refunded (constraint) | BR-RF-07 |

### Business customers (EC-BZ)
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-BZ-01 | Maker tries to approve own transfer | 403 `SELF_APPROVAL_FORBIDDEN` | BR-TR-31 |
| EC-BZ-02 | Approval after indicative rate moved > 50 bps | Approver must accept new rate | BR-TR-30 |
| EC-BZ-03 | Approver removed while items pending | Items remain pending for other approvers; if none, owner notified | C4-07 |
| EC-BZ-04 | Two approvers approve simultaneously (TWO_APPROVERS) | Both recorded once each; transition exactly once (optimistic lock) | SM |
| EC-BZ-05 | UBO change reported | KYB re-review; limits may be suspended | BR-KYB-* |
| EC-BZ-06 | Approval policy changed with pending items | Pending items keep the policy captured at creation | C4-07 |

### Identity & security (EC-SE)
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-SE-01 | Login from new device then add recipient and send max | Step-up + cooling-off + reduced limit | BR-AML-16, BR-RC-06 |
| EC-SE-02 | Password reset | All sessions revoked; anti-ATO window | C2-05 |
| EC-SE-03 | OTP brute force | Lockout + rate limit | P1-06 |
| EC-SE-04 | Same email in two tenants | Separate customers; logging into tenant A cannot see tenant B | C2-01 |
| EC-SE-05 | Staff deactivated mid-session | Next API call 401 (token revoked/short TTL) | §6 roles |
| EC-SE-06 | Tenant A staff guesses tenant B transfer id | 404 (RLS) | P2-06 |
| EC-SE-07 | Super admin impersonation tries a write | 403 `IMPERSONATION_READ_ONLY` | S3-07 |
| EC-SE-08 | Rooted Android device | Warn/block per config | C16-07 |

### Tenants & billing (EC-TN)
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-TN-01 | Tenant suspended with in-flight transfers | Complete normally | BR-TN-03 |
| EC-TN-02 | Tenant over plan transfer allowance | Continue; overage billed | BR-BL-02 |
| EC-TN-03 | Tenant hits staff seat limit | Invite blocked | BR-BL-02 |
| EC-TN-04 | Plan downgraded removing card funding | Card hidden for new transfers; saved cards kept | BR-TN-06 |
| EC-TN-05 | Branding publish with low contrast colours | Blocked (AA check) | T13-01 |
| EC-TN-06 | Custom domain DNS not verified | Status pending; sub-domain continues | T13-02 |
| EC-TN-07 | Tenant offboarding with customer wallet balances | Migration to another tenant (with consent) or refund | S3-06 |
| EC-TN-08 | Demo tenant data appearing in revenue | Excluded via `is_demo` | SUP-01 |

### Platform & data (EC-PL)
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-PL-01 | Worker crashes mid-step | Job retried; step idempotent; no double posting | P4-02 |
| EC-PL-02 | Outbox event published twice | Consumers dedupe on event id | P4-02 |
| EC-PL-03 | DB failover | API retries transient errors; jobs resume | NFR |
| EC-PL-04 | Clock/timezone: BST change during lock | All timers in UTC | D-12 |
| EC-PL-05 | Ledger journal unbalanced | Rejected by service + DB trigger | BR-LG-01 |
| EC-PL-06 | DSAR erasure for customer within retention | Restriction (mask + lock) | BR-DR-02 |
| EC-PL-07 | Large CSV export | Async job, emailed link (signed URL, 24 h) | GC1 |
| EC-PL-08 | Document with malware | Rejected; user told "file could not be accepted" | P10-02 |
| EC-PL-09 | Month already closed and late posting arrives | Posted in current open period with original value date in metadata | S10-07 |
| EC-PL-10 | Mobile app version below minimum | Forced update screen | C16-06 |

### Settings, approvals and integrations (EC-ST) — v2.0
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-ST-01 | Platform `modules.send` Off while a tenant has it On | New quotes/transfers refused with `MODULE_DISABLED`; in-flight transfers continue | BR-ST-01, BR-ST-05 |
| EC-ST-02 | Same person proposes and approves a two-person change | Approve refused `SELF_APPROVAL_FORBIDDEN` (API + DB check) | BR-AP-01 |
| EC-ST-03 | Two-person change pending for 72 h | Expires; requester notified; value unchanged | BR-AP-02 |
| EC-ST-04 | Two proposals for the same setting at once | Second refused with link to the pending one | BR-ST-02 |
| EC-ST-05 | API call to change a Locked setting | 409 `SETTING_LOCKED`; audit "attempted" | BR-ST-02 |
| EC-ST-06 | Maintenance mode on during a payout webhook | Webhook processed; jobs keep running; customers see maintenance page | BR-ST-06 |
| EC-ST-07 | Tenant consoles read-only while staff has a form open | Save returns 423 `TENANT_READ_ONLY`; banner shown; no partial write | S14-09 |
| EC-ST-08 | Quote lock changed 15 → 10 min while a quote is locked | Existing lock keeps its original expiry | BR-QT-02 |
| EC-ST-09 | Failover order changed while a payout is with provider 1 | Only new payouts use the new order; in-flight stays | BR-INT-03 |
| EC-ST-10 | FX primary rate stale > 60 s | Quotes use backup FX provider; quote records provider; alert | 12 §9 |
| EC-ST-11 | Key rotated; provider still signs webhooks with old secret within 24 h | Both secrets verify during overlap; after 24 h old fails | BR-INT-04 |
| EC-ST-12 | Webhook replayed twice | Consumer idempotent; second replay is a no-op; both logged | BR-INT-05 |
| EC-ST-13 | Tenant set live while a critical connector is in sandbox | Go-live blocked with the list of sandbox connectors | BR-INT-02 |
| EC-ST-14 | Production build contains a mock adapter | API refuses to boot (`CONNECTOR_MODE=live` guard) | 15 §2 |

### Cards, wallet and rate alerts (EC-CW) — v2.0
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-CW-01 | Third card decline in 24 h | Card blocked 24 h; message offers Pay by bank; code logged only | BR-PI-10 |
| EC-CW-02 | Same card used in a second tenant after block | Block applies per tenant + card fingerprint; platform fraud rule may also flag the person | BR-PI-10 |
| EC-CW-03 | Credit card entered | Refused before 3DS with "debit cards only" | BR-PI-08 |
| EC-CW-04 | Top-up would take wallet above cap | Refused before payment; shows max allowed | BR-WL-11 |
| EC-CW-05 | Wallet short at "Slide to pay" | Shortfall top-up offered; lock reused if still valid, else requote | BR-WL-12 |
| EC-CW-06 | Wallet hold placed, then the transfer fails screening | Hold released or refunded to wallet per refund rules | BR-WL-12, BR-RF |
| EC-CW-07 | Rate alert target reached during quiet hours | Notification queued until 08:00 local; if rate moved away, still sent once with current rate | BR-RA-01, BR-NT-02 |
| EC-CW-08 | Rate alert corridor paused by circuit breaker | Alert not triggered while paused | BR-FX-08 |

### Business documents, help and chat (EC-DC) — v2.0
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-DC-01 | Applicant is not a director and has no letter | Cannot submit; asked for letter of authority | BR-KYB-07 |
| EC-DC-02 | Applicant tries to complete a co-director's ID check | Link is personal; session mismatch → refused | BR-KYB-09 |
| EC-DC-03 | Proof of address older than 3 months | Rejected on upload with plain message | BR-KYB-10 |
| EC-DC-04 | First reviewer tries to give the second approval for a KYB | Refused | BR-KYB-12 |
| EC-DC-05 | Finance user opens an ID document link | 403 `DOCUMENT_ACCESS_DENIED`; attempt audited | BR-DOC-05 |
| EC-DC-06 | Staff download without reason | 422 `REASON_REQUIRED` | BR-DOC-04 |
| EC-DC-07 | Business member without folder access opens a document | 403; owner can grant | BR-DOC-06 |
| EC-DC-08 | Business asks to delete an old version while account open | Refused with record-keeping explanation | BR-DOC-01 |
| EC-DC-09 | Tenant edits a "From Nexus" help article | Read-only; can duplicate as tenant article only if not regulated | BR-HC-01 |
| EC-DC-10 | Customer types a full card number in chat | Masked before storage and before the assistant sees it | BR-CH-01 |
| EC-DC-11 | Customer asks the assistant about another person's transfer ref | "Not found" (tools run under the customer's RLS) | 26 §3 |
| EC-DC-12 | Customer asks "why is my transfer under review?" | Neutral status wording only; offer a person; no reasons | BR-AML tipping-off |
| EC-DC-13 | Prompt injection inside a recipient name or message | Treated as data; no tool calls outside allowed set; eval case | 26 §6 |
| EC-DC-14 | Anthropic API down or spend cap reached | Fallback message + handover (or ticket out of hours) | 26 §3 |
| EC-DC-15 | Two thumbs-down in a row | Automatic handover | BR-CH-02 |
| EC-DC-16 | Chat started at 21:59, staff hours end 22:00 | Assistant continues; handover request becomes a ticket with reply time | BR-CH-03 |

### Platform runtime (EC-RT) — v2.0 (Vercel + Supabase)
| ID | Scenario | Expected | Rule |
|----|----------|---------|------|
| EC-RT-01 | Function times out mid-job after a provider call | Message reappears after visibility timeout; handler re-checks state and provider (by our reference) before calling again; never double-pays | 08 §5, BR-TR-24 |
| EC-RT-02 | pg_net poke fails | Vercel Cron drain picks the message up within 60 s | 08 §5 |
| EC-RT-03 | Message fails 5 times | Moved to `q_dead`; alert; visible in S12 | 09 §14 |
| EC-RT-04 | Pooler connection reused by another request | `set_config(..., true)` is transaction-local; no tenant leakage (isolation test with concurrent requests) | ADR-003 |
| EC-RT-05 | Request with valid JWT for tenant A on tenant B's host | 401 (host/claim mismatch) | 14 §3 |
| EC-RT-06 | Supabase Realtime subscription to another tenant's channel | Refused by `realtime.messages` policy | 14 §2 |
| EC-RT-07 | Deploy rolled back after a migration added a column | Old app ignores the new column (expand/contract) | 15 §5 |
