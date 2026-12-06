-- P6-01, C8-02, C8-05 · 09 §7 payments · 07 §2 · BR-PI-08..10 · CLAUDE.md rules 3, 4, 11, 15
-- (1) payment.card_token: a customer's saved cards. Only what BR-PI-09 allows: the acquirer's token
--     (app-encrypted, ADR-016), brand, last4, expiry, funding, issuer country and fingerprint. Never
--     a card number or CVC. Removing a card is a soft delete (deleted_at). Departure from 09 §7,
--     noted in the PR: + fingerprint (BR-PI-10 counts declines per card), + last_used_at.
-- (2) payment.payment_intent: one pay-in attempt for a transfer or a wallet top-up (09 §7). Status
--     moves only as packages/core/src/state-machines/payment-intent.ts allows, with optimistic
--     locking; every creation and move writes history in the same transaction (rule 3). At most one
--     open (not final) intent per transfer or top-up. purpose_id is the transfer or top-up id, kept
--     without a foreign key (rule 13: the payments module never reads transfer tables). Departure
--     from 09 §7: + card_fingerprint, captured_at, version.
-- (3) payment.card_decline: each decline, insert-only, for the three-declines block (BR-PI-10).
--     The decline code is for support only and never reaches a customer.

-- (1) Saved cards.
create table payment.card_token (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  customer_id uuid not null,
  provider text not null check (provider ~ '^[a-z0-9-]{2,40}$'),
  token customer.encrypted_text not null,
  fingerprint text not null check (length(fingerprint) between 8 and 100),
  brand text not null check (brand ~ '^[A-Z_]{2,20}$'),
  last4 char(4) not null check (last4 ~ '^[0-9]{4}$'),
  exp_month smallint not null check (exp_month between 1 and 12),
  exp_year smallint not null check (exp_year between 2000 and 2100),
  funding text not null check (funding in ('DEBIT', 'CREDIT', 'CHARGE', 'PREPAID', 'UNKNOWN')),
  bin_country char(2) check (bin_country ~ '^[A-Z]{2}$'),
  last_used_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, tenant_id),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id)
);
-- Saving the same card again refreshes the saved one rather than adding a twin.
create unique index card_token_one_per_card on payment.card_token (customer_id, provider, fingerprint)
  where deleted_at is null;
create index card_token_customer on payment.card_token (tenant_id, customer_id) where deleted_at is null;

-- (2) Payment intents.
create table payment.payment_intent (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  customer_id uuid not null,
  purpose text not null check (purpose in ('TRANSFER', 'WALLET_TOPUP')),
  purpose_id uuid not null,
  method text not null check (method in ('OPEN_BANKING', 'CARD', 'WALLET', 'BANK_TRANSFER')),
  provider text not null check (provider ~ '^[a-z0-9-]{2,40}$'),
  provider_payment_id text check (length(provider_payment_id) between 1 and 200),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  -- 07 §2.
  status text not null default 'CREATED' check (status in (
    'CREATED', 'REQUIRES_ACTION', 'AUTHORISED', 'CAPTURED', 'SETTLED', 'FAILED', 'CANCELLED',
    'EXPIRED', 'REFUND_PENDING', 'REFUNDED', 'CHARGEBACK_OPEN', 'CHARGEBACK_WON', 'CHARGEBACK_LOST')),
  payer_name customer.encrypted_text,
  payer_account customer.encrypted_text,
  payer_account_hash text check (payer_account_hash ~ '^[0-9a-f]{64}$'),
  payer_name_match numeric(4, 3) check (payer_name_match between 0 and 1),
  card_token_id uuid,
  card_fingerprint text check (length(card_fingerprint) between 8 and 100),
  redirect_url text check (length(redirect_url) <= 2000),
  failure_code text check (length(failure_code) <= 100),
  captured_at timestamptz,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 0,
  unique (id, tenant_id),
  unique (provider, provider_payment_id),
  check (method <> 'CARD' or card_fingerprint is not null),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id),
  foreign key (card_token_id, tenant_id) references payment.card_token (id, tenant_id)
);
create unique index payment_intent_one_open on payment.payment_intent (purpose, purpose_id)
  where status in ('CREATED', 'REQUIRES_ACTION', 'AUTHORISED');
create index payment_intent_purpose on payment.payment_intent (tenant_id, purpose, purpose_id);
create index payment_intent_customer on payment.payment_intent (tenant_id, customer_id, created_at desc);
create trigger payment_intent_touch before update on payment.payment_intent
  for each row execute function app.touch();

create table payment.payment_intent_status_history (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  payment_intent_id uuid not null,
  from_status text,
  to_status text not null,
  actor_id uuid,
  at timestamptz not null default now(),
  foreign key (payment_intent_id, tenant_id) references payment.payment_intent (id, tenant_id)
);
create index payment_intent_status_history_intent
  on payment.payment_intent_status_history (payment_intent_id, id);

create function payment.payment_intent_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.customer_id, new.purpose, new.purpose_id, new.method, new.provider,
      new.amount_minor, new.currency, new.created_at) is distinct from
     (old.tenant_id, old.customer_id, old.purpose, old.purpose_id, old.method, old.provider,
      old.amount_minor, old.currency, old.created_at) then
    raise exception 'a payment intent''s owner, purpose and amount never change' using errcode = '42501';
  end if;
  if old.provider_payment_id is not null and new.provider_payment_id is distinct from old.provider_payment_id then
    raise exception 'a payment intent''s provider payment id never changes' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'payment intent % was changed by someone else', old.id using errcode = '40001';
  end if;
  -- Mirrors PAYMENT_INTENT_MOVES (packages/core/src/state-machines/payment-intent.ts).
  if new.status is distinct from old.status and (old.status || '>' || new.status) not in (
    'CREATED>REQUIRES_ACTION', 'CREATED>AUTHORISED', 'REQUIRES_ACTION>AUTHORISED',
    'CREATED>CAPTURED', 'REQUIRES_ACTION>CAPTURED', 'AUTHORISED>CAPTURED', 'CAPTURED>SETTLED',
    'CREATED>FAILED', 'REQUIRES_ACTION>FAILED', 'AUTHORISED>FAILED', 'CREATED>CANCELLED',
    'REQUIRES_ACTION>CANCELLED', 'AUTHORISED>CANCELLED', 'CREATED>EXPIRED',
    'REQUIRES_ACTION>EXPIRED', 'AUTHORISED>EXPIRED', 'CAPTURED>REFUND_PENDING',
    'SETTLED>REFUND_PENDING', 'REFUND_PENDING>REFUNDED', 'REFUND_PENDING>CAPTURED',
    'REFUND_PENDING>SETTLED', 'CAPTURED>CHARGEBACK_OPEN', 'SETTLED>CHARGEBACK_OPEN',
    'REFUNDED>CHARGEBACK_OPEN', 'CHARGEBACK_OPEN>CHARGEBACK_WON', 'CHARGEBACK_OPEN>CHARGEBACK_LOST'
  ) then
    raise exception 'payment intent cannot go from % to %', old.status, new.status using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger payment_intent_guard before update on payment.payment_intent
  for each row execute function payment.payment_intent_guard();

create function payment.payment_intent_insert_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'app_user' and (new.status <> 'CREATED' or new.version <> 0) then
    raise exception 'a payment intent starts as CREATED' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger payment_intent_insert_guard before insert on payment.payment_intent
  for each row execute function payment.payment_intent_insert_guard();

create function payment.payment_intent_record_history() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into payment.payment_intent_status_history (tenant_id, payment_intent_id, from_status, to_status, actor_id)
    values (new.tenant_id, new.id, case when tg_op = 'UPDATE' then old.status end, new.status,
            app.actor_id());
  end if;
  return new;
end;
$$;
create trigger payment_intent_record_history after insert or update on payment.payment_intent
  for each row execute function payment.payment_intent_record_history();

revoke all on function payment.payment_intent_guard(), payment.payment_intent_insert_guard(),
  payment.payment_intent_record_history() from public, anon, authenticated;

-- (3) Declines (BR-PI-10).
create table payment.card_decline (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  customer_id uuid not null,
  fingerprint text not null check (length(fingerprint) between 8 and 100),
  payment_intent_id uuid not null,
  decline_code text not null check (length(decline_code) between 1 and 100),
  at timestamptz not null default now(),
  unique (payment_intent_id),
  foreign key (payment_intent_id, tenant_id) references payment.payment_intent (id, tenant_id)
);
create index card_decline_fingerprint on payment.card_decline (tenant_id, fingerprint, at desc);

-- RLS (rule 4): tenant isolation, and a customer sees only their own (09 §0.3, restrictive).
select app.enable_tenant_rls('payment.card_token');
select app.enable_tenant_rls('payment.payment_intent');
select app.enable_tenant_rls('payment.payment_intent_status_history');
select app.enable_tenant_rls('payment.card_decline');

create policy own_customer_only on payment.card_token as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy own_customer_only on payment.payment_intent as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy own_customer_only on payment.card_decline as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy own_customer_only on payment.payment_intent_status_history as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or exists (
    select from payment.payment_intent p
    where p.id = payment_intent_id and p.customer_id = (select app.customer_id())));

create policy platform_all on payment.card_token for all to app_platform using (true) with check (true);
create policy platform_all on payment.payment_intent for all to app_platform using (true) with check (true);
create policy platform_all on payment.payment_intent_status_history for all to app_platform using (true) with check (true);
create policy platform_all on payment.card_decline for all to app_platform using (true) with check (true);
create policy readonly_read on payment.card_token for select to app_readonly using (true);
create policy readonly_read on payment.payment_intent for select to app_readonly using (true);
create policy readonly_read on payment.payment_intent_status_history for select to app_readonly using (true);
create policy readonly_read on payment.card_decline for select to app_readonly using (true);

-- Nothing here is ever deleted: cards are soft-deleted, intents are records, history and declines
-- are insert-only.
grant usage on schema payment to app_user, app_platform, app_readonly;
grant select, insert, update on payment.card_token, payment.payment_intent to app_user, app_platform;
grant select on payment.payment_intent_status_history to app_user, app_platform;
grant select, insert on payment.card_decline to app_user, app_platform;
grant select on payment.card_token, payment.payment_intent, payment.payment_intent_status_history,
  payment.card_decline to app_readonly;

-- (4) Webhooks carry our reference (the intent id) but no tenant. Their processing runs as SYSTEM
--     inside withTenant() for the intent's tenant, which it learns here: only the tenant id, nothing
--     else about the intent.
create function payment.payment_intent_tenant(p_intent_id uuid) returns uuid
language sql
stable
security definer
set search_path = ''
as $$ select tenant_id from payment.payment_intent where id = p_intent_id $$;
revoke all on function payment.payment_intent_tenant(uuid) from public, anon, authenticated;
grant execute on function payment.payment_intent_tenant(uuid) to app_user, app_platform;
