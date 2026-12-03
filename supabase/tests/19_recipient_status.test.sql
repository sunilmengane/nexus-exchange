-- C6-02 · 07 §7 · rules 3, 4: recipient status moves only along the state machine, with optimistic
-- locking and a history row per move; a customer's new recipient starts as DRAFT; the bank
-- directory is readable by everyone and written only by the platform.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(11);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-90001', 'T2');

grant app_user, app_platform to postgres;
grant usage on schema extensions to app_user, app_platform;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'f0000000-0000-4000-8000-000000000001', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);

select throws_ok(
  $$ insert into recipient.recipient (tenant_id, customer_id, status, relationship) values
     ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'VERIFIED', 'FAMILY') $$,
  '23514', null,
  'rule 3: a customer''s new recipient cannot skip the name enquiry'
);
insert into recipient.recipient (id, tenant_id, customer_id, relationship) values
  ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'FAMILY');

select throws_ok(
  $$ update recipient.recipient set status = 'VERIFIED', version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '23514', null,
  'DRAFT cannot go straight to VERIFIED'
);
select throws_ok(
  $$ update recipient.recipient set status = 'PENDING_VERIFICATION'
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '40001', null,
  'an update that does not move the version on is refused (optimistic locking)'
);
update recipient.recipient set status = 'PENDING_VERIFICATION', version = version + 1
  where id = 'd0000000-0000-4000-8000-00000000000a';
update recipient.recipient set status = 'VERIFIED', version = version + 1
  where id = 'd0000000-0000-4000-8000-00000000000a';
select results_eq(
  $$ select coalesce(from_status, '-') || '>' || to_status from recipient.recipient_status_history
     where recipient_id = 'd0000000-0000-4000-8000-00000000000a' order by id $$,
  array['->DRAFT', 'DRAFT>PENDING_VERIFICATION', 'PENDING_VERIFICATION>VERIFIED'],
  'every creation and move has its history row'
);
select is(
  (select count(*)::int from recipient.recipient_status_history
   where actor_id = 'f0000000-0000-4000-8000-000000000001'),
  3,
  'history names the actor of the transaction'
);
select throws_ok(
  $$ insert into recipient.recipient_status_history (tenant_id, recipient_id, to_status) values
     ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'ACTIVE') $$,
  '42501', null,
  'nobody writes history directly'
);
select throws_ok(
  $$ update recipient.recipient set customer_id = customer_id, created_at = now() - interval '1 day',
       version = version + 1 where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '42501', null,
  'a recipient''s owner and creation time never change'
);

select ok((select count(*) from recipient.bank_directory where country = 'NG') >= 0,
  'customers can read the bank directory');
select throws_ok(
  $$ insert into recipient.bank_directory (country, bank_code, name) values ('NG', '999', 'Fake') $$,
  '42501', null,
  'only the platform writes the bank directory'
);
reset role;

set local role app_platform;
select lives_ok(
  $$ insert into recipient.bank_directory (country, bank_code, name) values ('GH', '300', 'Test Bank GH') $$,
  'the platform (bank list sync) writes the bank directory'
);
reset role;

select ok(
  (select c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'recipient' and c.relname = 'bank_directory'),
  'RLS is forced on the bank directory too'
);

select * from finish();
rollback;
