-- P13-01, P13-02 · 10 §7 · rule 13 · OQ-63
-- Read-only doors for reconciliation (a platform module): what moved on one PLATFORM account
-- (e.g. SAFEGUARD_BANK:GBP) per journal over a value-date range, the account's position at the
-- end of a day, and the provider codes of a keyed template's accounts. Platform workers (app_platform) have no direct read on the ledger tables, so these
-- functions are their only way in, and they answer only for platform-scope accounts (never a
-- tenant's or customer's). No table or policy changes.

-- One row per journal that touched the account in [p_from, p_to]: net = debits less credits on the
-- account; parties = the PROVIDER / PARTNER codes of the journal's other accounts (the counterparty
-- the statement names, 10 §7).
create or replace function ledger.platform_account_movements(
  p_account_code text, p_from date, p_to date
) returns table (
  journal_id uuid, idempotency_key text, event_type text, reference_type text, reference_id text,
  value_date date, net_minor bigint, tenant_id uuid, parties text[]
)
  language sql stable security definer set search_path = ''
  as $$
  with acct as (
    select id from ledger.account where code = p_account_code and scope = 'PLATFORM'
  ), moved as (
    select j.id, j.idempotency_key, j.event_type, j.reference_type, j.reference_id, j.value_date,
           j.tenant_id,
           sum(case when e.side = 'DEBIT' then e.amount_minor else -e.amount_minor end)::bigint as net
    from ledger.journal j
    join ledger.entry e on e.journal_id = j.id
    where e.account_id = (select id from acct)
      and j.value_date between p_from and p_to
    group by j.id
  )
  select m.id, m.idempotency_key, m.event_type, m.reference_type, m.reference_id, m.value_date,
         m.net, m.tenant_id,
         coalesce((select array_agg(distinct a.party order by a.party)
                   from ledger.entry o join ledger.account a on a.id = o.account_id
                   where o.journal_id = m.id and a.party is not null
                     and o.account_id <> (select id from acct)), '{}')
  from moved m
  where p_from is not null and p_to is not null and p_to >= p_from
    and p_to - p_from <= 119
  order by m.value_date, m.id
$$;
comment on function ledger.platform_account_movements(text, date, date) is
  'Per-journal net movement on one platform account over at most 120 days of value dates (P13-02). app_platform.';

-- Debits less credits on the account for every journal with a value date up to and including p_as_of.
create or replace function ledger.platform_account_position(p_account_code text, p_as_of date)
  returns bigint
  language sql stable security definer set search_path = ''
  as $$
  select coalesce(sum(case when e.side = 'DEBIT' then e.amount_minor else -e.amount_minor end), 0)::bigint
  from ledger.entry e
  join ledger.journal j on j.id = e.journal_id
  join ledger.account a on a.id = e.account_id
  where a.code = p_account_code and a.scope = 'PLATFORM' and j.value_date <= p_as_of
$$;
comment on function ledger.platform_account_position(text, date) is
  'Debits less credits on one platform account up to a value date (P13-02 statement balance check). app_platform.';

-- I-4: the provider codes of a keyed platform template's accounts (PAYIN_CLEARING:{PROVIDER}:CCY),
-- any currency. A statement line from one of them may be money the ledger already holds in
-- PAYIN_CLEARING (card pay-ins, T6 suspense), so reconciliation must not post it to suspense
-- without an override. Codes only, never balances.
create or replace function ledger.platform_account_parties(p_template text)
  returns setof text
  language sql stable security definer set search_path = ''
  as $$
  select distinct a.party from ledger.account a
  where a.purpose = p_template and a.scope = 'PLATFORM' and a.party is not null
  order by a.party
$$;
comment on function ledger.platform_account_parties(text) is
  'Provider / partner codes of one platform template''s accounts (P13-02 I-4). app_platform.';

revoke execute on function ledger.platform_account_movements(text, date, date),
  ledger.platform_account_position(text, date), ledger.platform_account_parties(text)
  from public, anon, authenticated;
grant execute on function ledger.platform_account_movements(text, date, date),
  ledger.platform_account_position(text, date), ledger.platform_account_parties(text)
  to app_platform;
