-- P4-01 · 07 §4 · 09 §8 · 10 §3 P-03 · CLAUDE.md rules 3, 4, 5, 15
-- (1) fx.fx_trade: one row per currency trade, REQUESTED before the provider is called (07 §0).
--     client_ref is our deterministic reference, unique, so one trade per reference. A platform
--     table (09 §8 has no tenant_id: trades may later be batched across tenants), so no tenant or
--     customer reads it.
-- (2) fx.fx_trade_allocation: which transfer a booked trade paid for, per tenant.
-- (3) The events that take a transfer to READY_FOR_FX reach the transfer steps queue, where the
--     consumer fx.book books it.

create table fx.fx_trade (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (length(provider) between 1 and 40),
  client_ref text not null unique check (length(client_ref) between 1 and 64),
  pair text not null check (pair ~ '^[A-Z]{3}/[A-Z]{3}$'),
  -- Expected cost while REQUESTED; what was actually paid once BOOKED.
  sell_minor bigint not null check (sell_minor > 0),
  sell_currency char(3) not null check (sell_currency ~ '^[A-Z]{3}$'),
  buy_minor bigint not null check (buy_minor > 0),
  buy_currency char(3) not null check (buy_currency ~ '^[A-Z]{3}$'),
  -- Executed rate Rx.
  rate numeric(24, 12) check (rate > 0),
  status text not null default 'REQUESTED'
    check (status in ('REQUESTED', 'BOOKED', 'SETTLED', 'FAILED')),
  provider_trade_id text check (length(provider_trade_id) between 1 and 200),
  value_date date,
  booked_at timestamptz,
  created_at timestamptz not null default now(),
  check (status not in ('BOOKED', 'SETTLED')
    or (rate is not null and provider_trade_id is not null and booked_at is not null))
);

-- Mirrors packages/core state-machines/fx-trade.ts; what was asked for never changes.
create function fx.trade_guard() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  if (new.id, new.provider, new.client_ref, new.pair, new.sell_currency, new.buy_minor,
      new.buy_currency, new.created_at) is distinct from
     (old.id, old.provider, old.client_ref, old.pair, old.sell_currency, old.buy_minor,
      old.buy_currency, old.created_at) then
    raise exception 'fx.fx_trade: what was asked for never changes' using errcode = '23514';
  end if;
  if (old.status || '>' || new.status) not in
     ('REQUESTED>BOOKED', 'REQUESTED>FAILED', 'BOOKED>SETTLED') then
    raise exception 'fx.fx_trade: % -> % is not a trade move', old.status, new.status
      using errcode = '23514';
  end if;
  return new;
end
$$;
revoke execute on function fx.trade_guard() from public, anon, authenticated;
create trigger trade_guard before update on fx.fx_trade
  for each row execute function fx.trade_guard();

create table fx.fx_trade_allocation (
  fx_trade_id uuid not null references fx.fx_trade (id),
  transfer_id uuid not null,
  tenant_id uuid not null,
  sell_minor bigint not null check (sell_minor > 0),
  buy_minor bigint not null check (buy_minor > 0),
  created_at timestamptz not null default now(),
  primary key (fx_trade_id, transfer_id),
  foreign key (transfer_id, tenant_id) references transfer.transfer (id, tenant_id)
);
create index fx_trade_allocation_transfer on fx.fx_trade_allocation (tenant_id, transfer_id);

alter table fx.fx_trade enable row level security;
alter table fx.fx_trade force row level security;
create policy platform_all on fx.fx_trade for all to app_platform using (true) with check (true);
create policy readonly_read on fx.fx_trade for select to app_readonly using (true);

select app.enable_tenant_rls('fx.fx_trade_allocation');
create policy no_customer_access on fx.fx_trade_allocation as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER')
  with check ((select app.actor_type()) is distinct from 'CUSTOMER');
create policy platform_all on fx.fx_trade_allocation for all to app_platform
  using (true) with check (true);
create policy readonly_read on fx.fx_trade_allocation for select to app_readonly using (true);

-- Only the worker writes. Never deleted.
grant select, insert on fx.fx_trade to app_platform;
grant update (status, provider_trade_id, rate, sell_minor, booked_at, value_date)
  on fx.fx_trade to app_platform;
grant select on fx.fx_trade to app_readonly;
grant select on fx.fx_trade_allocation to app_user, app_readonly;
grant select, insert on fx.fx_trade_allocation to app_platform;

insert into jobs.event_route (event_type, queue) values
  ('transfer.screening_clear', 'q_transfer_steps'),
  ('transfer.release', 'q_transfer_steps'),
  ('transfer.unfreeze', 'q_transfer_steps');
