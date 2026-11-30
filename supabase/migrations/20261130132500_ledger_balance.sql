-- P3-02 · 10 §1.5, §4, §8 · 09 §10 ledger.balance · ADR-022 · BR-WL-03 · CLAUDE.md rules 1, 2, 4, 15
-- Balance projection, updated in the same transaction as every posting. available = posted − held
-- (held arrives with holds, P3-03). Balances are kept on each account's NORMAL side (P3-02 plan,
-- decision 1): credit-normal accounts count credits − debits, debit-normal accounts debits − credits,
-- so wallets and prefunds read positive and one rule, available >= 0, protects both.
-- CUSTOMER_WALLET and PAYOUT_PREFUND may never go below zero (10 §8.3, decision 2): a check
-- constraint on the row enforces it, whatever writes it; postings get INSUFFICIENT_FUNDS.
-- Rows are locked FOR UPDATE in account-id order before they change (10 §4: no deadlocks).
-- Like the other ledger tables (ADR-022, 09 §0.3 exception), tenant_id is NULL for platform rows,
-- so the tenant_isolation policy is written out instead of calling app.enable_tenant_rls().
-- A breach raises SQLSTATE NXL03 'INSUFFICIENT_FUNDS': a normal business outcome (BR-WL-03; the API
-- answers 422 INSUFFICIENT_FUNDS), unlike NXL01 rejections, which are caller bugs.

-- 1. Which templates may never be negative (mirrored in packages/core ledger/chart.ts).
alter table ledger.account_template add column no_negative boolean not null default false;
update ledger.account_template set no_negative = true
  where template in ('CUSTOMER_WALLET', 'PAYOUT_PREFUND');

-- 2. One balance row per account.
create table ledger.balance (
  account_id uuid primary key references ledger.account (id),
  -- Copied from the account for RLS without a join (written only by the definer code below).
  tenant_id uuid,
  customer_id uuid,
  normal_side text not null check (normal_side in ('DEBIT', 'CREDIT')),
  no_negative boolean not null,
  posted_minor bigint not null default 0,
  held_minor bigint not null default 0 check (held_minor >= 0),
  available_minor bigint generated always as (posted_minor - held_minor) stored,
  version int not null default 0,
  updated_at timestamptz not null default now(),
  constraint balance_not_negative check (not no_negative or posted_minor - held_minor >= 0)
);
comment on table ledger.balance is
  'Balance per account on its normal side (09 §10, 10 §1.5). Written only by ledger posting functions.';
create index balance_tenant on ledger.balance (tenant_id) where tenant_id is not null;

-- Rows for accounts that exist already, from their committed entries (normal side). A wallet or
-- prefund already below zero (possible before this migration) stops it with a clear message.
do $$
begin
  if exists (
    select from ledger.account a join ledger.account_template t on t.template = a.purpose
    where t.no_negative
      and coalesce((select sum(case when e.side = a.normal_side then e.amount_minor else -e.amount_minor end)
                    from ledger.entry e where e.account_id = a.id), 0) < 0
  ) then
    raise exception 'ledger_balance migration: a CUSTOMER_WALLET or PAYOUT_PREFUND is already negative; resolve it (reversal or top-up) before adding the floor';
  end if;
end
$$;
insert into ledger.balance (account_id, tenant_id, customer_id, normal_side, no_negative, posted_minor)
select a.id, a.tenant_id, a.customer_id, a.normal_side, t.no_negative,
       coalesce((select sum(case when e.side = a.normal_side then e.amount_minor else -e.amount_minor end)
                 from ledger.entry e where e.account_id = a.id), 0)
from ledger.account a join ledger.account_template t on t.template = a.purpose;

-- New accounts get their row in the same statement that creates them.
create or replace function ledger.create_balance_row() returns trigger
  language plpgsql security definer set search_path = ''
  as $$
begin
  insert into ledger.balance (account_id, tenant_id, customer_id, normal_side, no_negative)
  select new.id, new.tenant_id, new.customer_id, new.normal_side, t.no_negative
  from ledger.account_template t where t.template = new.purpose;
  return null;
end
$$;
create trigger account_balance_row after insert on ledger.account
  for each row execute function ledger.create_balance_row();

-- The floor is copied onto each balance row (a check constraint cannot read another table); a
-- template change re-copies it, and fails if an existing balance would breach the new floor.
create or replace function ledger.sync_no_negative() returns trigger
  language plpgsql security definer set search_path = ''
  as $$
begin
  update ledger.balance b set no_negative = new.no_negative
  from ledger.account a where a.id = b.account_id and a.purpose = new.template;
  return null;
end
$$;
create trigger account_template_no_negative after update of no_negative on ledger.account_template
  for each row when (old.no_negative is distinct from new.no_negative)
  execute function ledger.sync_no_negative();

-- 3. RLS: like accounts. Tenants read their own balances; customers only their own accounts'.
alter table ledger.balance enable row level security;
alter table ledger.balance force row level security;
create policy tenant_isolation on ledger.balance for all to app_user
  using (tenant_id = (select app.tenant_id())) with check (tenant_id = (select app.tenant_id()));
create policy own_customer_only on ledger.balance as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
grant select on ledger.balance to app_user;

-- 4. Apply one journal's entries to its balances: lock every touched row in account-id order
--    first (10 §4), then add each account's net movement on its normal side.
create or replace function ledger._apply_balances(p_journal uuid) returns void
  language plpgsql set search_path = ''
  as $$
declare
  updated int;
begin
  perform 1 from ledger.balance b
  where b.account_id in (select e.account_id from ledger.entry e where e.journal_id = p_journal)
  order by b.account_id
  for update;

  begin
    update ledger.balance b
    set posted_minor = b.posted_minor + d.delta, version = b.version + 1, updated_at = now()
    from (
      select e.account_id,
             sum(case when e.side = b2.normal_side then e.amount_minor else -e.amount_minor end) as delta
      from ledger.entry e join ledger.balance b2 on b2.account_id = e.account_id
      where e.journal_id = p_journal
      group by e.account_id
    ) d
    where b.account_id = d.account_id;
    get diagnostics updated = row_count;
  exception when check_violation then
    -- No codes, amounts or balances in the message: it can reach logs (rule 11).
    raise exception 'INSUFFICIENT_FUNDS' using errcode = 'NXL03';
  end;
  -- Every touched account must have moved: a missing balance row would skip the floor silently.
  if updated <> (select count(distinct e.account_id) from ledger.entry e where e.journal_id = p_journal) then
    raise exception 'ledger: balance row missing for an account of journal %', p_journal
      using errcode = 'XX000';
  end if;
end
$$;

-- 5. Posting now applies balances (same body as P3-01b plus the call before the final return).
create or replace function ledger._post_journal(p_tenant uuid, p jsonb) returns uuid
  language plpgsql set search_path = ''
  as $$
declare
  v_key text := p ->> 'idempotencyKey';
  v_event text := p ->> 'eventType';
  v_ref_type text := p ->> 'referenceType';
  v_ref_id text := p ->> 'referenceId';
  v_value_date date;
  v_reversal uuid;
  v_hash text;
  v_id uuid;
  existing ledger.journal;
  line jsonb;
  a ledger.account;
  i int := 0;
  bad text;
begin
  if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p -> 'lines') is distinct from 'array' then
    raise exception 'LEDGER_REJECTED BAD_PAYLOAD' using errcode = 'NXL01';
  end if;
  if v_event is null or v_event !~ '^[A-Z][A-Z0-9_]{2,63}$' then
    raise exception 'LEDGER_REJECTED BAD_EVENT_TYPE' using errcode = 'NXL01';
  end if;
  if v_ref_type is null or v_ref_type !~ '^[a-z][a-z0-9_]{1,39}$'
     or v_ref_id is null or v_ref_id !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'LEDGER_REJECTED BAD_REFERENCE' using errcode = 'NXL01';
  end if;
  if v_key is null or not (v_key = v_event || ':' || v_ref_id
       or v_key ~ ('^' || v_event || ':' || v_ref_id || ':[1-9][0-9]{0,5}$')) then
    raise exception 'LEDGER_REJECTED BAD_IDEMPOTENCY_KEY' using errcode = 'NXL01';
  end if;
  begin
    v_value_date := coalesce((p ->> 'valueDate')::date, (now() at time zone 'Europe/London')::date);
    v_reversal := (p ->> 'reversalOf')::uuid;
  exception when others then
    raise exception 'LEDGER_REJECTED BAD_VALUE_DATE_OR_REVERSAL' using errcode = 'NXL01';
  end;
  if p ? 'valueDate' and (p ->> 'valueDate') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'LEDGER_REJECTED BAD_VALUE_DATE' using errcode = 'NXL01';
  end if;
  if jsonb_array_length(p -> 'lines') < 2 then
    raise exception 'LEDGER_REJECTED TOO_FEW_LINES' using errcode = 'NXL01';
  end if;

  -- What the caller asked for, canonical (jsonb orders keys). valueDate as sent, so a replay the
  -- next day without one still matches.
  v_hash := encode(extensions.digest(jsonb_build_object(
      'tenantId', p_tenant, 'eventType', v_event, 'referenceType', v_ref_type,
      'referenceId', v_ref_id, 'description', p -> 'description', 'valueDate', p -> 'valueDate',
      'reversalOf', p -> 'reversalOf', 'lines', p -> 'lines')::text, 'sha256'), 'hex');

  select * into existing from ledger.journal where idempotency_key = v_key;
  if found then
    if existing.tenant_id is distinct from p_tenant or existing.request_hash <> v_hash then
      raise exception 'IDEMPOTENCY_KEY_REUSED' using errcode = 'NXL02';
    end if;
    return existing.id;
  end if;

  -- A reversal (10 §1.2) undoes one journal of the same tenant, exactly once, and is not itself
  -- reversible (post a new journal instead). Its lines are checked to mirror the original below.
  if v_reversal is not null then
    if not exists (select from ledger.journal r where r.id = v_reversal
                   and r.tenant_id is not distinct from p_tenant and r.reversal_of is null) then
      raise exception 'LEDGER_REJECTED BAD_REVERSAL_OF' using errcode = 'NXL01';
    end if;
    if exists (select from ledger.journal r where r.reversal_of = v_reversal) then
      raise exception 'LEDGER_REJECTED ALREADY_REVERSED' using errcode = 'NXL01';
    end if;
  end if;

  -- Concurrent duplicates: the second waits on the unique key, then sees the first's journal. A
  -- concurrent second reversal of the same journal trips reversal_of's unique index instead.
  begin
    insert into ledger.journal (tenant_id, idempotency_key, request_hash, event_type, reference_type,
                                reference_id, description, value_date, period, reversal_of, created_by)
    values (p_tenant, v_key, v_hash, v_event, v_ref_type, v_ref_id, p ->> 'description', v_value_date,
            to_char(v_value_date, 'YYYY-MM'), v_reversal, app.actor_id())
    on conflict (idempotency_key) do nothing
    returning id into v_id;
  exception when unique_violation then
    select * into existing from ledger.journal where idempotency_key = v_key;
    if found and existing.tenant_id is not distinct from p_tenant and existing.request_hash = v_hash then
      return existing.id;
    end if;
    raise exception 'LEDGER_REJECTED ALREADY_REVERSED' using errcode = 'NXL01';
  end;
  if v_id is null then
    select * into existing from ledger.journal where idempotency_key = v_key;
    if existing.tenant_id is distinct from p_tenant or existing.request_hash <> v_hash then
      raise exception 'IDEMPOTENCY_KEY_REUSED' using errcode = 'NXL02';
    end if;
    return existing.id;
  end if;

  for line in select * from jsonb_array_elements(p -> 'lines') loop
    if jsonb_typeof(line) is distinct from 'object'
       or jsonb_typeof(line -> 'amountMinor') is distinct from 'string'
       or (line ->> 'amountMinor') !~ '^[1-9][0-9]{0,18}$'
       or (line ->> 'amountMinor')::numeric > 9223372036854775807 then
      raise exception 'LEDGER_REJECTED AMOUNT_NOT_POSITIVE_MINOR_UNITS line %', i using errcode = 'NXL01';
    end if;
    if (line ->> 'side') is null or (line ->> 'side') not in ('DEBIT', 'CREDIT') then
      raise exception 'LEDGER_REJECTED BAD_SIDE line %', i using errcode = 'NXL01';
    end if;
    begin
      -- FOR SHARE: a concurrent freeze (status update) waits for this posting to commit, and a
      -- freeze committed first is seen here, so money never moves on a just-frozen account.
      select * into a from ledger.account where id = (line ->> 'accountId')::uuid for share;
    exception when invalid_text_representation then
      a := null;
    end;
    if a.id is null then
      raise exception 'LEDGER_REJECTED UNKNOWN_ACCOUNT line %', i using errcode = 'NXL01';
    end if;
    if (line ->> 'currency') is distinct from a.currency::text then
      raise exception 'LEDGER_REJECTED CURRENCY_MISMATCH line %', i using errcode = 'NXL01';
    end if;
    if a.status <> 'ACTIVE' then
      raise exception 'LEDGER_REJECTED ACCOUNT_NOT_ACTIVE line %', i using errcode = 'NXL01';
    end if;
    if a.scope <> 'PLATFORM' and (p_tenant is null or a.tenant_id <> p_tenant) then
      raise exception 'LEDGER_REJECTED ACCOUNT_OTHER_TENANT line %', i using errcode = 'NXL01';
    end if;
    if a.scope = 'CUSTOMER' and app.actor_type() = 'CUSTOMER'
       and a.customer_id is distinct from app.customer_id() then
      raise exception 'LEDGER_REJECTED ACCOUNT_OTHER_CUSTOMER line %', i using errcode = 'NXL01';
    end if;
    insert into ledger.entry (journal_id, account_id, account_scope, side, amount_minor, currency, tenant_id)
    values (v_id, a.id, a.scope, line ->> 'side', (line ->> 'amountMinor')::bigint, a.currency, p_tenant);
    i := i + 1;
  end loop;

  -- Balanced per currency now, so the caller gets a clear error rather than one at commit.
  select string_agg(currency, ',' order by currency) into bad from (
    select e.currency from ledger.entry e where e.journal_id = v_id group by e.currency
    having sum(case e.side when 'DEBIT' then e.amount_minor::numeric else -e.amount_minor::numeric end) <> 0
  ) u;
  if bad is not null then
    raise exception 'LEDGER_REJECTED UNBALANCED %', bad using errcode = 'NXL01';
  end if;

  -- A reversal's lines are exactly the original's with sides swapped (as multisets).
  if v_reversal is not null and exists (
    (select o.account_id, case o.side when 'DEBIT' then 'CREDIT' else 'DEBIT' end, o.amount_minor
     from ledger.entry o where o.journal_id = v_reversal
     except all
     select r.account_id, r.side, r.amount_minor from ledger.entry r where r.journal_id = v_id)
    union all
    (select r.account_id, r.side, r.amount_minor from ledger.entry r where r.journal_id = v_id
     except all
     select o.account_id, case o.side when 'DEBIT' then 'CREDIT' else 'DEBIT' end, o.amount_minor
     from ledger.entry o where o.journal_id = v_reversal)
  ) then
    raise exception 'LEDGER_REJECTED REVERSAL_MISMATCH' using errcode = 'NXL01';
  end if;

  -- P3-02: balances move in the same transaction, under row locks (10 §1.5, §4).
  perform ledger._apply_balances(v_id);
  return v_id;
end
$$;


-- Trigger and internal functions: never callable by anyone but their owner.
revoke execute on function ledger.create_balance_row(), ledger.sync_no_negative(), ledger._apply_balances(uuid),
  ledger._post_journal(uuid, jsonb) from public, anon, authenticated;
