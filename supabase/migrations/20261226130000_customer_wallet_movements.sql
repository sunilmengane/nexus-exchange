-- C9-05, C12-01 · 10 §5 (customer wallet statement = entries on CUSTOMER_WALLET_{C}_*) · rules 2, 4, 12, 13
-- Read-only doors for a customer's own wallet movements: the statement window, the position (opening
-- and closing balance) at an instant, and the activity list newest first. They answer only a customer
-- session (app.actor_type() = CUSTOMER, with a customer id) and only for that customer's
-- CUSTOMER_WALLET accounts in the session tenant. Only the wallet line of each journal is returned,
-- never its other lines. No table or policy changes.

-- The customer's own CUSTOMER_WALLET account in a currency, or a refusal for any other session.
create or replace function ledger._own_wallet_account(p_currency text)
  returns uuid
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  v_tenant uuid := app.tenant_id();
  v_customer uuid := app.customer_id();
  v_account uuid;
begin
  if v_tenant is null or v_customer is null or app.actor_type() is distinct from 'CUSTOMER' then
    raise exception 'only a customer may read their own wallet movements' using errcode = '42501';
  end if;
  select a.id into v_account from ledger.account a
  where a.purpose = 'CUSTOMER_WALLET' and a.scope = 'CUSTOMER'
    and a.tenant_id = v_tenant and a.customer_id = v_customer and a.currency = p_currency;
  return v_account; -- null: never used, so nothing moved
end
$$;

-- Movements in [p_from, p_to), oldest first; at most 32 days (a London month is up to 31 days + 1 h).
create or replace function ledger.customer_account_movements(
  p_currency text, p_from timestamptz, p_to timestamptz
) returns table (
  entry_id uuid, posted_at timestamptz, journal_id uuid, event_type text, reference_type text,
  reference_id text, side text, amount_minor bigint
)
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  v_account uuid := ledger._own_wallet_account(p_currency);
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > interval '32 days' then
    raise exception 'a statement window is at most 32 days' using errcode = '22023';
  end if;
  return query
    select e.id, j.posted_at, j.id, j.event_type, j.reference_type, j.reference_id, e.side, e.amount_minor
    from ledger.entry e
    join ledger.journal j on j.id = e.journal_id
    where e.account_id = v_account and j.posted_at >= p_from and j.posted_at < p_to
    order by j.posted_at, e.id;
end
$$;

-- Credits less debits on the customer's wallet for everything posted before p_at (the opening
-- balance of a window that starts at p_at, or the closing balance of one that ends there).
create or replace function ledger.customer_account_position(p_currency text, p_at timestamptz)
  returns bigint
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  v_account uuid := ledger._own_wallet_account(p_currency);
begin
  return (
    select coalesce(sum(case when e.side = 'CREDIT' then e.amount_minor else -e.amount_minor end), 0)::bigint
    from ledger.entry e
    join ledger.journal j on j.id = e.journal_id
    where e.account_id = v_account and j.posted_at < p_at
  );
end
$$;

-- Activity, newest first, keyset-paged: the page after (p_before_at, p_before_entry), at most 201 rows.
create or replace function ledger.customer_account_activity(
  p_currency text, p_before_at timestamptz, p_before_entry uuid, p_limit int
) returns table (
  entry_id uuid, posted_at timestamptz, journal_id uuid, event_type text, reference_type text,
  reference_id text, side text, amount_minor bigint
)
  language plpgsql stable security definer set search_path = ''
  as $$
declare
  v_account uuid := ledger._own_wallet_account(p_currency);
begin
  return query
    select e.id, j.posted_at, j.id, j.event_type, j.reference_type, j.reference_id, e.side, e.amount_minor
    from ledger.entry e
    join ledger.journal j on j.id = e.journal_id
    where e.account_id = v_account
      and (p_before_at is null or (j.posted_at, e.id) < (p_before_at, p_before_entry))
    order by j.posted_at desc, e.id desc
    limit least(greatest(coalesce(p_limit, 50), 1), 201);
end
$$;

comment on function ledger.customer_account_movements(text, timestamptz, timestamptz) is
  'A customer''s own wallet lines in a window of at most 32 days (C9-05, C12-01, 10 §5). Customer sessions only.';
comment on function ledger.customer_account_position(text, timestamptz) is
  'A customer''s own wallet balance from the entries posted before an instant (C9-05, 10 §5). Customer sessions only.';
comment on function ledger.customer_account_activity(text, timestamptz, uuid, int) is
  'A customer''s own wallet lines, newest first, keyset-paged (C9-05, W05). Customer sessions only.';

revoke execute on function ledger._own_wallet_account(text),
  ledger.customer_account_movements(text, timestamptz, timestamptz),
  ledger.customer_account_position(text, timestamptz),
  ledger.customer_account_activity(text, timestamptz, uuid, int)
  from public, anon, authenticated;
grant execute on function ledger.customer_account_movements(text, timestamptz, timestamptz),
  ledger.customer_account_position(text, timestamptz),
  ledger.customer_account_activity(text, timestamptz, uuid, int)
  to app_user;
