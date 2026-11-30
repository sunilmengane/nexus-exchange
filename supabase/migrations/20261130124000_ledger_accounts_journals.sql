-- P3-01b · 10 §1-§2 · 09 §10 · ADR-022 · BR-LG-01 · EC-PL-05 · CLAUDE.md rules 1, 2, 4, 15
-- The ledger's accounts, journals and entries. Journals and entries are immutable (no grant, and a
-- trigger stops even the owner), every journal balances per currency (checked by post_journal and
-- again at commit), and an idempotency key never posts twice.
--
-- Platform accounts (SAFEGUARD_BANK, REV_*, ...) have no tenant, yet a tenant's transfer posts to
-- them. app_user therefore never writes ledger tables directly: it calls ledger.post_journal() and
-- ledger.ensure_account(), which run as the owner and re-check everything (ADR-022). The checks
-- mirror packages/core/src/ledger (P3-01a, PR #75); keep the two in step (P3-01c adds a drift test).
--
-- Read policies (P3-01 plan, decision 2): a tenant reads its own accounts, its own journals, and
-- entries only on its own (tenant or customer) accounts, so Client revenue lines stay hidden;
-- customer actors read only their own customer accounts and the journals touching them.
-- app_platform has no direct read: platform jobs (trial balance, P3-04) get their own functions.

-- 1. Chart of accounts (10 §2), mirrored from packages/core/src/ledger/chart.ts.
create table ledger.account_template (
  template text primary key check (template ~ '^[A-Z][A-Z0-9_]{1,47}$'),
  type text not null check (type in ('ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE', 'EQUITY')),
  normal_side text not null check (normal_side in ('DEBIT', 'CREDIT')),
  scope text not null check (scope in ('PLATFORM', 'TENANT', 'CUSTOMER')),
  -- The extra key of a platform template, besides currency.
  keyed_by text check (keyed_by in ('PROVIDER', 'PARTNER')),
  check (keyed_by is null or scope = 'PLATFORM'),
  check (normal_side = case when type in ('ASSET', 'EXPENSE') then 'DEBIT' else 'CREDIT' end)
);
comment on table ledger.account_template is
  'Chart of accounts templates (10 §2), mirrored from packages/core ledger/chart.ts. Reference data.';

insert into ledger.account_template (template, type, normal_side, scope, keyed_by) values
  ('SAFEGUARD_BANK', 'ASSET', 'DEBIT', 'PLATFORM', null),
  ('PAYIN_CLEARING', 'ASSET', 'DEBIT', 'PLATFORM', 'PROVIDER'),
  ('CARD_ACQUIRER_RECEIVABLE', 'ASSET', 'DEBIT', 'PLATFORM', null),
  ('FX_PROVIDER', 'ASSET', 'DEBIT', 'PLATFORM', null),
  ('PAYOUT_PREFUND', 'ASSET', 'DEBIT', 'PLATFORM', 'PARTNER'),
  ('FX_TRADING', 'EQUITY', 'CREDIT', 'PLATFORM', null),
  ('TRANSFER_PAYABLE', 'LIABILITY', 'CREDIT', 'TENANT', null),
  ('PAYOUT_PAYABLE', 'LIABILITY', 'CREDIT', 'TENANT', null),
  ('REFUND_PAYABLE', 'LIABILITY', 'CREDIT', 'TENANT', null),
  ('WITHDRAWAL_PAYABLE', 'LIABILITY', 'CREDIT', 'TENANT', null),
  ('CUSTOMER_WALLET', 'LIABILITY', 'CREDIT', 'CUSTOMER', null),
  ('SUSPENSE_UNMATCHED', 'LIABILITY', 'CREDIT', 'PLATFORM', null),
  ('DEFERRED_REVENUE', 'LIABILITY', 'CREDIT', 'TENANT', null),
  ('REV_CLIENT_FX', 'REVENUE', 'CREDIT', 'PLATFORM', null),
  ('REV_CLIENT_FEE', 'REVENUE', 'CREDIT', 'PLATFORM', null),
  ('REV_COST_RECOVERY', 'REVENUE', 'CREDIT', 'PLATFORM', null),
  ('REV_SUBSCRIPTION', 'REVENUE', 'CREDIT', 'PLATFORM', null),
  ('REV_USAGE', 'REVENUE', 'CREDIT', 'PLATFORM', null),
  ('REV_SETUP', 'REVENUE', 'CREDIT', 'PLATFORM', null),
  ('TENANT_COMMISSION_PAYABLE', 'LIABILITY', 'CREDIT', 'TENANT', null),
  ('TENANT_RECEIVABLE', 'ASSET', 'DEBIT', 'TENANT', null),
  ('VAT_PAYABLE', 'LIABILITY', 'CREDIT', 'PLATFORM', null),
  ('EXP_PAYIN_FEES', 'EXPENSE', 'DEBIT', 'PLATFORM', null),
  ('EXP_PAYOUT_FEES', 'EXPENSE', 'DEBIT', 'PLATFORM', null),
  ('EXP_FX_SLIPPAGE', 'EXPENSE', 'DEBIT', 'PLATFORM', null),
  ('EXP_CHARGEBACK_LOSS', 'EXPENSE', 'DEBIT', 'PLATFORM', null),
  ('EXP_OPERATIONAL_LOSS', 'EXPENSE', 'DEBIT', 'PLATFORM', null),
  ('PROMO_EXPENSE', 'EXPENSE', 'DEBIT', 'TENANT', null),
  ('PLATFORM_ROUNDING', 'EXPENSE', 'DEBIT', 'PLATFORM', null);

-- 2. Accounts, created lazily by ledger.ensure_account().
create table ledger.account (
  id uuid primary key default gen_random_uuid(),
  -- TEMPLATE[:dimension]:CCY (10 §2), identical to accountCode() in packages/core.
  code text not null unique check (length(code) <= 120),
  name text not null check (length(name) between 1 and 200),
  purpose text not null references ledger.account_template (template),
  type text not null check (type in ('ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE', 'EQUITY')),
  normal_side text not null check (normal_side in ('DEBIT', 'CREDIT')),
  scope text not null check (scope in ('PLATFORM', 'TENANT', 'CUSTOMER')),
  -- BR-MN-01 launch currencies (as CURRENCY_EXPONENT in packages/core/src/money). Replaced by a
  -- foreign key to platform.currency once that table exists (09 §1).
  currency char(3) not null check (currency in ('GBP', 'EUR', 'NGN', 'USD')),
  tenant_id uuid,
  customer_id uuid,
  -- Provider or partner code for keyed platform templates (PAYIN_CLEARING, PAYOUT_PREFUND).
  party text check (party ~ '^[A-Z][A-Z0-9_]{0,31}$'),
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'FROZEN', 'CLOSED')),
  gl_code text check (length(gl_code) <= 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 0,
  check ((scope = 'PLATFORM') = (tenant_id is null)),
  check ((scope = 'CUSTOMER') = (customer_id is not null)),
  -- Entries copy (id, currency, scope) and must agree with it (composite foreign key below).
  unique (id, currency, scope)
);
comment on table ledger.account is
  'Ledger accounts (09 §10, 10 §2). tenant_id NULL = platform account. Written only by ledger.ensure_account().';
create index account_tenant on ledger.account (tenant_id) where tenant_id is not null;
create index account_customer on ledger.account (customer_id) where customer_id is not null;

-- 3. Journals and entries.
create table ledger.journal (
  id uuid primary key default gen_random_uuid(),
  -- Tenant dimension; NULL only for pure platform treasury movements (10 §1.4).
  tenant_id uuid,
  -- {event_type}:{reference_id}[:{attempt}] (10 §1.3). Reference ids are uuids, so one global key
  -- space is safe; a key held by another tenant is refused without revealing that journal.
  idempotency_key text not null unique check (length(idempotency_key) <= 140),
  -- SHA-256 of the journal as posted: a replay with the same key but other lines is refused.
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  event_type text not null check (event_type ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  reference_type text not null check (reference_type ~ '^[a-z][a-z0-9_]{1,39}$'),
  reference_id text not null check (reference_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  description text check (length(description) <= 500),
  value_date date not null,
  posted_at timestamptz not null default now(),
  period text not null check (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  reversal_of uuid unique references ledger.journal (id),
  created_by uuid,
  check (period = to_char(value_date, 'YYYY-MM')),
  check (reversal_of is distinct from id)
);
comment on table ledger.journal is
  'Immutable journals (09 §10, 10 §1). Corrections are reversal journals. Written only by ledger.post_journal().';
create index journal_tenant_posted on ledger.journal (tenant_id, posted_at desc);
create index journal_reference on ledger.journal (reference_type, reference_id);

create table ledger.entry (
  id uuid primary key default gen_random_uuid(),
  journal_id uuid not null references ledger.journal (id),
  account_id uuid not null,
  -- Copied from the account so read policies need no join; the foreign key keeps them true.
  account_scope text not null,
  side text not null check (side in ('DEBIT', 'CREDIT')),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null,
  -- Tenant dimension = the journal's tenant (10 §1.4).
  tenant_id uuid,
  -- Entry currency must be the account currency (P3-01): enforced by this key.
  foreign key (account_id, currency, account_scope)
    references ledger.account (id, currency, scope)
);
comment on table ledger.entry is
  'Immutable journal lines (09 §10). amount_minor > 0; side gives the direction. Balanced per currency per journal.';
create index entry_journal on ledger.entry (journal_id);
create index entry_account on ledger.entry (account_id);
create index entry_tenant on ledger.entry (tenant_id) where account_scope <> 'PLATFORM';

-- 4. Immutability (10 §1.2): no UPDATE, DELETE or TRUNCATE, also for the table owner.
create or replace function ledger.guard_immutable() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  raise exception '% is immutable: post a reversal journal instead (10 §1.2)', tg_table_name
    using errcode = '42501';
end
$$;
create trigger journal_immutable before update or delete on ledger.journal
  for each row execute function ledger.guard_immutable();
create trigger journal_no_truncate before truncate on ledger.journal
  for each statement execute function ledger.guard_immutable();
create trigger entry_immutable before update or delete on ledger.entry
  for each row execute function ledger.guard_immutable();
create trigger entry_no_truncate before truncate on ledger.entry
  for each statement execute function ledger.guard_immutable();

-- Accounts are never deleted, and what identifies an account never changes; status may.
create or replace function ledger.guard_account() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'ledger.account rows cannot be deleted' using errcode = '42501';
  end if;
  if (new.id, new.code, new.purpose, new.type, new.normal_side, new.scope, new.currency,
      new.tenant_id, new.customer_id, new.party, new.created_at)
     is distinct from
     (old.id, old.code, old.purpose, old.type, old.normal_side, old.scope, old.currency,
      old.tenant_id, old.customer_id, old.party, old.created_at) then
    raise exception 'ledger.account identity columns are immutable' using errcode = '42501';
  end if;
  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end
$$;
create trigger account_guard before update or delete on ledger.account
  for each row execute function ledger.guard_account();
create trigger account_no_truncate before truncate on ledger.account
  for each statement execute function ledger.guard_immutable();

-- 5. Balanced at commit (09 §10 constraint trigger), whatever wrote the rows: at least two entries,
--    debits = credits in every currency.
-- security definer: the check runs at COMMIT as whoever is connected (app_user, app_platform), and
-- must see every entry of the journal, platform lines included, whatever RLS lets that role read.
-- Fires once per row, so an N-line journal is summed N+1 times at commit (index scan on
-- entry_journal); cheap at journal sizes, and dropping the entry trigger would let an entry added
-- later to an old journal go unchecked.
create or replace function ledger.check_journal_balanced() returns trigger
  language plpgsql security definer set search_path = ''
  as $$
declare
  j uuid;
  bad text;
begin
  -- Separate branches: a journal row has no journal_id field, and plpgsql resolves both arms.
  if tg_table_name = 'journal' then
    j := new.id;
  else
    j := new.journal_id;
  end if;
  if (select count(*) from ledger.entry e where e.journal_id = j) < 2 then
    raise exception 'ledger journal % has fewer than two entries', j using errcode = '23514';
  end if;
  select string_agg(e.currency, ',' order by e.currency) into bad
  from (
    select currency
    from ledger.entry
    where journal_id = j
    group by currency
    having sum(case side when 'DEBIT' then amount_minor else -amount_minor end) <> 0
  ) e;
  if bad is not null then
    raise exception 'ledger journal % is unbalanced in %', j, bad using errcode = '23514';
  end if;
  return null;
end
$$;
create constraint trigger journal_balanced after insert on ledger.journal
  deferrable initially deferred for each row execute function ledger.check_journal_balanced();
create constraint trigger entry_balanced after insert on ledger.entry
  deferrable initially deferred for each row execute function ledger.check_journal_balanced();

-- 6. RLS. Platform rows (tenant_id NULL) never match app.tenant_id(), so app_user cannot see them.
--    app.enable_tenant_rls() needs tenant_id NOT NULL, so the same policy is written out here.
alter table ledger.account_template enable row level security;
alter table ledger.account_template force row level security;
create policy read_all on ledger.account_template for select to app_user using (true);

alter table ledger.account enable row level security;
alter table ledger.account force row level security;
create policy tenant_isolation on ledger.account for all to app_user
  using (tenant_id = (select app.tenant_id())) with check (tenant_id = (select app.tenant_id()));
create policy own_customer_only on ledger.account as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));

alter table ledger.journal enable row level security;
alter table ledger.journal force row level security;
create policy tenant_isolation on ledger.journal for all to app_user
  using (tenant_id = (select app.tenant_id())) with check (tenant_id = (select app.tenant_id()));
-- A customer sees a journal only through an entry it may see (entry policies apply in the subquery).
create policy own_customer_only on ledger.journal as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER'
         or exists (select from ledger.entry e where e.journal_id = journal.id));

alter table ledger.entry enable row level security;
alter table ledger.entry force row level security;
create policy tenant_isolation on ledger.entry for all to app_user
  using (tenant_id = (select app.tenant_id()) and account_scope <> 'PLATFORM')
  with check (tenant_id = (select app.tenant_id()) and account_scope <> 'PLATFORM');
-- account policies apply in the subquery, so a customer sees only its own accounts' entries.
create policy own_customer_only on ledger.entry as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER'
         or exists (select from ledger.account a where a.id = entry.account_id));

-- Read-only for app_user; every write goes through the functions below.
grant select on ledger.account_template, ledger.account, ledger.journal, ledger.entry to app_user;

-- 7. ensure_account: find or create the account for a template and its dimensions.
create or replace function ledger._ensure_account(
  p_tenant uuid, p_template text, p_currency text, p_customer uuid, p_party text
) returns ledger.account
  language plpgsql set search_path = ''
  as $$
declare
  t ledger.account_template;
  dim text;
  v_code text;
  a ledger.account;
begin
  select * into t from ledger.account_template where template = p_template;
  if not found then
    raise exception 'LEDGER_REJECTED UNKNOWN_TEMPLATE' using errcode = 'NXL01';
  end if;
  if p_currency is null or p_currency not in ('GBP', 'EUR', 'NGN', 'USD') then
    raise exception 'LEDGER_REJECTED UNKNOWN_CURRENCY' using errcode = 'NXL01';
  end if;
  if (t.scope = 'PLATFORM') <> (p_tenant is null)
     or (t.scope = 'CUSTOMER') <> (p_customer is not null)
     or (t.keyed_by is not null) <> (p_party is not null)
     or (p_party is not null and p_party !~ '^[A-Z][A-Z0-9_]{0,31}$') then
    raise exception 'LEDGER_REJECTED BAD_DIMENSIONS for %', p_template using errcode = 'NXL01';
  end if;

  -- Customer codes carry the tenant too, so a tenant can neither squat on nor probe for another
  -- tenant's customer accounts by guessing a customer id (review of #78).
  dim := case t.scope when 'CUSTOMER' then p_tenant::text || ':' || p_customer::text
                      when 'TENANT' then p_tenant::text
                      else p_party end;
  v_code := concat_ws(':', p_template, dim, p_currency);

  insert into ledger.account (code, name, purpose, type, normal_side, scope, currency, tenant_id,
                              customer_id, party)
  values (v_code, v_code, t.template, t.type, t.normal_side, t.scope, p_currency, p_tenant,
          p_customer, p_party)
  on conflict (code) do nothing;

  select * into a from ledger.account where code = v_code;
  -- Codes embed the tenant, so this is defence in depth only.
  if a.tenant_id is distinct from p_tenant then
    raise exception 'LEDGER_REJECTED ACCOUNT_OTHER_TENANT' using errcode = 'NXL01';
  end if;
  return a;
end
$$;

-- Tenant context (app_user): tenant and customer accounts are created for app.tenant_id() only; a
-- customer actor may create only its own customer accounts. Platform accounts are only FOUND here
-- (a tenant's transfer posts to them), never created: they are provisioned on the platform pool.
create or replace function ledger.ensure_account(
  p_template text, p_currency text, p_customer uuid default null, p_party text default null
) returns table (id uuid, code text, currency text, scope text, tenant_id uuid, status text)
  language plpgsql security definer set search_path = ''
  as $$
declare
  t_scope text := (select t.scope from ledger.account_template t where t.template = p_template);
  a ledger.account;
begin
  if app.tenant_id() is null then
    raise exception 'ledger.ensure_account needs a tenant context' using errcode = '42501';
  end if;
  if app.actor_type() = 'CUSTOMER' and p_customer is distinct from app.customer_id()
     and t_scope = 'CUSTOMER' then
    raise exception 'LEDGER_REJECTED ACCOUNT_OTHER_CUSTOMER' using errcode = 'NXL01';
  end if;
  if t_scope = 'PLATFORM' then
    select * into a from ledger.account x
    where x.code = concat_ws(':', p_template, p_party, p_currency) and x.scope = 'PLATFORM';
    if not found then
      raise exception 'LEDGER_REJECTED UNKNOWN_ACCOUNT platform accounts are provisioned by the platform'
        using errcode = 'NXL01';
    end if;
  else
    a := ledger._ensure_account(app.tenant_id(), p_template, p_currency, p_customer, p_party);
  end if;
  return query select a.id, a.code, a.currency::text, a.scope, a.tenant_id, a.status;
end
$$;

-- Platform context (app_platform): any tenant, or none.
create or replace function ledger.ensure_platform_account(
  p_template text, p_currency text, p_tenant uuid default null, p_customer uuid default null,
  p_party text default null
) returns table (id uuid, code text, currency text, scope text, tenant_id uuid, status text)
  language plpgsql security definer set search_path = ''
  as $$
declare
  a ledger.account := ledger._ensure_account(p_tenant, p_template, p_currency, p_customer, p_party);
begin
  return query select a.id, a.code, a.currency::text, a.scope, a.tenant_id, a.status;
end
$$;

-- 8. post_journal: validate and insert one journal and its entries, idempotently. Payload:
--    { idempotencyKey, eventType, referenceType, referenceId, description?, valueDate?,
--      reversalOf?, lines: [ { accountId, side, amountMinor: "50300", currency } ] }
--    Errors: NXL01 'LEDGER_REJECTED <REASON> ...' (caller bug or stale account; never retry
--    unchanged), NXL02 'IDEMPOTENCY_KEY_REUSED'. Returns the journal id (existing one on replay).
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
  return v_id;
end
$$;

-- Tenant context (app_user): the journal belongs to app.tenant_id(), never to a tenant in the payload.
create or replace function ledger.post_journal(p jsonb) returns uuid
  language plpgsql security definer set search_path = ''
  as $$
begin
  if app.tenant_id() is null then
    raise exception 'ledger.post_journal needs a tenant context' using errcode = '42501';
  end if;
  if p ? 'tenantId' then
    raise exception 'LEDGER_REJECTED BAD_PAYLOAD tenantId comes from the context' using errcode = 'NXL01';
  end if;
  -- Tenant requests post today (Europe/London). Back- or forward-dated postings (settlement value
  -- dates) are platform work until period close (P3-05) guards closed periods.
  if p ? 'valueDate' then
    raise exception 'LEDGER_REJECTED BAD_VALUE_DATE value dates are set by platform jobs only'
      using errcode = 'NXL01';
  end if;
  return ledger._post_journal(app.tenant_id(), p);
end
$$;

-- Platform context (app_platform): a tenant journal for any tenant (p.tenantId), or a platform
-- journal (no tenantId), e.g. P-03 trades and P-04 treasury movements.
create or replace function ledger.post_platform_journal(p jsonb) returns uuid
  language plpgsql security definer set search_path = ''
  as $$
declare
  v_tenant uuid;
begin
  begin
    v_tenant := (p ->> 'tenantId')::uuid;
  exception when invalid_text_representation then
    raise exception 'LEDGER_REJECTED BAD_TENANT_ID' using errcode = 'NXL01';
  end;
  return ledger._post_journal(v_tenant, p - 'tenantId');
end
$$;

comment on function ledger.post_journal(jsonb) is
  'Posts one balanced journal for the current tenant, idempotently (P3-01, ADR-022). app_user.';
comment on function ledger.post_platform_journal(jsonb) is
  'Posts one balanced journal for any tenant or none, idempotently (P3-01, ADR-022). app_platform.';
comment on function ledger.ensure_account(text, text, uuid, text) is
  'Finds or creates an account of the current tenant, or a platform account (P3-01, ADR-022). app_user.';
comment on function ledger.ensure_platform_account(text, text, uuid, uuid, text) is
  'Finds or creates any account (P3-01, ADR-022). app_platform.';

-- Functions get EXECUTE for PUBLIC by default: take it away, then grant only the entry points.
revoke execute on function
  ledger.guard_immutable(), ledger.guard_account(), ledger.check_journal_balanced(),
  ledger._ensure_account(uuid, text, text, uuid, text), ledger._post_journal(uuid, jsonb),
  ledger.ensure_account(text, text, uuid, text),
  ledger.ensure_platform_account(text, text, uuid, uuid, text),
  ledger.post_journal(jsonb), ledger.post_platform_journal(jsonb)
  from public, anon, authenticated;
grant execute on function ledger.ensure_account(text, text, uuid, text), ledger.post_journal(jsonb)
  to app_user;
grant execute on function ledger.ensure_platform_account(text, text, uuid, uuid, text),
  ledger.post_platform_journal(jsonb) to app_platform;
