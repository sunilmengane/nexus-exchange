-- P22-05 · Ledger invariants after the demo journeys (rule 2, 10 §1). Read-only. Run on the LOCAL
-- database as its superuser, under the shared-database lock, e.g. after `pnpm test:e2e:journey`:
--   docker exec -i supabase_db_nexus-exchange psql -U postgres -d postgres -At < scripts/ledger-invariants.sql
-- Each check prints one line "name<TAB>count of violations"; every count must be 0. The last line
-- is "ALL OK" or "VIOLATIONS". Fake data only.
\pset tuples_only on
\pset format unaligned
\pset fieldsep '\t'

create temporary view invariant as
-- 1. Every journal balances in each currency: debits equal credits.
select 'journal_balances' as name, count(*) as violations from (
  select journal_id, currency
  from ledger.entry
  group by journal_id, currency
  having sum(case when side = 'DEBIT' then amount_minor else -amount_minor end) <> 0
) unbalanced
union all
-- 2. Every journal has at least two lines.
select 'journal_has_lines', count(*) from (
  select j.id from ledger.journal j left join ledger.entry e on e.journal_id = j.id
  group by j.id having count(e.id) < 2
) thin
union all
-- 3. The kept balances equal the sum of the posted lines (posted_minor in the normal side's sign).
select 'balance_matches_entries', count(*) from (
  select b.account_id
  from ledger.balance b
  left join ledger.entry e on e.account_id = b.account_id
  group by b.account_id, b.normal_side, b.posted_minor
  having b.posted_minor <> coalesce(sum(case when e.side = b.normal_side then e.amount_minor
                                             else -e.amount_minor end), 0)
) drift
union all
-- 4. No transfer is both refunded and paid out: a settled refund and a payout that was completed
--    and not returned (each PAYOUT_RETURNED reverses one PAYOUT_COMPLETED).
select 'refunded_and_paid_out', count(*) from (
  select reference_id
  from ledger.journal
  where reference_type = 'transfer'
  group by reference_id
  having count(*) filter (where event_type = 'REFUND_SETTLED') > 0
     and count(*) filter (where event_type = 'PAYOUT_COMPLETED')
       > count(*) filter (where event_type = 'PAYOUT_RETURNED')
) both_ways
union all
-- 5. The same from the transfer's own state: a REFUNDED transfer has no successful payout attempt.
select 'refunded_transfer_with_paid_attempt', count(*) from (
  select t.id from transfer.transfer t
  join payout.payout_attempt a on a.transfer_id = t.id
  where t.status = 'REFUNDED' and a.status = 'SUCCEEDED'
) paid
union all
-- 6. A COMPLETED transfer was paid out exactly once (net of returns).
select 'completed_paid_once', count(*) from (
  select t.id from transfer.transfer t
  left join ledger.journal j on j.reference_type = 'transfer' and j.reference_id = t.id::text
  where t.status = 'COMPLETED'
  group by t.id
  having count(*) filter (where j.event_type = 'PAYOUT_COMPLETED')
       - count(*) filter (where j.event_type = 'PAYOUT_RETURNED') <> 1
) not_once
union all
-- 7. Suspense for a stray card capture is empty once its refund has settled.
select 'settled_stray_capture_left_in_suspense', count(*) from (
  select j.reference_id
  from ledger.journal j
  join ledger.entry e on e.journal_id = j.id
  join ledger.account a on a.id = e.account_id and a.purpose = 'SUSPENSE_UNMATCHED'
  where j.reference_type = 'payment_intent'
    and exists (select from ledger.journal s where s.reference_type = 'payment_intent'
                and s.reference_id = j.reference_id and s.event_type = 'UNMATCHED_REFUND_SETTLED')
  group by j.reference_id
  having sum(case when e.side = 'CREDIT' then e.amount_minor else -e.amount_minor end) <> 0
) left_over;

select name, violations from invariant;
select (select count(*) from ledger.journal) as journals, (select count(*) from ledger.entry) as entries;
select case when (select sum(violations) from invariant) = 0 then 'ALL OK' else 'VIOLATIONS' end;
