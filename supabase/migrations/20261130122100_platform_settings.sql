-- P21-01 · 25 (catalogue, BR-ST-01..08) · 09 §17 · CLAUDE.md rule 10 ("settings over code")
-- Restored: first merged as 20261130054134 in #73, removed from main by the squash of #76 (stale base);
-- re-added unchanged with a timestamp after main's latest migration. No environment had applied it.
-- The platform settings registry: every limit, switch and default the code reads, with its type,
-- change control (risk) and guard rails. Seeded from 25 §2 (63 settings, labels and notes as there).
-- Values are typed jsonb, checked against the declared type, options and min/max on every write:
--   bool -> true/false · text -> "string" · int, minutes, bps, percent, years -> integer
--   enum -> "OPTION" (one of options) · money -> {"amount":"<minor units>","currency":"GBP"}
-- Reading and changing settings is platform work (platform-settings module, app_platform role, OQ-63);
-- tenant code asks that module and never reads these tables. Changes through the approval flow
-- (setting_change, two people for TWO_PERSON) arrive with S14-08 / P21-03.

create function platform.setting_value_ok(
  p_type text, p_value jsonb, p_min numeric, p_max numeric, p_options jsonb
) returns boolean
language sql immutable
set search_path = ''
as $$
  -- Each branch checks the JSON type before it casts, so a wrong type is a check failure (23514),
  -- never a cast error. Whole numbers stay within JS safe integers (the API reads them as numbers).
  select coalesce(
    case
      when p_type = 'bool' then jsonb_typeof(p_value) = 'boolean'
      when p_type = 'text' then jsonb_typeof(p_value) = 'string'
                                and length(p_value #>> '{}') between 1 and 500
      when p_type = 'enum' then jsonb_typeof(p_value) = 'string'
                                and p_options is not null and p_options @> jsonb_build_array(p_value)
      when p_type = 'money' then
        case when jsonb_typeof(p_value) = 'object'
                  and (select array_agg(k order by k) from jsonb_object_keys(p_value) k)
                      = array['amount', 'currency']
                  and jsonb_typeof(p_value -> 'amount') = 'string'
                  and (p_value ->> 'amount') ~ '^(0|[1-9][0-9]{0,17})$'
                  and (p_value ->> 'currency') ~ '^[A-Z]{3}$'
             then (p_min is null or (p_value ->> 'amount')::numeric >= p_min)
                  and (p_max is null or (p_value ->> 'amount')::numeric <= p_max)
             else false
        end
      when p_type in ('int', 'minutes', 'bps', 'percent', 'years') then
        case when jsonb_typeof(p_value) = 'number'
             then (p_value #>> '{}')::numeric = trunc((p_value #>> '{}')::numeric)
                  and (p_value #>> '{}')::numeric between -9007199254740991 and 9007199254740991
                  and (p_min is null or (p_value #>> '{}')::numeric >= p_min)
                  and (p_max is null or (p_value #>> '{}')::numeric <= p_max)
                  and (p_options is null or p_options @> jsonb_build_array(p_value))
             else false
        end
      else false
    end,
    false);
$$;

create table platform.setting (
  key text primary key check (key ~ '^[a-z]+\.[a-z0-9_]+$'),
  category text not null
    check (category in ('platform', 'modules', 'payin', 'payout', 'kyc', 'limits', 'security',
                        'notify', 'comp', 'integ')),
  label text not null check (length(label) between 1 and 120),
  description text,
  type text not null
    check (type in ('bool', 'text', 'enum', 'money', 'int', 'minutes', 'bps', 'percent', 'years')),
  value jsonb not null,
  default_value jsonb not null,
  risk text not null check (risk in ('INSTANT', 'CONFIRM', 'TWO_PERSON', 'LOCKED', 'PLANNED')),
  scope_text text not null,
  -- CLAUDE.md rule 10 / 25 §1a: who decides this setting's value, by category (decided 30 Nov 2026).
  owner text not null
    check (owner in ('MLRO', 'TECH_LEAD', 'CLIENT_PRODUCT_FINANCE', 'CLIENT_PRODUCT_OPS')),
  min_value numeric,
  max_value numeric check (max_value is null or min_value is null or max_value >= min_value),
  options jsonb
    check (options is null or (jsonb_typeof(options) = 'array' and jsonb_array_length(options) > 0)),
  -- Why a LOCKED setting cannot change (e.g. "Required by law").
  locked_reason text,
  -- BR-ST-01: a platform Off here overrides a tenant's own switch.
  overrides_tenant boolean not null default false,
  -- BR-ST-07: the value needs MLRO/Client confirmation before go-live (OQ-27, OQ-45).
  placeholder boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (category = split_part(key, '.', 1)),
  check (owner = case
    when category in ('comp', 'kyc') then 'MLRO'
    when category = 'security' then 'TECH_LEAD'
    when category in ('limits', 'payin', 'payout') then 'CLIENT_PRODUCT_FINANCE'
    else 'CLIENT_PRODUCT_OPS' end),
  check (platform.setting_value_ok(type, value, min_value, max_value, options)),
  check (platform.setting_value_ok(type, default_value, min_value, max_value, options)),
  -- A money setting keeps the currency it was defined in (a GBP limit never becomes NGN).
  check (type <> 'money' or value ->> 'currency' = default_value ->> 'currency')
);

comment on table platform.setting is
  'Platform settings registry (25, S14). Typed values; read through the platform-settings module.';

-- BR-ST-02: LOCKED settings never change at run time (a code change + compliance sign-off, i.e. a
-- migration run as the owner, is the only way).
create function platform.setting_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.risk = 'LOCKED' and current_user <> 'postgres' then
    raise exception 'setting % is locked: %', old.key, old.locked_reason using errcode = '42501';
  end if;
  -- BR-ST-02: a PLANNED setting is shown but disabled until the feature is built (a migration).
  if old.risk = 'PLANNED' and current_user <> 'postgres' then
    raise exception 'setting % is planned and cannot change yet', old.key using errcode = '42501';
  end if;
  if new.key <> old.key or new.type <> old.type or new.owner <> old.owner then
    raise exception 'a setting key, type or owner cannot change' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger setting_guard before update on platform.setting
  for each row execute function platform.setting_guard();

-- 09 §17: proposed changes and their approval (BR-ST-02). Used from S14-08 / P21-03 on.
create table platform.setting_change (
  id uuid primary key default gen_random_uuid(),
  key text not null references platform.setting (key),
  from_value jsonb not null,
  to_value jsonb not null,
  reason text not null check (length(reason) between 1 and 1000),
  proposed_by uuid not null,
  proposed_at timestamptz not null default now(),
  scheduled_for timestamptz,
  status text not null default 'PENDING_APPROVAL'
    check (status in ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'APPLIED')),
  approved_by uuid,
  approved_at timestamptz,
  -- Self-approval is impossible (CLAUDE.md rule 10).
  check (approved_by is null or approved_by <> proposed_by),
  -- An approved or applied change always names its approver and when they approved it.
  check (status not in ('APPROVED', 'APPLIED') or (approved_by is not null and approved_at is not null))
);
create index setting_change_key_idx on platform.setting_change (key, proposed_at desc);

alter table platform.setting enable row level security;
alter table platform.setting force row level security;
create policy platform_all on platform.setting for all to app_platform using (true) with check (true);
alter table platform.setting_change enable row level security;
alter table platform.setting_change force row level security;
create policy platform_all on platform.setting_change for all to app_platform
  using (true) with check (true);

-- No inserts or deletes at run time: settings are added and retired by migrations.
grant select, update (value, updated_by) on platform.setting to app_platform;
grant select, insert, update on platform.setting_change to app_platform;
revoke all on function platform.setting_value_ok(text, jsonb, numeric, numeric, jsonb) from public;
grant execute on function platform.setting_value_ok(text, jsonb, numeric, numeric, jsonb)
  to app_platform;
revoke all on function platform.setting_guard() from public;

-- 25 §2. BR-ST-08: where 25 says "Default OFF in prod" (modules.req, payout.mwallet, integ.hooks,
-- modules.assistant) the seed carries the production value, Off; staging turns them on as a
-- setting change until the linked OQ (37, 40) is answered.
insert into platform.setting
  (key, category, label, description, type, value, risk, scope_text, min_value, max_value, options,
   locked_reason, overrides_tenant, placeholder, default_value, owner)
select key, category, label, description, type, value, risk, scope_text, min_value, max_value,
       options, locked_reason, overrides_tenant, placeholder, value,
       case
         when category in ('comp', 'kyc') then 'MLRO'
         when category = 'security' then 'TECH_LEAD'
         when category in ('limits', 'payin', 'payout') then 'CLIENT_PRODUCT_FINANCE'
         else 'CLIENT_PRODUCT_OPS'
       end
from (values
  ('platform.maint', 'platform', 'Maintenance mode', 'Shows maintenance page; in-flight transfers continue; consoles open. RB-07', 'bool', 'false'::jsonb, 'TWO_PERSON', 'All tenants and customers', null, null, null, null, false, false),
  ('platform.maintmsg', 'platform', 'Maintenance message', null, 'text', '"We''re making improvements. Sending will be back by 06:00 UK time."'::jsonb, 'INSTANT', 'All customers', null, null, null, null, false, false),
  ('platform.signup', 'platform', 'New tenant sign-ups', null, 'bool', 'true'::jsonb, 'CONFIRM', 'Platform', null, null, null, null, false, false),
  ('platform.demo', 'platform', 'Demo tenant', 'SUP-01; `is_demo` tenant excluded from revenue', 'bool', 'true'::jsonb, 'INSTANT', 'Platform', null, null, null, null, false, false),
  ('platform.tro', 'platform', 'Tenant consoles read-only', 'Console write endpoints return 423 `TENANT_READ_ONLY`; RB-10', 'bool', 'false'::jsonb, 'TWO_PERSON', 'All tenants', null, null, null, null, false, false),
  ('platform.status', 'platform', 'Public status page', 'Hosted status page per platform domain', 'bool', 'true'::jsonb, 'INSTANT', 'All tenants', null, null, null, null, false, false),
  ('modules.send', 'modules', 'Sending money', 'Kill switch: blocks POST /quotes and /transfers on every tenant (G-OPS-08)', 'bool', 'true'::jsonb, 'TWO_PERSON', 'Overrides tenant switches', null, null, null, null, true, false),
  ('modules.wallet', 'modules', 'Multi-currency wallets', 'Also gated by OQ-03 (principal must allow e-money). Currencies GBP, EUR (OQ-49)', 'bool', 'true'::jsonb, 'CONFIRM', 'Overrides tenant switches', null, null, null, null, true, false),
  ('modules.req', 'modules', 'Money requests', '**New scope**: money requests were `Post` (C10-02); mockup shows ON. Default OFF in prod until OQ-37 answered', 'bool', 'false'::jsonb, 'CONFIRM', 'Overrides tenant switches', null, null, null, null, true, false),
  ('modules.biz', 'modules', 'Business accounts', 'Ltd + LLP at launch, sole traders later (BR-KYB-06)', 'bool', 'true'::jsonb, 'CONFIRM', 'Overrides tenant switches', null, null, null, null, true, false),
  ('modules.alerts', 'modules', 'Rate alerts', '**New scope** C14-05 rate alerts', 'bool', 'true'::jsonb, 'INSTANT', 'Overrides tenant switches', null, null, null, null, true, false),
  ('modules.refer', 'modules', 'Refer a friend', 'Not in scope; setting kept, feature `Post`', 'bool', 'false'::jsonb, 'INSTANT', 'Overrides tenant switches', null, null, null, null, true, false),
  ('modules.chat', 'modules', 'In-app chat with support', 'Support chat + assistant ([26](26-ai-support-assistant.md)); assistant has its own switch `modules.assistant` (added)', 'bool', 'true'::jsonb, 'INSTANT', 'Overrides tenant switches', null, null, null, null, true, false),
  ('modules.assistant', 'modules', 'AI assistant answers first in chat', '**Added**: lets the Client run human-only chat if the assistant is not approved (OQ-37)', 'bool', 'false'::jsonb, 'TWO_PERSON', 'Overrides tenant switches', null, null, null, null, true, false),
  ('payin.ob', 'payin', 'Pay by bank (Open Banking)', 'C8-01', 'bool', 'true'::jsonb, 'TWO_PERSON', 'All tenants', null, null, null, null, false, false),
  ('payin.card', 'payin', 'Debit cards (3-D Secure)', 'Debit only; consumer surcharge hard-off (CF-12). Card acquirer TBC (OQ-39)', 'bool', 'true'::jsonb, 'TWO_PERSON', 'All tenants with card funding', null, null, null, null, false, false),
  ('payin.walletpay', 'payin', 'Pay from wallet balance', 'C9-07', 'bool', 'true'::jsonb, 'CONFIRM', 'All tenants with wallets', null, null, null, null, false, false),
  ('payin.apple', 'payin', 'Apple Pay and Google Pay', 'Planned', 'bool', 'false'::jsonb, 'PLANNED', 'All tenants', null, null, null, null, false, false),
  ('payin.credit', 'payin', 'Credit cards', 'Hard rule BR-PI-03', 'bool', 'false'::jsonb, 'LOCKED', 'All tenants', null, null, null, 'Policy: not allowed', false, false),
  ('payout.bank', 'payout', 'Bank account payouts', 'Bank payouts via Paystack (1) / Flutterwave (2)', 'bool', 'true'::jsonb, 'TWO_PERSON', 'All corridors', null, null, null, null, false, false),
  ('payout.mwallet', 'payout', 'Mobile wallet payouts', '**Conflict CF-22**: launch rule is bank-only and CBN requires bank account above $200. Default **OFF** in prod until Client/principal confirm (OQ-40)', 'bool', 'false'::jsonb, 'CONFIRM', 'GBP to NGN', null, null, null, null, false, false),
  ('payout.cash', 'payout', 'Cash pickup', 'Planned', 'bool', 'false'::jsonb, 'PLANNED', 'All corridors', null, null, null, null, false, false),
  ('kyc.idfirst', 'kyc', 'ID check before the first transfer', 'BR-KYC-01', 'bool', 'true'::jsonb, 'LOCKED', 'All customers', null, null, null, 'Required by the Money Laundering Regulations', false, false),
  ('kyc.live', 'kyc', 'Liveness (selfie video) check', 'BR-KYC-03', 'bool', 'true'::jsonb, 'TWO_PERSON', 'All customers', null, null, null, null, false, false),
  ('kyc.poa', 'kyc', 'Proof of address from tier 2', 'BR-KYC tier 2', 'bool', 'true'::jsonb, 'CONFIRM', 'All customers', null, null, null, null, false, false),
  ('kyc.auto', 'kyc', 'Auto-approve low-risk ID checks', 'Auto-approve when every automatic check is green and risk = LOW', 'bool', 'true'::jsonb, 'TWO_PERSON', 'All tenants', null, null, null, null, false, false),
  ('kyc.tier1', 'kyc', 'Tier 1 monthly limit', '**Placeholder** for MLRO (OQ-27). Replaces 06 §6.1 Tier 1 value', 'money', '{"amount":"100000","currency":"GBP"}'::jsonb, 'TWO_PERSON', 'All customers', null, null, null, null, false, true),
  ('kyc.tier2', 'kyc', 'Tier 2 monthly limit', '**Placeholder** for MLRO (OQ-27)', 'money', '{"amount":"1500000","currency":"GBP"}'::jsonb, 'TWO_PERSON', 'All customers', null, null, null, null, false, true),
  ('limits.min', 'limits', 'Smallest transfer', '**Conflict CF-23**: M11 copy says £10; spec default now £2 from S14', 'money', '{"amount":"200","currency":"GBP"}'::jsonb, 'CONFIRM', 'All tenants', null, null, null, null, false, false),
  ('limits.max', 'limits', 'Largest transfer', '**Conflict CF-23**: v1 spec said £50,000; now £25,000 "before extra checks" (EDD above)', 'money', '{"amount":"2500000","currency":"GBP"}'::jsonb, 'TWO_PERSON', 'All tenants', null, null, null, null, false, false),
  ('limits.lock', 'limits', 'Quote lock', 'D-09; per-corridor override allowed, max 30', 'minutes', '15'::jsonb, 'CONFIRM', 'All tenants', null, null, '[10,15,30]'::jsonb, null, false, false),
  ('limits.cap', 'limits', 'Tenant margin cap', 'BR-FX-03 tenant margin cap; per-corridor override in S07', 'bps', '100'::jsonb, 'TWO_PERSON', 'All tenants', 0, 300, null, null, false, false),
  ('limits.cur', 'limits', 'Default customer currency', null, 'enum', '"GBP"'::jsonb, 'INSTANT', 'New customers', null, null, '["GBP","EUR"]'::jsonb, null, false, false),
  ('limits.wallet_max_t1', 'limits', 'Max wallet balance, Tier 1', '**Added** from M21/W05. **CF-23**: above the Tier 1 monthly send limit; MLRO to confirm', 'money', '{"amount":"1000000","currency":"GBP"}'::jsonb, 'TWO_PERSON', 'All customers', null, null, null, null, false, true),
  ('limits.biz_monthly', 'limits', 'Business tier monthly limit', '**Added** from change log (OQ-47)', 'money', '{"amount":"6000000","currency":"GBP"}'::jsonb, 'TWO_PERSON', 'Business customers', null, null, null, null, false, true),
  ('limits.circuit_breaker_bps', 'limits', 'Corridor circuit breaker (rate move in 5 min)', '**Added**: S07 shows 2%; v1 spec said 150 bps. Config, default 200 (CF-20)', 'bps', '200'::jsonb, 'TWO_PERSON', 'All corridors', null, null, null, null, false, false),
  ('limits.card_declines_block', 'limits', 'Card declines before 24 h block', '**Added** from M25 (BR-PI-10)', 'int', '3'::jsonb, 'CONFIRM', 'All customers', null, null, null, null, false, false),
  ('security.staff2fa', 'security', 'Two-step login for staff', 'AAL2 required for all console APIs', 'bool', 'true'::jsonb, 'LOCKED', 'All staff', null, null, null, 'Required by our security policy', false, false),
  ('security.cust2fa', 'security', 'Two-step login for customers', 'Required: new-device sign-in + every transfer (SCA)', 'enum', '"REQUIRED"'::jsonb, 'TWO_PERSON', 'All customers', null, null, '["REQUIRED","OPTIONAL"]'::jsonb, null, false, false),
  ('security.ipallow', 'security', 'IP allow-list for platform staff', 'Vercel Firewall rule on `admin.` host; list in `platform.ip_allowlist`', 'bool', 'true'::jsonb, 'TWO_PERSON', 'Platform staff', null, null, null, null, false, false),
  ('security.sessstaff', 'security', 'Staff session timeout', 'Idle timeout; JWT 15 min + refresh', 'minutes', '15'::jsonb, 'CONFIRM', 'All staff', null, null, '[5,15,30,60]'::jsonb, null, false, false),
  ('security.sesscust', 'security', 'Customer app session timeout', '**CF-25**: app 5 min (this), web 15 min (W01). v1 spec said 10 min; superseded. Web has its own key `security.sesscust_web` (added, default 15)', 'minutes', '5'::jsonb, 'CONFIRM', 'All customers', null, null, '[2,5,10]'::jsonb, null, false, false),
  ('security.newdev', 'security', 'Approve new devices', 'C2-07', 'bool', 'true'::jsonb, 'TWO_PERSON', 'All customers', null, null, null, null, false, false),
  ('security.pwd', 'security', 'Minimum password length', 'Plus breached-password check', 'int', '12'::jsonb, 'CONFIRM', 'Everyone', 12, null, null, null, false, false),
  ('security.sesscust_web', 'security', 'Customer web session timeout', '**Added** from W01 rule', 'minutes', '15'::jsonb, 'CONFIRM', 'All customers', null, null, '[5,15,30]'::jsonb, null, false, false),
  ('notify.email', 'notify', 'Email', 'Postmark', 'bool', 'true'::jsonb, 'CONFIRM', 'All tenants', null, null, null, null, false, false),
  ('notify.sms', 'notify', 'SMS', 'Twilio (UK) / Termii (NG)', 'bool', 'true'::jsonb, 'CONFIRM', 'All tenants', null, null, null, null, false, false),
  ('notify.push', 'notify', 'Push notifications', 'Expo/FCM/APNs', 'bool', 'true'::jsonb, 'INSTANT', 'All tenants', null, null, null, null, false, false),
  ('notify.wa', 'notify', 'WhatsApp updates', 'Planned', 'bool', 'false'::jsonb, 'PLANNED', 'All tenants', null, null, null, null, false, false),
  ('notify.mkt', 'notify', 'Marketing messages on by default', 'PECR/UK GDPR: off = opt-in', 'bool', 'false'::jsonb, 'CONFIRM', 'New customers', null, null, null, null, false, false),
  ('notify.quiet', 'notify', 'Quiet hours', 'Applies to marketing + rate alerts only, never to security or transfer messages', 'bool', 'true'::jsonb, 'INSTANT', 'All customers', null, null, null, null, false, false),
  ('notify.inbox_retention_months', 'notify', 'In-app notifications kept', '**Added** from M26', 'int', '12'::jsonb, 'CONFIRM', 'All customers', null, null, null, null, false, false),
  ('notify.chat_hours', 'notify', 'Live chat staffed hours', '**Added** from change log (OQ-48)', 'text', '"08:00–22:00 UK"'::jsonb, 'CONFIRM', 'Per tenant override', null, null, null, null, false, true),
  ('comp.screen', 'comp', 'Sanctions and PEP screening', 'BR-AML-01', 'bool', 'true'::jsonb, 'LOCKED', 'Everyone', null, null, null, 'Required by law', false, false),
  ('comp.fuzzy', 'comp', 'Name match threshold', 'BR-AML-03', 'percent', '85'::jsonb, 'TWO_PERSON', 'All tenants', null, null, '[80,85,90]'::jsonb, null, false, false),
  ('comp.monitor', 'comp', 'Ongoing screening', 'Ongoing screening frequency', 'enum', '"DAILY"'::jsonb, 'TWO_PERSON', 'All customers', null, null, '["DAILY","WEEKLY"]'::jsonb, null, false, false),
  ('comp.retain', 'comp', 'Keep records for', '**CF-24**: unify all "5 years" copy (docs, chat) to this value; minimum 5 (MLR 2017 reg. 40)', 'years', '6'::jsonb, 'LOCKED', 'Everyone', 5, null, null, 'Required: at least 5 years (MLR 2017)', false, false),
  ('comp.export', 'comp', 'Customers can download their data', 'DSAR self-serve (C13-08)', 'bool', 'true'::jsonb, 'INSTANT', 'All customers', null, null, null, null, false, false),
  ('comp.cookie', 'comp', 'Cookie consent banner', 'PECR', 'bool', 'true'::jsonb, 'LOCKED', 'All tenants', null, null, null, 'Required by PECR', false, false),
  ('integ.api', 'integ', 'Public API for tenants', 'P20 public API remains `Post`', 'bool', 'false'::jsonb, 'CONFIRM', 'All tenants', null, null, null, null, false, false),
  ('integ.hooks', 'integ', 'Webhooks to tenants', '**New scope** (P20 webhooks moved to M3). Default OFF in prod until built', 'bool', 'false'::jsonb, 'CONFIRM', 'All tenants', null, null, null, null, false, false),
  ('integ.sandbox', 'integ', 'Sandbox environment', '**New scope**: tenant sandbox = staging tenant with mock providers (OQ-37)', 'bool', 'true'::jsonb, 'INSTANT', 'All tenants', null, null, null, null, false, false),
  ('integ.oncall_alerts', 'integ', 'Send alerts to on-call', 'Key renamed `integ.oncall_alerts` (no Grafana in v2 stack)', 'bool', 'true'::jsonb, 'CONFIRM', 'Platform', null, null, null, null, false, false)
) as s (key, category, label, description, type, value, risk, scope_text, min_value, max_value,
        options, locked_reason, overrides_tenant, placeholder);
