-- P3-03 · 10 P-02, P-05..P-07, §4 · 09 §10 ledger.hold · BR-WL-12 · BR-TR-16 · EC-CW-06 · ADR-022
-- CLAUDE.md rules 1-4, 15
-- Holds (reservations): part of a wallet or prefund balance set aside (held_minor) until a journal
-- captures it or it is released. Only accounts that may never go negative take holds (decision 1),
-- so balance_not_negative refuses a hold larger than what is available (INSUFFICIENT_FUNDS, NXL03).
-- Status: ACTIVE -> RELEASED | CAPTURED, both final (packages/core state-machines/ledger-hold.ts;
-- guarded below). No outbox event of its own (decision 2): the caller's transition carries it.
-- Capture is part of posting: the journal must reduce the held account by at least the hold
-- amount (decision 3, full capture only), and posted and held move in one balance update.
-- No expiry (decision 4, OQ in 21): owner flows release their holds.
-- Lock order everywhere: account FOR SHARE -> hold FOR UPDATE -> balance FOR UPDATE (by id).
-- Like the other ledger tables (ADR-022), tenant_id may be NULL (a platform hold with no tenant),
-- so the tenant policy is written out instead of app.enable_tenant_rls().

create table ledger.hold (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null,
  account_scope text not null,
  currency char(3) not null,
  -- The tenant the hold is for (a prefund hold for tenant T's transfer carries T); NULL = none.
  tenant_id uuid,
  -- Copied from the account for the customer policy.
  customer_id uuid,
  amount_minor bigint not null check (amount_minor > 0),
  idempotency_key text not null unique check (length(idempotency_key) <= 140),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  event_type text not null check (event_type ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  reference_type text not null check (reference_type ~ '^[a-z][a-z0-9_]{1,39}$'),
  reference_id text not null check (reference_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'RELEASED', 'CAPTURED')),
  created_at timestamptz not null default now(),
  created_by uuid,
  released_at timestamptz,
  captured_at timestamptz,
  captured_by_journal_id uuid references ledger.journal (id),
  foreign key (account_id, currency, account_scope) references ledger.account (id, currency, scope),
  check ((status = 'RELEASED') = (released_at is not null)),
  check ((status = 'CAPTURED') = (captured_at is not null and captured_by_journal_id is not null)),
  check (status <> 'ACTIVE' or (released_at is null and captured_at is null))
);
comment on table ledger.hold is
  'Reservations on wallets and prefunds (09 §10, 10 P-02/P-05). Written only by ledger hold functions and post_journal.';
create index hold_active_account on ledger.hold (account_id) where status = 'ACTIVE';
create index hold_tenant on ledger.hold (tenant_id) where tenant_id is not null;
create index hold_reference on ledger.hold (reference_type, reference_id);

-- Status guard (rule 3): only ACTIVE -> RELEASED | CAPTURED; nothing else ever changes; no delete.
create or replace function ledger.guard_hold() returns trigger
  language plpgsql set search_path = ''
  as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'ledger.hold rows cannot be deleted' using errcode = '42501';
  end if;
  if not (old.status = 'ACTIVE' and new.status in ('RELEASED', 'CAPTURED')) then
    raise exception 'ledger hold % -> % is not allowed', old.status, new.status using errcode = '42501';
  end if;
  if (new.id, new.account_id, new.account_scope, new.currency, new.tenant_id, new.customer_id,
      new.amount_minor, new.idempotency_key, new.request_hash, new.event_type, new.reference_type,
      new.reference_id, new.created_at, new.created_by)
     is distinct from
     (old.id, old.account_id, old.account_scope, old.currency, old.tenant_id, old.customer_id,
      old.amount_minor, old.idempotency_key, old.request_hash, old.event_type, old.reference_type,
      old.reference_id, old.created_at, old.created_by) then
    raise exception 'ledger.hold: only the status and its timestamps change' using errcode = '42501';
  end if;
  return new;
end
$$;
create trigger hold_guard before update or delete on ledger.hold
  for each row execute function ledger.guard_hold();
create trigger hold_no_truncate before truncate on ledger.hold
  for each statement execute function ledger.guard_immutable();

-- RLS like entries: a tenant sees holds on its own (tenant or customer) accounts; customers only
-- their own. Prefund holds (platform accounts) are platform work.
alter table ledger.hold enable row level security;
alter table ledger.hold force row level security;
create policy tenant_isolation on ledger.hold for all to app_user
  using (tenant_id = (select app.tenant_id()) and account_scope <> 'PLATFORM')
  with check (tenant_id = (select app.tenant_id()) and account_scope <> 'PLATFORM');
create policy own_customer_only on ledger.hold as restrictive for all to app_user
  using ((select app.actor_type()) is distinct from 'CUSTOMER' or customer_id = (select app.customer_id()));
grant select on ledger.hold to app_user;

-- Place a hold. Payload: { idempotencyKey, eventType, referenceType, referenceId, accountId,
-- amountMinor: "50300" }. Returns the hold id (the existing one on replay).
create or replace function ledger._place_hold(p_tenant uuid, p jsonb, p_platform boolean) returns uuid
  language plpgsql set search_path = ''
  as $$
declare
  v_key text := p ->> 'idempotencyKey';
  v_event text := p ->> 'eventType';
  v_ref_type text := p ->> 'referenceType';
  v_ref_id text := p ->> 'referenceId';
  v_amount bigint;
  v_hash text;
  v_id uuid;
  existing ledger.hold;
  a ledger.account;
  v_floor boolean;
begin
  if jsonb_typeof(p) is distinct from 'object' then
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
  if jsonb_typeof(p -> 'amountMinor') is distinct from 'string'
     or (p ->> 'amountMinor') !~ '^[1-9][0-9]{0,18}$'
     or (p ->> 'amountMinor')::numeric > 9223372036854775807 then
    raise exception 'LEDGER_REJECTED AMOUNT_NOT_POSITIVE' using errcode = 'NXL01';
  end if;
  v_amount := (p ->> 'amountMinor')::bigint;

  v_hash := encode(extensions.digest(jsonb_build_object(
      'tenantId', p_tenant, 'eventType', v_event, 'referenceType', v_ref_type,
      'referenceId', v_ref_id, 'accountId', p -> 'accountId', 'amountMinor', p -> 'amountMinor'
    )::text, 'sha256'), 'hex');
  select * into existing from ledger.hold where idempotency_key = v_key;
  if found then
    if existing.tenant_id is distinct from p_tenant or existing.request_hash <> v_hash then
      raise exception 'IDEMPOTENCY_KEY_REUSED' using errcode = 'NXL02';
    end if;
    -- A replay is answered only to a caller who may act on that hold (review of #87).
    if existing.account_scope = 'PLATFORM' and not p_platform then
      raise exception 'LEDGER_REJECTED HOLD_NOT_ALLOWED' using errcode = 'NXL01';
    end if;
    if app.actor_type() = 'CUSTOMER' and existing.customer_id is distinct from app.customer_id() then
      raise exception 'LEDGER_REJECTED ACCOUNT_OTHER_CUSTOMER' using errcode = 'NXL01';
    end if;
    return existing.id;
  end if;

  begin
    select * into a from ledger.account where id = (p ->> 'accountId')::uuid for share;
  exception when invalid_text_representation then
    a := null;
  end;
  if a.id is null then
    raise exception 'LEDGER_REJECTED UNKNOWN_ACCOUNT' using errcode = 'NXL01';
  end if;
  select t.no_negative into v_floor from ledger.account_template t where t.template = a.purpose;
  -- Tenants hold only their own wallets; prefund (platform) holds are platform work.
  if not coalesce(v_floor, false) or (a.scope = 'PLATFORM' and not p_platform) then
    raise exception 'LEDGER_REJECTED HOLD_NOT_ALLOWED' using errcode = 'NXL01';
  end if;
  if a.status <> 'ACTIVE' then
    raise exception 'LEDGER_REJECTED ACCOUNT_NOT_ACTIVE' using errcode = 'NXL01';
  end if;
  if a.scope <> 'PLATFORM' and (p_tenant is null or a.tenant_id <> p_tenant) then
    raise exception 'LEDGER_REJECTED ACCOUNT_OTHER_TENANT' using errcode = 'NXL01';
  end if;
  if a.scope = 'CUSTOMER' and app.actor_type() = 'CUSTOMER'
     and a.customer_id is distinct from app.customer_id() then
    raise exception 'LEDGER_REJECTED ACCOUNT_OTHER_CUSTOMER' using errcode = 'NXL01';
  end if;

  insert into ledger.hold (account_id, account_scope, currency, tenant_id, customer_id, amount_minor,
                           idempotency_key, request_hash, event_type, reference_type, reference_id,
                           created_by)
  values (a.id, a.scope, a.currency, p_tenant, a.customer_id, v_amount, v_key, v_hash, v_event,
          v_ref_type, v_ref_id, app.actor_id())
  on conflict (idempotency_key) do nothing
  returning id into v_id;
  if v_id is null then
    -- A concurrent request with the same key committed first.
    select * into existing from ledger.hold where idempotency_key = v_key;
    if existing.tenant_id is distinct from p_tenant or existing.request_hash <> v_hash then
      raise exception 'IDEMPOTENCY_KEY_REUSED' using errcode = 'NXL02';
    end if;
    -- A replay is answered only to a caller who may act on that hold (review of #87).
    if existing.account_scope = 'PLATFORM' and not p_platform then
      raise exception 'LEDGER_REJECTED HOLD_NOT_ALLOWED' using errcode = 'NXL01';
    end if;
    if app.actor_type() = 'CUSTOMER' and existing.customer_id is distinct from app.customer_id() then
      raise exception 'LEDGER_REJECTED ACCOUNT_OTHER_CUSTOMER' using errcode = 'NXL01';
    end if;
    return existing.id;
  end if;

  perform 1 from ledger.balance b where b.account_id = a.id for update;
  begin
    update ledger.balance set held_minor = held_minor + v_amount, version = version + 1,
                              updated_at = now()
    where account_id = a.id;
  exception when check_violation or numeric_value_out_of_range then
    raise exception 'INSUFFICIENT_FUNDS' using errcode = 'NXL03';
  end;
  return v_id;
end
$$;

-- Both entry points return the hold and its status: a replay of a hold since released or captured
-- says so instead of looking like a fresh reservation (review of #87).
create or replace function ledger.place_hold(p jsonb) returns table (id uuid, status text)
  language plpgsql security definer set search_path = ''
  as $$
declare
  v_id uuid;
begin
  if app.tenant_id() is null then
    raise exception 'ledger.place_hold needs a tenant context' using errcode = '42501';
  end if;
  if p ? 'tenantId' then
    raise exception 'LEDGER_REJECTED BAD_PAYLOAD tenantId comes from the context' using errcode = 'NXL01';
  end if;
  v_id := ledger._place_hold(app.tenant_id(), p, false);
  return query select h.id, h.status from ledger.hold h where h.id = v_id;
end
$$;

create or replace function ledger.place_platform_hold(p jsonb) returns table (id uuid, status text)
  language plpgsql security definer set search_path = ''
  as $$
declare
  v_tenant uuid;
  v_id uuid;
begin
  begin
    v_tenant := (p ->> 'tenantId')::uuid;
  exception when invalid_text_representation then
    raise exception 'LEDGER_REJECTED BAD_TENANT_ID' using errcode = 'NXL01';
  end;
  v_id := ledger._place_hold(v_tenant, p - 'tenantId', true);
  return query select h.id, h.status from ledger.hold h where h.id = v_id;
end
$$;

-- Release a hold (P-07, EC-CW-06). Releasing a released hold is a no-op; a captured one is refused.
-- A hold the caller may not act on reads as unknown (nothing about other tenants is revealed).
create or replace function ledger._release_hold(p_tenant uuid, p_hold uuid, p_platform boolean)
  returns void
  language plpgsql set search_path = ''
  as $$
declare
  h ledger.hold;
begin
  select * into h from ledger.hold where id = p_hold for update;
  if h.id is null
     or (not p_platform and (h.tenant_id is distinct from p_tenant or h.account_scope = 'PLATFORM'))
     or (app.actor_type() = 'CUSTOMER' and h.customer_id is distinct from app.customer_id()) then
    raise exception 'LEDGER_REJECTED UNKNOWN_HOLD' using errcode = 'NXL01';
  end if;
  if h.status = 'RELEASED' then
    return;
  end if;
  if h.status <> 'ACTIVE' then
    raise exception 'LEDGER_REJECTED HOLD_NOT_ACTIVE' using errcode = 'NXL01';
  end if;
  update ledger.hold set status = 'RELEASED', released_at = now() where id = h.id;
  perform 1 from ledger.balance b where b.account_id = h.account_id for update;
  update ledger.balance set held_minor = held_minor - h.amount_minor, version = version + 1,
                            updated_at = now()
  where account_id = h.account_id;
end
$$;

create or replace function ledger.release_hold(p_hold uuid) returns void
  language plpgsql security definer set search_path = ''
  as $$
begin
  if app.tenant_id() is null then
    raise exception 'ledger.release_hold needs a tenant context' using errcode = '42501';
  end if;
  perform ledger._release_hold(app.tenant_id(), p_hold, false);
end
$$;

create or replace function ledger.release_platform_hold(p_hold uuid) returns void
  language plpgsql security definer set search_path = ''
  as $$
begin
  perform ledger._release_hold(null, p_hold, true);
end
$$;

-- Capture (part of posting): lock the holds, check them, and mark them CAPTURED by the journal.
-- The balances' held_minor drops in _apply_balances, in the same update as posted_minor.
create or replace function ledger._capture_holds(p_journal uuid, p_tenant uuid, p_holds uuid[])
  returns void
  language plpgsql set search_path = ''
  as $$
declare
  h ledger.hold;
  n int := 0;
begin
  for h in select * from ledger.hold where id = any(p_holds) order by id for update loop
    -- Prefund (platform) holds are captured on the platform pool only, as they are released
    -- (review of #87): the tenant entry point always runs with a tenant context, the platform
    -- pool never does.
    if h.tenant_id is distinct from p_tenant
       or (h.account_scope = 'PLATFORM' and app.tenant_id() is not null)
       or (app.actor_type() = 'CUSTOMER' and h.customer_id is distinct from app.customer_id()) then
      raise exception 'LEDGER_REJECTED UNKNOWN_HOLD' using errcode = 'NXL01';
    end if;
    if h.status <> 'ACTIVE' then
      raise exception 'LEDGER_REJECTED HOLD_NOT_ACTIVE' using errcode = 'NXL01';
    end if;
    n := n + 1;
  end loop;
  if n <> cardinality(p_holds) then
    raise exception 'LEDGER_REJECTED UNKNOWN_HOLD' using errcode = 'NXL01';
  end if;

  -- Full capture (decision 3): on each held account, the journal's net reduction (lines against
  -- the normal side) is at least the sum of the holds captured on it.
  if exists (
    select from (
      select h2.account_id, sum(h2.amount_minor) as held
      from ledger.hold h2 where h2.id = any(p_holds) group by h2.account_id
    ) hs
    join ledger.account a on a.id = hs.account_id
    where coalesce((select sum(case when e.side <> a.normal_side then e.amount_minor else -e.amount_minor end)
                    from ledger.entry e where e.journal_id = p_journal and e.account_id = hs.account_id), 0)
          < hs.held
  ) then
    raise exception 'LEDGER_REJECTED HOLD_CAPTURE_MISMATCH' using errcode = 'NXL01';
  end if;

  update ledger.hold set status = 'CAPTURED', captured_at = now(), captured_by_journal_id = p_journal
  where id = any(p_holds);
end
$$;

-- Balances now also release captured holds' held_minor, in the same update (so a wallet spent
-- down to zero by its own hold never trips the floor). Replaces the one-argument version.
create or replace function ledger._apply_balances(p_journal uuid, p_captured uuid[]) returns void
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
    set posted_minor = b.posted_minor + d.delta,
        held_minor = b.held_minor - coalesce(hs.held, 0),
        version = b.version + 1, updated_at = now()
    from (
      select e.account_id,
             sum(case when e.side = b2.normal_side then e.amount_minor else -e.amount_minor end) as delta
      from ledger.entry e join ledger.balance b2 on b2.account_id = e.account_id
      where e.journal_id = p_journal
      group by e.account_id
    ) d
    left join (
      select h.account_id, sum(h.amount_minor) as held
      from ledger.hold h where h.id = any(p_captured) group by h.account_id
    ) hs on hs.account_id = d.account_id
    where b.account_id = d.account_id;
    get diagnostics updated = row_count;
  exception when check_violation or numeric_value_out_of_range then
    raise exception 'INSUFFICIENT_FUNDS' using errcode = 'NXL03';
  end;
  if updated <> (select count(distinct e.account_id) from ledger.entry e where e.journal_id = p_journal) then
    raise exception 'ledger: balance row missing for an account of journal %', p_journal
      using errcode = 'XX000';
  end if;
end
$$;

-- Posting: optional captureHoldIds (uuid array) in the payload; part of the request hash only when
-- present, so journals posted before this migration still replay with the same hash.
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
  v_capture uuid[];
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
  -- P3-03: holds this journal captures (uuid array, not empty, no duplicates).
  if p ? 'captureHoldIds' then
    begin
      if jsonb_typeof(p -> 'captureHoldIds') <> 'array' or jsonb_array_length(p -> 'captureHoldIds') = 0 then
        raise exception using errcode = '22P02';
      end if;
      select array_agg(x::uuid) into v_capture from jsonb_array_elements_text(p -> 'captureHoldIds') x;
      if cardinality(v_capture) <> (select count(distinct u) from unnest(v_capture) u) then
        raise exception using errcode = '22P02';
      end if;
    exception when invalid_text_representation then
      raise exception 'LEDGER_REJECTED BAD_CAPTURE' using errcode = 'NXL01';
    end;
  end if;

  v_hash := encode(extensions.digest((jsonb_build_object(
      'tenantId', p_tenant, 'eventType', v_event, 'referenceType', v_ref_type,
      'referenceId', v_ref_id, 'description', p -> 'description', 'valueDate', p -> 'valueDate',
      'reversalOf', p -> 'reversalOf', 'lines', p -> 'lines')
    || case when p ? 'captureHoldIds' then jsonb_build_object('captureHoldIds', p -> 'captureHoldIds')
            else '{}'::jsonb end)::text, 'sha256'), 'hex');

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

  -- P3-03: captured holds are checked and marked, then balances move (posted and held together).
  if v_capture is not null then
    perform ledger._capture_holds(v_id, p_tenant, v_capture);
  end if;
  -- P3-02: balances move in the same transaction, under row locks (10 §1.5, §4).
  perform ledger._apply_balances(v_id, coalesce(v_capture, '{}'::uuid[]));
  return v_id;
end
$$;

drop function ledger._apply_balances(uuid);

comment on function ledger.place_hold(jsonb) is 'Places a hold on a wallet of the current tenant (P3-03). app_user.';
comment on function ledger.place_platform_hold(jsonb) is 'Places a hold on any wallet or prefund (P3-03). app_platform.';
comment on function ledger.release_hold(uuid) is 'Releases a hold of the current tenant (P3-03). app_user.';
comment on function ledger.release_platform_hold(uuid) is 'Releases any hold (P3-03). app_platform.';

revoke execute on function
  ledger.guard_hold(), ledger._place_hold(uuid, jsonb, boolean), ledger.place_hold(jsonb),
  ledger.place_platform_hold(jsonb), ledger._release_hold(uuid, uuid, boolean),
  ledger.release_hold(uuid), ledger.release_platform_hold(uuid),
  ledger._capture_holds(uuid, uuid, uuid[]), ledger._apply_balances(uuid, uuid[]),
  ledger._post_journal(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function ledger.place_hold(jsonb), ledger.release_hold(uuid) to app_user;
grant execute on function ledger.place_platform_hold(jsonb), ledger.release_platform_hold(uuid)
  to app_platform;
