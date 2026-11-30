# ADR-022 — Ledger writes go through owner-rights database functions

- Status: Accepted (30 Nov 2026), story P3-01 (decision 1 of the P3-01 plan)
- Decider: Sunil
- Affects: 09 §0.1, §0.3, §10 · 10 §1 · CLAUDE.md rules 2, 4 · OQ-63

## Context
Most tenant transfers post to both tenant accounts (`TRANSFER_PAYABLE_{T}`) and platform accounts that belong to no tenant (`SAFEGUARD_BANK`, `FX_TRADING`, `REV_*`). The API runs every request as `app_user` under tenant RLS (rule 4), so it can neither see nor write platform rows. Also, `app.enable_tenant_rls()` requires `tenant_id NOT NULL`, while `ledger.account`, `journal` and `entry` need a NULL tenant for platform rows (09 §10, 10 §1.4).

Options:
1. **Owner-rights (`SECURITY DEFINER`) functions** are the only write path. They re-check every posting rule in the database.
2. Let the ledger module use the `app_platform` pool, adding it to the OQ-63 list. This widens cross-tenant access to every module that posts, which is most money modules, and weakens isolation.
3. Represent the platform as a sentinel tenant. This hides the real meaning of NULL and makes cross-tenant reporting fragile.

## Decision
Option 1.
- `app_user` gets `SELECT` only on ledger tables. RLS hides platform rows, other tenants' rows and, for customer actors, other customers' rows.
- Writes go through `ledger.post_journal(jsonb)` and `ledger.ensure_account(...)` (granted to `app_user`). Both take the tenant from `app.tenant_id()`, never from the payload. The platform counterparts `ledger.post_platform_journal(jsonb)` and `ledger.ensure_platform_account(...)` are granted to `app_platform` only.
- The functions re-check:
  - the balance per currency;
  - that the entry currency equals the account currency;
  - that the account is `ACTIVE`;
  - that the account belongs to the journal's tenant, and to the customer for customer actors;
  - the idempotency key, including a request hash so a replay with different lines is refused.
- A deferred constraint trigger checks the balance again at commit. Triggers block UPDATE, DELETE and TRUNCATE of journals and entries even for the owner.
- Ledger tables write their RLS policies out explicitly, using the same `tenant_isolation` shape as the helper (enabled and forced). The pgTAP coverage test (00) still applies to them.
- Added after the review of #78:
  - The commit-time balance trigger is itself `SECURITY DEFINER`, so it sees every line whoever commits.
  - `app_user` finds platform accounts but never creates them. They are provisioned on the platform pool (`ensure_platform_account`), so a tenant request cannot add a provider or partner account to the Client's chart.
  - Customer account codes carry the tenant (`CUSTOMER_WALLET:{tenantId}:{customerId}:CCY`). A tenant can then neither take over nor probe another tenant's customer accounts by guessing a customer id. This works without the ledger reading `customer.*` (rule 13).
  - Accounts are read `FOR SHARE` while posting, so a freeze cannot commit between the status check and the posting.
  - Tenant requests post with today's value date (Europe/London). Only platform jobs set a value date, until period close (P3-05) guards closed periods.
  - A reversal must mirror the original's lines exactly (sides swapped), happens at most once, and is never itself reversed.
- Reads (decision 2): a tenant sees its own journals, its own accounts, and entries only on its own accounts. Client revenue lines with that tenant's dimension stay hidden.

## Consequences
- The posting rules exist twice: in `packages/core/src/ledger` for early, complete error lists, and in SQL as the final word. The chart of accounts is mirrored in `ledger.account_template`. An integration test in P3-01c compares the two copies.
- Callers pass their own transaction, so a posting commits or rolls back with the business change and its outbox event (rule 3).
- Platform jobs (trial balance, P3-04) read through their own definer functions, not through table grants to `app_platform`.

## Addendum: ledger hold status and rule 3 (P3-03, decision 2, approved by Sunil 30 Nov 2026)
Rule 3 asks every status change to go through a core state machine, write history and an outbox event, and use optimistic locking. Ledger holds (`ACTIVE → RELEASED | CAPTURED`) follow it partly, by approved exception:
- **State machine:** `packages/core/src/state-machines/ledger-hold.ts`. `ledger.guard_hold` refuses any other transition, and any change to the other columns, even for the owner.
- **History:** the hold row itself. Both end states are final, and `released_at` / `captured_at` + `captured_by_journal_id` record when and by what.
- **No outbox event of its own.** The business event belongs to the caller's transition, e.g. the transfer's `FUNDS_RECEIVED` or the payout's `PAYOUT_FAILED`, written in the same transaction as the hold change.
- **Locking:** pessimistic, not optimistic. Every status change takes `SELECT … FOR UPDATE` on the hold, and then on the balance row, in the order account → hold → balance.

Also from the review of #87: prefund (platform) holds are placed, captured and released on the platform pool only. Placing a hold returns its current status, so a replay of a released or captured hold never looks like a fresh reservation.
