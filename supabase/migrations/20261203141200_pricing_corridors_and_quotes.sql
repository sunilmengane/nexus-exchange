-- P5-02 · 09 §1 (tenancy.tenant_corridor), §6 (pricing) · 06 §2 (BR-FX-01..10, BR-QT-01..06) ·
-- 07 §14 · CLAUDE.md rules 1, 4, 10, 15
-- What a quote is priced from, and the quotes themselves:
--   corridor             the platform's corridors (reference data: every app role reads, platform writes);
--   tenant_corridor      which corridors a tenant offers, with its own min/max (tenancy module);
--   base_pricing         the Client's margin, tenant margin floor/cap and fee bands per corridor, with
--                        an optional per-tenant override (tenant_id set); changes go through the
--                        maker-checker in P5-03, so app_user only reads;
--   tenant_pricing       the tenant's own margin and optional fee add-on;
--   rate_source_config   rate safety per pair (BR-FX-07..10);
--   quote                the immutable snapshot of every price shown (BR-QT-03); only its status moves.
-- Rate ticks, corridor pauses and promos arrive with P5-01, the breaker and P5-04.

create table pricing.corridor (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z]{2}-[A-Z]{3}_[A-Z]{2}-[A-Z]{3}_[A-Z_]+$'),
  source_country char(2) not null check (source_country ~ '^[A-Z]{2}$'),
  source_currency char(3) not null check (source_currency ~ '^[A-Z]{3}$'),
  dest_country char(2) not null check (dest_country ~ '^[A-Z]{2}$'),
  dest_currency char(3) not null check (dest_currency ~ '^[A-Z]{3}$'),
  payout_method text not null check (payout_method in ('BANK', 'MOBILE_MONEY', 'WALLET', 'CASH')),
  direction text not null default 'OUTBOUND' check (direction in ('OUTBOUND', 'INBOUND')),
  status text not null default 'DISABLED' check (status in ('ACTIVE', 'DISABLED')),
  recipient_schema jsonb not null default '{}'::jsonb,
  purpose_list jsonb not null default '[]'::jsonb,
  -- BR-FX-05, in the source currency's minor units.
  min_minor bigint not null check (min_minor > 0),
  max_minor bigint not null,
  partner_routing jsonb not null default '{}'::jsonb,
  -- {"text": "…", "latestMinutes": n}: the delivery estimate a quote shows.
  delivery_rules jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (max_minor >= min_minor),
  unique (source_currency, dest_currency, payout_method, direction)
);
create trigger corridor_touch before update on pricing.corridor
  for each row execute function app.touch();

create table tenancy.tenant_corridor (
  tenant_id uuid not null references tenancy.tenant (id),
  corridor_id uuid not null references pricing.corridor (id),
  enabled boolean not null default false,
  -- A tenant may narrow the corridor's range, never widen it (checked when quoting).
  min_minor bigint check (min_minor > 0),
  max_minor bigint check (max_minor > 0),
  delivery_text_override text check (length(delivery_text_override) between 1 and 120),
  primary key (tenant_id, corridor_id)
);

create table pricing.base_pricing (
  id uuid primary key default gen_random_uuid(),
  corridor_id uuid not null references pricing.corridor (id),
  -- null: the Client's pricing for every tenant; set: an override for one tenant.
  tenant_id uuid references tenancy.tenant (id),
  version int not null check (version >= 1),
  -- 07 §14.
  status text not null check (status in ('PROPOSED', 'APPROVED', 'ACTIVE', 'SUPERSEDED', 'REJECTED', 'WITHDRAWN')),
  effective_from timestamptz not null,
  client_margin_bps int not null check (client_margin_bps between 0 and 10000),
  tenant_margin_floor_bps int not null check (tenant_margin_floor_bps between 0 and 10000),
  tenant_margin_cap_bps int not null check (tenant_margin_cap_bps between 0 and 10000),
  -- {"capMinor": "…"}; null: no tenant fee add-on on this corridor.
  tenant_fee_cap jsonb,
  -- [{bandFromMinor, bandToMinor, payInMethod, customerType, fixedMinor, pctBps, minMinor, maxMinor,
  --   costRecoveryMinor}] (amounts as strings, rule 1).
  fee_schedule jsonb not null check (jsonb_typeof(fee_schedule) = 'array'),
  -- {"default": 15, "CARD": 10}: minutes, at most 30 (BR-QT-02).
  lock_minutes jsonb not null default '{}'::jsonb,
  proposed_by uuid,
  approved_by uuid,
  created_at timestamptz not null default now(),
  check (tenant_margin_floor_bps <= tenant_margin_cap_bps),
  check (approved_by is null or approved_by is distinct from proposed_by),
  unique nulls not distinct (corridor_id, tenant_id, version)
);
create index base_pricing_live on pricing.base_pricing (corridor_id, tenant_id, effective_from desc)
  where status = 'ACTIVE';

create table pricing.tenant_pricing (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenancy.tenant (id),
  corridor_id uuid not null references pricing.corridor (id),
  version int not null check (version >= 1),
  tenant_margin_bps int not null check (tenant_margin_bps between 0 and 10000),
  -- {"fixedMinor": "…", "pctBps": n}; null: no add-on (BR-FX-02 default 0).
  tenant_fee jsonb,
  effective_from timestamptz not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (tenant_id, corridor_id, version)
);

create table pricing.rate_source_config (
  pair text primary key check (pair ~ '^[A-Z]{3}/[A-Z]{3}$'),
  primary_provider text not null,
  secondary_provider text,
  display_feed text,
  stale_after_s int not null check (stale_after_s > 0),
  sanity_band_bps int not null check (sanity_band_bps between 0 and 10000),
  breaker_bps int not null check (breaker_bps > 0),
  breaker_window_s int not null check (breaker_window_s > 0),
  exposure_cap_minor bigint not null check (exposure_cap_minor > 0)
);

create table pricing.quote (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  customer_id uuid not null,
  corridor_id uuid not null references pricing.corridor (id),
  type text not null check (type in ('INDICATIVE', 'LOCKED')),
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'USED', 'EXPIRED')),
  send_minor bigint not null check (send_minor > 0),
  send_currency char(3) not null check (send_currency ~ '^[A-Z]{3}$'),
  receive_minor bigint not null check (receive_minor >= 0),
  receive_currency char(3) not null check (receive_currency ~ '^[A-Z]{3}$'),
  mode text not null check (mode in ('SEND', 'RECEIVE')),
  pay_in_method text,
  mid_rate numeric(24, 12) check (mid_rate > 0),
  provider_rate numeric(24, 12) not null check (provider_rate > 0),
  customer_rate numeric(24, 12) not null check (customer_rate > 0),
  client_margin_bps int not null check (client_margin_bps >= 0),
  tenant_margin_bps int not null check (tenant_margin_bps >= 0),
  mid_stale boolean not null,
  client_fee_minor bigint not null check (client_fee_minor >= 0),
  cost_recovery_minor bigint not null check (cost_recovery_minor between 0 and client_fee_minor),
  tenant_fee_minor bigint not null check (tenant_fee_minor >= 0),
  promo_id uuid,
  promo_discount_minor bigint not null default 0 check (promo_discount_minor >= 0),
  fee_minor bigint not null check (fee_minor >= 0),
  total_minor bigint not null,
  tenant_fx_revenue_minor bigint not null,
  client_fx_revenue_minor bigint not null,
  client_fee_share_minor bigint not null,
  base_pricing_id uuid not null references pricing.base_pricing (id),
  tenant_pricing_id uuid references pricing.tenant_pricing (id),
  locked_at timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (id, tenant_id),
  check (total_minor = send_minor + fee_minor),
  check (fee_minor = client_fee_minor + tenant_fee_minor - promo_discount_minor),
  check (mid_stale = (mid_rate is null)),
  check ((type = 'LOCKED') = (locked_at is not null)),
  check (expires_at > created_at),
  foreign key (customer_id, tenant_id) references customer.customer (id, tenant_id)
);
create index quote_customer on pricing.quote (tenant_id, customer_id, created_at desc);

-- BR-QT-03/04: a quote never changes; only its status moves, ACTIVE -> USED or EXPIRED.
create function pricing.quote_guard() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  if (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception 'pricing.quote: a quote snapshot never changes (BR-QT-03)' using errcode = '23514';
  end if;
  if not (old.status = 'ACTIVE' and new.status in ('USED', 'EXPIRED')) then
    raise exception 'pricing.quote: % -> % is not a quote move', old.status, new.status
      using errcode = '23514';
  end if;
  return new;
end
$$;
revoke execute on function pricing.quote_guard() from public, anon, authenticated;
create trigger quote_guard before update on pricing.quote
  for each row execute function pricing.quote_guard();

-- RLS (rule 4). Reference data: every app role reads, only the platform writes.
alter table pricing.corridor enable row level security;
alter table pricing.corridor force row level security;
create policy everyone_reads on pricing.corridor for select
  to app_user, app_platform, app_readonly using (true);
create policy platform_writes on pricing.corridor for all to app_platform using (true) with check (true);

alter table pricing.rate_source_config enable row level security;
alter table pricing.rate_source_config force row level security;
create policy everyone_reads on pricing.rate_source_config for select
  to app_user, app_platform, app_readonly using (true);
create policy platform_writes on pricing.rate_source_config for all to app_platform
  using (true) with check (true);

-- The Client's pricing for everyone, and only the caller's own tenant override.
alter table pricing.base_pricing enable row level security;
alter table pricing.base_pricing force row level security;
create policy tenant_or_global on pricing.base_pricing for select to app_user
  using (tenant_id is null or tenant_id = (select app.tenant_id()));
create policy platform_all on pricing.base_pricing for all to app_platform using (true) with check (true);
create policy readonly_read on pricing.base_pricing for select to app_readonly using (true);

select app.enable_tenant_rls('tenancy.tenant_corridor');
select app.enable_tenant_rls('pricing.tenant_pricing');
select app.enable_tenant_rls('pricing.quote');
create policy own_customer_only on pricing.quote as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()))
  with check ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
create policy platform_all on tenancy.tenant_corridor for all to app_platform using (true) with check (true);
create policy platform_all on pricing.tenant_pricing for all to app_platform using (true) with check (true);
create policy platform_all on pricing.quote for all to app_platform using (true) with check (true);
create policy readonly_read on tenancy.tenant_corridor for select to app_readonly using (true);
create policy readonly_read on pricing.tenant_pricing for select to app_readonly using (true);
create policy readonly_read on pricing.quote for select to app_readonly using (true);

-- Pricing changes arrive through the maker-checker (P5-03), so app_user only reads them. Quotes are
-- insert-only apart from their status, and never deleted.
grant select on pricing.corridor, pricing.rate_source_config, pricing.base_pricing,
  pricing.tenant_pricing, tenancy.tenant_corridor to app_user, app_readonly;
grant select, insert, update on pricing.corridor, pricing.rate_source_config, pricing.base_pricing,
  pricing.tenant_pricing, tenancy.tenant_corridor to app_platform;
grant select, insert on pricing.quote to app_user, app_platform;
grant update (status) on pricing.quote to app_user, app_platform;
grant select on pricing.quote to app_readonly;
