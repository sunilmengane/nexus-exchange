-- P13-01, P13-02 · 09 §12 (recon.*) · 10 §7 · 08 §4 (reconciliation owns recon.*) · 02 §4.3 · 25
-- §2.14 · OQ-63, OQ-96 · rules 3, 4, 10, 15
-- Reconciliation v1: statements from a source (the safeguarding bank in v1) are stored once, each
-- line is matched to the ledger journal it mirrors, and what does not match is a break for Ops.
-- Platform data (no tenant): only app_platform (the reconciliation module, platform routes and the
-- worker, OQ-63) can see it; tenant code (app_user) has no grant at all. RLS is enabled and forced
-- anyway, with a single app_platform policy, so a future grant cannot open it by accident.
-- A statement is one fetch of a closed day range: fetching the same range again after the bank
-- back-values a line is another statement (its own lines and closing balance), while the same
-- content fetched again is the same statement (the id carries a hash of the content). Lines are
-- stored once per source and the bank's line id, whichever fetch saw them first.
-- Statements and their lines never change and are never deleted (the bank's record); matches are
-- insert-only; a break changes only through its state machine (recon.break_guard mirrors
-- packages/core state-machines/recon-break.ts).
-- statement_line.counterparty and raw can hold a payer's name and account (like
-- integration.provider_event.payload): readable only by app_platform, never sent to tenant data.

create table recon.statement_source (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  provider text not null check (provider ~ '^[a-z][a-z0-9-]{1,39}$'),
  account_ref text not null check (length(account_ref) between 1 and 64),
  currency char(3) not null check (currency in ('GBP', 'EUR', 'NGN', 'USD')),
  format text not null check (format in ('API', 'CSV', 'CAMT053')),
  -- The ledger account the statement mirrors. v1 reconciles the safeguarding bank only (10 §7 row 1).
  ledger_template text not null default 'SAFEGUARD_BANK' check (ledger_template = 'SAFEGUARD_BANK'),
  created_at timestamptz not null default now(),
  unique (provider, account_ref, currency),
  -- v1: one source per ledger account it mirrors (SAFEGUARD_BANK:{CCY}), so the account's
  -- movements are matched against one statement only.
  unique (currency, ledger_template),
  -- Lines and breaks are in their source's currency (composite foreign keys below).
  unique (id, currency)
);
comment on table recon.statement_source is
  'Where statements come from and which ledger account they mirror (P13-01).';

create table recon.statement (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references recon.statement_source (id),
  -- {from}..{to}#{content hash}: the same fetch imported twice is stored once.
  external_id text not null check (length(external_id) between 1 and 200),
  from_date date not null,
  to_date date not null,
  -- Signed: the account's closing balance on to_date as the bank stated it in this fetch; null if
  -- not given.
  closing_balance_minor bigint,
  imported_at timestamptz not null default now(),
  imported_by uuid,
  check (to_date >= from_date and to_date - from_date <= 92),
  unique (source_id, external_id),
  unique (id, source_id)
);
create index statement_to_date on recon.statement (source_id, to_date, imported_at);
comment on table recon.statement is
  'One fetch of a statement (P13-01), stored once per source and content; the latest fetch of a day holds its balance.';

create table recon.statement_line (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references recon.statement_source (id),
  -- The fetch that first saw the line.
  statement_id uuid not null,
  external_id text not null check (length(external_id) between 1 and 200),
  value_date date not null,
  booking_date date,
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null check (currency in ('GBP', 'EUR', 'NGN', 'USD')),
  direction text not null check (direction in ('CREDIT', 'DEBIT')),
  counterparty text check (length(counterparty) <= 200),
  reference text check (length(reference) <= 140),
  raw jsonb not null default '{}'::jsonb check (jsonb_typeof(raw) = 'object'),
  created_at timestamptz not null default now(),
  unique (source_id, external_id),
  foreign key (statement_id, source_id) references recon.statement (id, source_id),
  foreign key (source_id, currency) references recon.statement_source (id, currency)
);
create index statement_line_value_date on recon.statement_line (source_id, value_date);
comment on table recon.statement_line is
  'Normalised statement lines (09 §12 external_statement_line), stored once per source and line id.';

create table recon.match (
  id uuid primary key default gen_random_uuid(),
  statement_line_id uuid not null unique references recon.statement_line (id),
  -- A journal mirrors one line (v1): never matched twice.
  journal_id uuid not null unique,
  -- The journal's value date as it was matched (journals never change): matched pairs either side
  -- of a day explain part of that day's balance difference, however far apart they are.
  journal_value_date date not null,
  reference_type text not null check (reference_type ~ '^[a-z][a-z0-9_]{1,39}$'),
  reference_id text not null check (length(reference_id) between 1 and 64),
  method text not null check (method in ('AUTO_REF', 'AUTO_FUZZY', 'MANUAL')),
  matched_by uuid,
  matched_at timestamptz not null default now(),
  check ((method = 'MANUAL') = (matched_by is not null))
);
-- Balance checks sum matched pairs either side of a day by the journal's value date.
create index match_journal_value_date on recon.match (journal_value_date);
comment on table recon.match is 'A statement line and the ledger journal it mirrors (P13-02).';

create table recon.break (
  id uuid primary key default gen_random_uuid(),
  -- Shown to Ops as BRK-{ref}.
  ref bigint generated always as identity unique,
  source_id uuid not null references recon.statement_source (id),
  statement_id uuid,
  statement_line_id uuid references recon.statement_line (id),
  journal_id uuid,
  -- The unmatched journal's event type, as it was (shown to Ops; the ledger is not read again).
  journal_event_type text check (journal_event_type ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  type text not null check (type in ('UNMATCHED_LINE', 'UNMATCHED_LEDGER', 'BALANCE_DIFFERENCE')),
  -- Signed, minor units: the line or journal as a movement on the account (money in > 0), or the
  -- statement balance less the ledger position.
  amount_minor bigint not null,
  currency char(3) not null check (currency in ('GBP', 'EUR', 'NGN', 'USD')),
  value_date date not null,
  status text not null default 'OPEN' check (status in ('OPEN', 'RESOLVED', 'WRITTEN_OFF')),
  -- P-12: the SUSPENSE_UNMATCHED journal an unmatched incoming line was posted to.
  suspense_journal_id uuid unique,
  opened_at timestamptz not null default now(),
  assigned_to uuid,
  resolution text check (length(resolution) between 1 and 500),
  resolved_by uuid,
  resolved_at timestamptz,
  check (type <> 'UNMATCHED_LINE' or statement_line_id is not null),
  check (type <> 'UNMATCHED_LEDGER' or (journal_id is not null and journal_event_type is not null)),
  check (type <> 'BALANCE_DIFFERENCE' or statement_id is not null),
  check (suspense_journal_id is null or type = 'UNMATCHED_LINE'),
  check ((status = 'OPEN') = (resolved_at is null)),
  check (status = 'OPEN' or resolution is not null),
  foreign key (statement_id, source_id) references recon.statement (id, source_id),
  foreign key (source_id, currency) references recon.statement_source (id, currency)
);
create unique index break_one_per_line on recon.break (statement_line_id)
  where type = 'UNMATCHED_LINE';
create unique index break_one_per_journal on recon.break (source_id, journal_id)
  where type = 'UNMATCHED_LEDGER';
-- A balance difference is re-checked on every import of the source: when its amount changes it is
-- resolved (SUPERSEDED) and a new one opens with the current amount, so one is OPEN per day.
create unique index break_one_open_balance on recon.break (source_id, value_date)
  where type = 'BALANCE_DIFFERENCE' and status = 'OPEN';
create index break_open on recon.break (opened_at) where status = 'OPEN';
comment on table recon.break is
  'Something the statement and the ledger disagree on, for Ops (P13-02, S10-04). Age = now - opened_at.';

-- What a break is about never changes; status moves only as the state machine allows; the suspense
-- journal is linked once.
create function recon.break_guard() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  if (new.id, new.ref, new.source_id, new.statement_id, new.statement_line_id, new.journal_id,
      new.journal_event_type, new.type, new.amount_minor, new.currency, new.value_date,
      new.opened_at) is distinct from
     (old.id, old.ref, old.source_id, old.statement_id, old.statement_line_id, old.journal_id,
      old.journal_event_type, old.type, old.amount_minor, old.currency, old.value_date,
      old.opened_at) then
    raise exception 'recon.break: what a break is about never changes' using errcode = '23514';
  end if;
  if new.status is distinct from old.status
     and (old.status || '>' || new.status) not in ('OPEN>RESOLVED', 'OPEN>WRITTEN_OFF') then
    raise exception 'recon.break: % -> % is not a break move', old.status, new.status
      using errcode = '23514';
  end if;
  if old.status <> 'OPEN' and new is distinct from old then
    raise exception 'recon.break: a closed break never changes' using errcode = '23514';
  end if;
  if old.suspense_journal_id is not null
     and new.suspense_journal_id is distinct from old.suspense_journal_id then
    raise exception 'recon.break: the suspense journal is linked once' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke execute on function recon.break_guard() from public, anon, authenticated;
create trigger break_guard before update on recon.break
  for each row execute function recon.break_guard();

-- RLS (rule 4): platform tables, forced, one app_platform policy each.
do $$
declare
  t text;
begin
  foreach t in array array['statement_source', 'statement', 'statement_line', 'match', 'break'] loop
    execute format('alter table recon.%I enable row level security', t);
    execute format('alter table recon.%I force row level security', t);
    execute format(
      'create policy platform_all on recon.%I for all to app_platform using (true) with check (true)', t);
  end loop;
end
$$;

grant select, insert on recon.statement_source, recon.statement, recon.statement_line, recon.match,
  recon.break to app_platform;
grant update (status, suspense_journal_id, assigned_to, resolution, resolved_by, resolved_at)
  on recon.break to app_platform;

-- 02 §4.3 (OQ-96 d): posting an unexplained bank credit to suspense (P-12) has its own permission,
-- for the Owner and Finance. One person in v1; clearing suspense to a customer stays four-eyes
-- (S10-04).
insert into identity.permission (code, scope) values ('platform.recon.suspense.post', 'PLATFORM');
insert into identity.role_permission (role_id, permission_code)
select r.id, 'platform.recon.suspense.post'
from identity.role r
where r.tenant_id is null and r.code in ('PLATFORM_OWNER', 'PLATFORM_FINANCE');

-- 25 §2.14 (OQ-96 a): the fuzzy match window, in business days. Category `recon`, owned by Client
-- Product/Finance like the other money-movement categories.
alter table platform.setting drop constraint setting_category_check;
alter table platform.setting add constraint setting_category_check
  check (category in ('platform', 'modules', 'payin', 'payout', 'kyc', 'limits', 'security',
                      'notify', 'comp', 'integ', 'transfer', 'payments', 'refund', 'recon'));
do $$
declare
  c text;
begin
  -- The owner-by-category rule is an unnamed table check; find it by what it says.
  select conname into strict c from pg_constraint
  where conrelid = 'platform.setting'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%CASE%CLIENT_PRODUCT_FINANCE%';
  execute format('alter table platform.setting drop constraint %I', c);
end
$$;
alter table platform.setting add constraint setting_owner_by_category
  check (owner = case
    when category in ('comp', 'kyc') then 'MLRO'
    when category = 'security' then 'TECH_LEAD'
    when category in ('limits', 'payin', 'payout', 'recon') then 'CLIENT_PRODUCT_FINANCE'
    else 'CLIENT_PRODUCT_OPS' end);

insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('recon.match_window_business_days', 'recon', 'Reconciliation match window (business days)',
   '**Added** with P13-02: 10 §7 "amount + date ± 1 business day + counterparty". How many business days apart a statement line and a ledger journal may be for a fuzzy match. Finance to confirm (OQ-96 a)',
   'int', '1'::jsonb, '1'::jsonb, 'CONFIRM', 'Platform', 0, 5, null, null, false, true,
   'CLIENT_PRODUCT_FINANCE');
