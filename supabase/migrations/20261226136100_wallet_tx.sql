-- C9-02, C9-08 (and C9-04, C9-07 later) · 07 §12 wallet transaction · 09 §9 wallet.wallet_tx ·
-- 25 (limits.wallet_max_t2/_t3, wallet.card_topup_hold_hours) · BR-WL-06, BR-WL-11 · rules 3, 4, 10, 15
-- A wallet transaction is the customer-facing record of money moving into or out of a wallet. The
-- money itself is the ledger's (rule 2): a transaction names the journal that moved it. Its status
-- changes only along 07 §12 (packages/core/src/state-machines/wallet-tx.ts lists the same moves),
-- with optimistic locking, and every status lands in history. A top-up is paid through a payment
-- intent whose purpose is WALLET_TOPUP and whose purpose_id is the transaction's id (P6-01).

-- 1. Settings (rule 10). The category list may also be extended by other migrations: add 'wallet'
--    to whatever it is now, so no other category is lost.
do $$
declare
  d text;
begin
  select pg_get_constraintdef(oid) into strict d from pg_constraint
  where conrelid = 'platform.setting'::regclass and conname = 'setting_category_check';
  if position('''wallet''' in d) = 0 then
    alter table platform.setting drop constraint setting_category_check;
    execute 'alter table platform.setting add constraint setting_category_check '
      || replace(d, '::text])', '::text, ''wallet''::text])');
  end if;
end
$$;

insert into platform.setting
  (key, category, label, description, type, value, default_value, risk, scope_text, min_value,
   max_value, options, locked_reason, overrides_tenant, placeholder, owner)
values
  ('limits.wallet_max_t2', 'limits', 'Max wallet balance, Tier 2',
   '**Added** with C9-02: BR-WL-11 caps the balance per tier; 25 lists only Tier 1. Placeholder at the Tier 1 value until MLRO/Finance set it (OQ-280)',
   'money', '{"amount":"1000000","currency":"GBP"}'::jsonb, '{"amount":"1000000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All customers', null, null, null, null, false, true, 'CLIENT_PRODUCT_FINANCE'),
  ('limits.wallet_max_t3', 'limits', 'Max wallet balance, Tier 3',
   '**Added** with C9-02: BR-WL-11 caps the balance per tier; 25 lists only Tier 1. Placeholder at the Tier 1 value until MLRO/Finance set it (OQ-280)',
   'money', '{"amount":"1000000","currency":"GBP"}'::jsonb, '{"amount":"1000000","currency":"GBP"}'::jsonb,
   'TWO_PERSON', 'All customers', null, null, null, null, false, true, 'CLIENT_PRODUCT_FINANCE'),
  ('wallet.card_topup_hold_hours', 'wallet', 'Card top-up hold before withdrawal (hours)',
   '**Added** with C9-02: BR-WL-06 [CONFIG] "e.g. 0–72 h". Card money cannot be withdrawn until this long after it settled (anti-chargeback). Placeholder at the top of the example range',
   'int', '72'::jsonb, '72'::jsonb, 'TWO_PERSON', 'All customers', 0, 168, null, null, false, true,
   'CLIENT_PRODUCT_OPS');

-- 2. The table. A transaction is always on the customer's own wallet, in its currency.
alter table wallet.wallet add constraint wallet_id_customer_currency unique (id, customer_id, currency);

create table wallet.wallet_tx (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  customer_id uuid not null,
  wallet_id uuid not null,
  type text not null check (type in ('TOPUP', 'SPEND', 'CONVERT', 'WITHDRAW', 'REFUND_IN', 'ADJUSTMENT')),
  status text not null check (status in ('PENDING', 'REQUESTED', 'COOLING_OFF', 'SUBMITTED',
    'COMPLETED', 'FAILED', 'REVERSED')),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  -- How a top-up was paid (BR-WL-06: card money is held before it can be withdrawn).
  method text check (method in ('CARD', 'OPEN_BANKING')),
  -- What it is for: the transfer of a SPEND, the withdrawal account of a WITHDRAW.
  related_id uuid,
  -- The ledger journal that moved the money (P-11, P-02), and a hold it placed (P-02, withdrawals).
  journal_id uuid,
  hold_id uuid,
  -- BR-WL-06: when a settled card top-up may be withdrawn; BR-WL-05: the first withdrawal's wait.
  withdrawable_after timestamptz,
  cooling_off_until timestamptz,
  -- Our deterministic reference at a provider (withdrawals: WD:{id}).
  provider_reference text check (length(provider_reference) between 3 and 120),
  failure_code text check (length(failure_code) <= 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 0,
  unique (id, tenant_id),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id),
  foreign key (wallet_id, tenant_id) references wallet.wallet (id, tenant_id),
  foreign key (wallet_id, customer_id, currency) references wallet.wallet (id, customer_id, currency),
  check (type <> 'TOPUP' or method is not null),
  check (status <> 'COMPLETED' or type <> 'TOPUP' or (journal_id is not null and withdrawable_after is not null))
);
create index wallet_tx_wallet on wallet.wallet_tx (wallet_id, created_at);
create index wallet_tx_open_topups on wallet.wallet_tx (wallet_id) where type = 'TOPUP' and status = 'PENDING';
create trigger wallet_tx_touch before update on wallet.wallet_tx
  for each row execute function app.touch();

comment on table wallet.wallet_tx is
  'Money moving into or out of a wallet (09 §9, 07 §12). The amounts are the ledger''s; this names the journal.';

create table wallet.wallet_tx_status_history (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  wallet_tx_id uuid not null,
  from_status text,
  to_status text not null,
  actor_id uuid,
  at timestamptz not null default now(),
  foreign key (wallet_tx_id, tenant_id) references wallet.wallet_tx (id, tenant_id)
);
create index wallet_tx_history_tx on wallet.wallet_tx_status_history (wallet_tx_id, id);

-- 3. Guards: 07 §12 per type (the same strings as WALLET_TX_MOVES), optimistic locking, and what a
--    transaction is for never changes.
create function wallet.wallet_tx_insert_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from (case new.type when 'TOPUP' then 'PENDING'
                                                when 'WITHDRAW' then 'REQUESTED'
                                                else 'COMPLETED' end) then
    raise exception 'a % starts in its first state, not %', new.type, new.status using errcode = '23514';
  end if;
  if new.version <> 0 then
    raise exception 'a new wallet transaction starts at version 0' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger wallet_tx_insert_guard before insert on wallet.wallet_tx
  for each row execute function wallet.wallet_tx_insert_guard();

create function wallet.wallet_tx_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'wallet transactions are never deleted' using errcode = '42501';
  end if;
  if (new.tenant_id, new.customer_id, new.wallet_id, new.type, new.amount_minor, new.currency,
      new.method, new.related_id, new.created_at) is distinct from
     (old.tenant_id, old.customer_id, old.wallet_id, old.type, old.amount_minor, old.currency,
      old.method, old.related_id, old.created_at) then
    raise exception 'what a wallet transaction is for never changes' using errcode = '42501';
  end if;
  if (old.journal_id is not null and new.journal_id is distinct from old.journal_id)
     or (old.hold_id is not null and new.hold_id is distinct from old.hold_id)
     or (old.withdrawable_after is not null and new.withdrawable_after is distinct from old.withdrawable_after)
     or (old.provider_reference is not null and new.provider_reference is distinct from old.provider_reference) then
    raise exception 'a wallet transaction''s journal, hold, hold end and reference never change once set'
      using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'wallet transaction % was changed by someone else', old.id using errcode = '40001';
  end if;
  if new.status is distinct from old.status and (new.type || ':' || old.status || '>' || new.status) not in (
    'TOPUP:PENDING>COMPLETED', 'TOPUP:PENDING>FAILED',
    'WITHDRAW:REQUESTED>COOLING_OFF', 'WITHDRAW:REQUESTED>SUBMITTED', 'WITHDRAW:COOLING_OFF>SUBMITTED',
    'WITHDRAW:SUBMITTED>COMPLETED', 'WITHDRAW:SUBMITTED>FAILED', 'WITHDRAW:FAILED>REVERSED'
  ) then
    raise exception 'a % cannot go from % to %', new.type, old.status, new.status using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function wallet.wallet_tx_insert_guard(), wallet.wallet_tx_guard() from public;
create trigger wallet_tx_guard before update or delete on wallet.wallet_tx
  for each row execute function wallet.wallet_tx_guard();

-- History: written by the database for every status, in the same transaction.
create function wallet.wallet_tx_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into wallet.wallet_tx_status_history (tenant_id, wallet_tx_id, from_status, to_status, actor_id)
    values (new.tenant_id, new.id, case when tg_op = 'UPDATE' then old.status end, new.status, app.actor_id());
  end if;
  return null;
end $$;
revoke execute on function wallet.wallet_tx_history() from public;
create trigger wallet_tx_history after insert or update of status on wallet.wallet_tx
  for each row execute function wallet.wallet_tx_history();

-- 4. RLS and grants (rule 4). A customer sees and starts only their own; the worker moves them.
select app.enable_tenant_rls('wallet.wallet_tx');
create policy own_customer_only on wallet.wallet_tx as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy platform_all on wallet.wallet_tx for all to app_platform using (true) with check (true);
create policy readonly_read on wallet.wallet_tx for select to app_readonly using (true);

select app.enable_tenant_rls('wallet.wallet_tx_status_history');
create policy platform_all on wallet.wallet_tx_status_history for all to app_platform using (true) with check (true);
create policy readonly_read on wallet.wallet_tx_status_history for select to app_readonly using (true);

grant select, insert on wallet.wallet_tx to app_user;
grant select, insert, update on wallet.wallet_tx to app_platform;
grant select on wallet.wallet_tx to app_readonly;
grant select on wallet.wallet_tx_status_history to app_platform, app_readonly;

-- 5. A settled top-up's payment events reach the wallet's consumer on the queue they already use
--    (payment.captured / payment.failed -> q_transfer_steps, 20261216110829). Its own outbox events
--    are recorded for history and notices; they are not routed yet (OQ-284).
--    An expired or cancelled payment fails its top-up too (C9-02 review, OQ-285).
insert into jobs.event_route (event_type, queue) values
  ('payment.expired', 'q_transfer_steps'),
  ('payment.cancelled', 'q_transfer_steps')
on conflict do nothing;

-- 6. BR-WL-11 is checked again when a card capture arrives (C9-02 re-check, OQ-288): the worker
--    (app_platform, which has no select on ledger.balance) reads the posted balance of one
--    CUSTOMER_WALLET account through this door. The amount only; any other account answers 0.
create function ledger.platform_wallet_posted(p_account uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select b.posted_minor from ledger.balance b
    join ledger.account a on a.id = b.account_id
    where b.account_id = p_account and a.purpose = 'CUSTOMER_WALLET'), 0)::bigint
$$;
comment on function ledger.platform_wallet_posted(uuid) is
  'Platform work only: the posted balance of a CUSTOMER_WALLET account (C9-02, BR-WL-11).';
revoke execute on function ledger.platform_wallet_posted(uuid) from public, anon, authenticated;
grant execute on function ledger.platform_wallet_posted(uuid) to app_platform;
