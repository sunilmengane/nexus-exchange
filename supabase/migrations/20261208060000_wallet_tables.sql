-- P7-01, C9-01 · 09 §9 wallet · 10 §2 (CUSTOMER_WALLET), §5 · BR-WL-01, BR-WL-03 · CLAUDE.md rules 2, 4, 15
-- A customer's wallet in one currency (BR-WL-01: e-money account per customer per currency). The
-- wallet row is only the customer-facing handle: the money lives in its ledger account
-- (CUSTOMER_WALLET:{tenantId}:{customerId}:CCY), whose ledger.balance is the source of truth
-- (rule 2). Nothing here stores an amount.
-- Wallets are opened, never deleted; status changes (FROZEN, CLOSED: BR-WL-08) arrive with their
-- own story and state machine, so app roles get no UPDATE yet.

create table wallet.wallet (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  customer_id uuid not null,
  -- The enabled list (GBP, EUR: OQ-49) is checked in packages/core; here only the shape.
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  ledger_account_id uuid not null unique references ledger.account (id),
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'FROZEN', 'CLOSED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 0,
  unique (customer_id, currency),
  unique (id, tenant_id),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id)
);

comment on table wallet.wallet is
  'A customer''s wallet per currency (09 §9). Balances are read from its ledger account (rule 2).';

create trigger wallet_touch before update on wallet.wallet
  for each row execute function app.touch();

-- The ledger account must be this customer's CUSTOMER_WALLET in the same currency and tenant: a
-- wallet can never front someone else's money.
create function wallet.check_ledger_account() returns trigger
  language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select from ledger.account a
    where a.id = new.ledger_account_id
      and a.purpose = 'CUSTOMER_WALLET'
      and a.tenant_id = new.tenant_id
      and a.customer_id = new.customer_id
      and a.currency = new.currency
  ) then
    raise exception 'wallet ledger account must be the customer''s CUSTOMER_WALLET in %', new.currency
      using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function wallet.check_ledger_account() from public;

create trigger wallet_ledger_account before insert or update of ledger_account_id, tenant_id, customer_id, currency
  on wallet.wallet for each row execute function wallet.check_ledger_account();

-- RLS (rule 4): tenant isolation, and a customer sees and opens only their own wallets (09 §0.3).
select app.enable_tenant_rls('wallet.wallet');
create policy own_customer_only on wallet.wallet as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy platform_all on wallet.wallet for all to app_platform using (true) with check (true);
create policy readonly_read on wallet.wallet for select to app_readonly using (true);

grant select, insert on wallet.wallet to app_user;
grant select, insert, update on wallet.wallet to app_platform;
grant select on wallet.wallet to app_readonly;
