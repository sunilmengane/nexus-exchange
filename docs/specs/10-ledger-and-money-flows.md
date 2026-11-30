# 10 — Ledger and Money Flows

The ledger is the **only** source of balances, revenue, statements and safeguarding figures. If the ledger and another table disagree, the ledger wins and the other table has a bug.

## 1. Principles
1. Double-entry; each **journal** has ≥ 2 entries; **sum(debits) = sum(credits) per currency** (multi-currency journals balance per currency using FX trading accounts).
2. Immutable: no UPDATE/DELETE on `journal`/`entry` (DB grants + trigger). Corrections = reversal journal (`reversal_of`) + new journal.
3. Every journal has an `idempotency_key` = `{event_type}:{reference_id}[:{attempt}]` → reprocessing an event never double-posts.
4. Every entry carries `tenant_id` dimension (null only for pure platform treasury movements) so Client revenue and costs can be reported per tenant.
5. Balances (`ledger.balance`) updated in the same transaction with row locks; `available = posted − held`. Liability/revenue accounts are credit-normal; assets/expenses debit-normal.
6. Amounts in minor units; FX allocations rounded per BR-MN-03 with residual → `PLATFORM_ROUNDING_{CCY}`.

## 2. Chart of accounts (templates; `{T}` = per tenant, `{C}` = per customer, `{CCY}` = currency)

| Code template | Type | Scope | Purpose |
|---------------|------|-------|---------|
| `SAFEGUARD_BANK_{CCY}` | Asset | Platform | Principal safeguarding account balance (mirror of bank) |
| `PAYIN_CLEARING_{PROVIDER}_{CCY}` | Asset | Platform | Funds collected by OB/card provider not yet in safeguarding |
| `CARD_ACQUIRER_RECEIVABLE_{CCY}` | Asset | Platform | Card settlements receivable |
| `FX_PROVIDER_{CCY}` | Asset/Liab | Platform | Balance with FX provider (receivable/payable) |
| `PAYOUT_PREFUND_{PARTNER}_{CCY}` | Asset | Platform | Prefunded balance at payout partner |
| `FX_TRADING_{CCY}` | Equity-like | Platform | Currency trading/position account (makes FX journals balance per currency) |
| `TRANSFER_PAYABLE_{T}_{CCY}` | Liability | Tenant | Customer funds received for transfers not yet converted |
| `PAYOUT_PAYABLE_{T}_{CCY}` | Liability | Tenant | Destination-currency amount owed to recipients |
| `REFUND_PAYABLE_{T}_{CCY}` | Liability | Tenant | Refunds owed to customers |
| `CUSTOMER_WALLET_{C}_{CCY}` | Liability | Customer | E-money balance |
| `SUSPENSE_UNMATCHED_{CCY}` | Liability | Platform | Received funds not matched to a customer/transfer |
| `DEFERRED_REVENUE_{T}_{CCY}` | Liability | Tenant | Revenue on transfers not yet completed |
| `REV_CLIENT_FX_{CCY}` | Revenue | Platform (tenant dim) | Client FX margin |
| `REV_CLIENT_FEE_{CCY}` | Revenue | Platform | Client fee share |
| `REV_COST_RECOVERY_{CCY}` | Revenue | Platform | Fee portion recovering provider costs |
| `REV_SUBSCRIPTION_{CCY}` / `REV_USAGE_{CCY}` / `REV_SETUP_{CCY}` | Revenue | Platform | Tenant billing |
| `TENANT_COMMISSION_PAYABLE_{T}_{CCY}` | Liability | Tenant | Tenant's earned FX margin + fee add-on |
| `TENANT_RECEIVABLE_{T}_{CCY}` | Asset | Tenant | Invoices and losses charged to tenant |
| `VAT_PAYABLE_{CCY}` | Liability | Platform | VAT on tenant invoices |
| `EXP_PAYIN_FEES_{CCY}` | Expense | Platform | OB/card provider fees |
| `EXP_PAYOUT_FEES_{CCY}` | Expense | Platform | Payout partner fees |
| `EXP_FX_SLIPPAGE_{CCY}` | Expense (can be credit) | Platform | Rp vs Rx differences, requote absorption |
| `EXP_CHARGEBACK_LOSS_{CCY}` / `EXP_OPERATIONAL_LOSS_{CCY}` | Expense | Platform | Losses borne by Client |
| `PROMO_EXPENSE_{T}_{CCY}` | Expense | Tenant | Promo cost funded by tenant (reduces commission) |
| `PLATFORM_ROUNDING_{CCY}` | Expense/Revenue | Platform | Rounding residuals |

Accounts are created lazily by `LedgerAccountResolver.get(template, {tenantId, customerId, ccy})`.

Decided in the P3-01 plan (30 Nov 2026, Sunil), as implemented in `packages/core/src/ledger/chart.ts`:
- **Normal sides of the mixed rows:** `FX_PROVIDER` is a debit-normal asset that may go negative (a payable); `FX_TRADING` is credit-normal equity; `EXP_FX_SLIPPAGE` and `PLATFORM_ROUNDING` are debit-normal expenses that may hold a credit (gain).
- **Account codes:** names like `CUSTOMER_WALLET_{C}_GBP` or `SAFEGUARD_BANK_*` in this spec are templates, not stored codes. The stored code is `TEMPLATE[:dimension]:CCY`, e.g. `SAFEGUARD_BANK:GBP`, `TRANSFER_PAYABLE:{tenantId}:GBP`, `CUSTOMER_WALLET:{tenantId}:{customerId}:GBP` (tenant included so ids cannot be claimed across tenants, ADR-022), `PAYIN_CLEARING:{PROVIDER}:GBP`. `WITHDRAWAL_PAYABLE_{T}_{CCY}` (P-11, §7) is a tenant liability like `REFUND_PAYABLE`.
- **Account status:** `ACTIVE | FROZEN | CLOSED`; only `ACTIVE` accounts take postings.

## 3. Posting templates (worked example: £500 send, fee £3, Rc 1,976, Rp 1,994, Rx 1,995, ₦988,000)

Quote snapshot: tenant FX revenue **£2.01**, client FX revenue **£2.51**, client fee **£3.00** (cost recovery £2.00 + fee share £1.00). Expected GBP cost at Rp = 988,000/1,994 ≈ **£495.48** (= £503.00 − £7.52 revenue). Actual at Rx 1,995 = **£495.24** → slippage gain **£0.24**.

### P-01 Pay-in settled (Open Banking/card), transfer funded
| Dr/Cr | Account | Amount |
|-------|---------|--------|
| Dr | `SAFEGUARD_BANK_GBP` (or `PAYIN_CLEARING_*` until swept) | 503.00 |
| Cr | `TRANSFER_PAYABLE_{T}_GBP` | 503.00 |
Provider fee (when known from settlement report): Dr `EXP_PAYIN_FEES_GBP` / Cr `PAYIN_CLEARING_*` (or safeguarding) — tenant dimension set.

### P-02 Wallet funds a transfer
Hold on `CUSTOMER_WALLET_{C}_GBP` 503.00 at create; on `FUNDS_RECEIVED` capture: Dr `CUSTOMER_WALLET_{C}_GBP` 503.00 / Cr `TRANSFER_PAYABLE_{T}_GBP` 503.00.

### P-03 FX booked (per transfer allocation)
| Ccy | Dr/Cr | Account | Amount |
|-----|-------|---------|--------|
| GBP | Dr | `TRANSFER_PAYABLE_{T}_GBP` | 503.00 |
| GBP | Cr | `DEFERRED_REVENUE_{T}_GBP` | 7.52 (2.01 + 2.51 + 3.00) |
| GBP | Cr | `FX_TRADING_GBP` | 495.24 |
| GBP | Cr | `EXP_FX_SLIPPAGE_GBP` | 0.24 (gain; Dr if loss) |
| NGN | Dr | `FX_TRADING_NGN` | 988,000.00 |
| NGN | Cr | `PAYOUT_PAYABLE_{T}_NGN` | 988,000.00 |
Plus the trade itself (per trade, possibly batched): GBP: Dr `FX_TRADING_GBP` 495.24 / Cr `FX_PROVIDER_GBP` 495.24 ; NGN: Dr `FX_PROVIDER_NGN` 988,000 / Cr `FX_TRADING_NGN` 988,000. After both, `FX_TRADING_*` nets to zero for the trade.
*(Slippage line rounding residual goes to `PLATFORM_ROUNDING_GBP`.)*

### P-04 Treasury movements (not per transfer)
- Fund FX provider: Dr `FX_PROVIDER_GBP` / Cr `SAFEGUARD_BANK_GBP`.
- NGN delivered to payout partner prefund: Dr `PAYOUT_PREFUND_{P}_NGN` / Cr `FX_PROVIDER_NGN`.

### P-05 Payout submitted
Hold on `PAYOUT_PREFUND_{P}_NGN` 988,000 (reservation; prevents over-commit of prefund).

### P-06 Payout completed (+ revenue recognition)
| Ccy | Dr/Cr | Account | Amount |
|-----|-------|---------|--------|
| NGN | Dr | `PAYOUT_PAYABLE_{T}_NGN` | 988,000.00 |
| NGN | Cr | `PAYOUT_PREFUND_{P}_NGN` | 988,000.00 (hold captured) |
| NGN | Dr | `EXP_PAYOUT_FEES_NGN` | 50.00 |
| NGN | Cr | `PAYOUT_PREFUND_{P}_NGN` | 50.00 |
| GBP | Dr | `DEFERRED_REVENUE_{T}_GBP` | 7.52 |
| GBP | Cr | `REV_COST_RECOVERY_GBP` | 2.00 |
| GBP | Cr | `REV_CLIENT_FEE_GBP` | 1.00 |
| GBP | Cr | `REV_CLIENT_FX_GBP` | 2.51 |
| GBP | Cr | `TENANT_COMMISSION_PAYABLE_{T}_GBP` | 2.01 |

### P-07 Payout failed (definitive) — release
Release hold on prefund. No other posting; `PAYOUT_PAYABLE` remains until resend or refund.

### P-08 Refund before FX (cancel/compliance reject/underpaid timeout)
Dr `TRANSFER_PAYABLE_{T}_GBP` 503.00 / Cr `REFUND_PAYABLE_{T}_GBP` 503.00 ; on refund settled: Dr `REFUND_PAYABLE` / Cr `SAFEGUARD_BANK_GBP` (or `CUSTOMER_WALLET` if refund to wallet).

### P-09 Refund after FX (payout failed, not customer's fault — BR-RF-04)
NGN stays with the Client as treasury position:
| Ccy | Dr/Cr | Account | Amount |
|-----|-------|---------|--------|
| NGN | Dr | `PAYOUT_PAYABLE_{T}_NGN` | 988,000 |
| NGN | Cr | `FX_TRADING_NGN` | 988,000 |
| GBP | Dr | `DEFERRED_REVENUE_{T}_GBP` | 7.52 |
| GBP | Dr | `FX_TRADING_GBP` | 495.48 (value of NGN position at refund-time rate; difference to 495.24 → slippage) |
| GBP | Cr | `REFUND_PAYABLE_{T}_GBP` | 503.00 |
| GBP | ± | `EXP_FX_SLIPPAGE_GBP` / `EXP_OPERATIONAL_LOSS_GBP` | balancing |
Treasury later re-uses or sells the NGN position (`FX_TRADING` revaluation job daily, M3).
Customer-fault refund (BR-RF-05): refund amount = NGN ÷ current customer sell rate; fee per config; difference to `EXP_FX_SLIPPAGE` (gain/loss to Client).

### P-10 Chargeback
Notice: Dr `EXP_CHARGEBACK_LOSS_GBP` (provisional) or `TENANT_RECEIVABLE_{T}` per allocation / Cr `CARD_ACQUIRER_RECEIVABLE_GBP` (funds debited by acquirer). Won: reverse. Lost: keep; if recovered from wallet: Dr `CUSTOMER_WALLET` / Cr receivable.

### P-11 Wallet top-up / withdraw / convert
- Top-up settled: Dr `SAFEGUARD_BANK_GBP` / Cr `CUSTOMER_WALLET_{C}_GBP`.
- Withdraw: hold → on submit Dr `CUSTOMER_WALLET` / Cr `REFUND_PAYABLE`-like `WITHDRAWAL_PAYABLE_{T}` → settled Dr payable / Cr `SAFEGUARD_BANK`.
- Convert GBP→EUR: Dr `CUSTOMER_WALLET_GBP` / Cr `FX_TRADING_GBP` + revenue lines ; Dr `FX_TRADING_EUR` / Cr `CUSTOMER_WALLET_EUR`.

### P-12 Unmatched incoming funds
Dr `SAFEGUARD_BANK_*` / Cr `SUSPENSE_UNMATCHED_*`; matched later → Dr suspense / Cr `TRANSFER_PAYABLE` or wallet; unmatched > 5 business days → refund to payer.

### P-13 Tenant billing and commission
- Invoice issued: Dr `TENANT_RECEIVABLE_{T}` (total) / Cr `REV_SUBSCRIPTION|USAGE|SETUP` (net) + Cr `VAT_PAYABLE` (VAT).
- Promo funded by tenant: Dr `PROMO_EXPENSE_{T}` → reduces commission statement (P-06 tenant line is reduced at quote time; promo cost line posted at completion).
- Statement settlement NET: Dr `TENANT_COMMISSION_PAYABLE_{T}` / Cr `TENANT_RECEIVABLE_{T}` (offset) ; remainder paid: Dr payable / Cr bank (operational account — **not** safeguarding).

### P-14 Manual adjustment
Any template allowed only through maker-checker with reason; flagged `event_type = MANUAL_ADJUSTMENT`.

## 4. Concurrency
- Wallet spends and prefund reservations lock the `ledger.balance` row (`SELECT … FOR UPDATE`) and check `available ≥ amount` inside the transaction.
- Lock ordering by account id to avoid deadlocks when a journal touches several balances.

## 5. Statements and reports from the ledger
- Customer wallet statement = entries on `CUSTOMER_WALLET_{C}_*`.
- Tenant commission statement = entries on `TENANT_COMMISSION_PAYABLE_{T}` and `PROMO_EXPENSE_{T}` + tenant-dimension losses.
- Client revenue dashboard = `REV_*` entries grouped by tenant dimension, corridor (from journal reference), period; net = revenue − `EXP_*` with same dimensions.

## 6. Treasury model (OQ-12)
Default: **Client funds all payouts** from its NGN prefunds; tenants never prefund. If tenant prefunding is chosen later, add `TENANT_FLOAT_{T}` liability and a pre-check before FX booking.

## 7. Reconciliation (P13)
| Source | Frequency | Matched against | Key |
|--------|-----------|----------------|-----|
| Safeguarding bank statement (Modulr API / CAMT.053) | Intraday + daily | `SAFEGUARD_BANK_*` entries | end-to-end reference / payment id |
| OB provider settlement report | Daily | `PAYIN_CLEARING_*`, payment intents | provider payment id |
| Card acquirer settlement | Daily | `CARD_ACQUIRER_RECEIVABLE_*`, fees | acquirer reference |
| FX provider trades/balances | Daily | `fx_trade`, `FX_PROVIDER_*` | client_ref |
| Payout partner report & balance | Daily | `payout_attempt`, `PAYOUT_PREFUND_*` | payout_ref |
Matching: exact reference → amount+date±1 business day+counterparty → manual. Tolerance 0 for amounts (fees as separate lines). Breaks age-tracked; > 2 business days escalate.

**Safeguarding reconciliation (daily, G-06):** required = Σ customer-fund liabilities (`TRANSFER_PAYABLE`, `REFUND_PAYABLE`, `CUSTOMER_WALLET`, `SUSPENSE_UNMATCHED`, withdrawal payables) per currency vs `SAFEGUARD_BANK_*` statement balance. Shortfall → same-day alert and resolution record. Exact scope of "relevant funds" once sent to FX provider / payout partner must be confirmed by the compliance adviser (OQ-19).

## 8. Invariants (checked hourly by job; any failure pages on-call)
1. Every journal balanced per currency.
2. `ledger.balance.posted_minor` = Σ entries for the account.
3. No `CUSTOMER_WALLET` available < 0; no prefund available < 0.
4. `TRANSFER_PAYABLE_{T}` = Σ send totals of transfers in funded-but-not-FX states.
5. `PAYOUT_PAYABLE_{T}` = Σ receive amounts of transfers FX_BOOKED..PAYOUT states + failed awaiting decision.
6. `DEFERRED_REVENUE_{T}` = Σ revenue of transfers FX_BOOKED but not COMPLETED/REFUNDED.
