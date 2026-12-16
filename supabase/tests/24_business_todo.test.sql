-- C4-13, T4-07 · rules 4, 12: a reviewer's request becomes a to-do the business sees; only staff
-- create to-dos; another business and another tenant see nothing.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(5);

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB');
insert into auth.users (id, email) values ('e1000000-0000-4000-8000-00000000000a', 'owner@test.invalid');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci) values
  ('e0000000-0000-4000-8000-00000000000a', 'e1000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'a0000000-0000-4000-8000-00000000000a', 'owner@test.invalid');
insert into customer.customer (id, tenant_id, type, status, customer_ref) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'BUSINESS', 'REGISTERED', 'BUS-90021'),
  ('c0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'BUSINESS', 'REGISTERED', 'BUS-90022');
insert into customer.business_application (id, tenant_id, business_customer_id, applicant_user_id, applicant_is_director) values
  ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a',
   'e0000000-0000-4000-8000-00000000000a', true),
  ('d0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000c',
   'e0000000-0000-4000-8000-00000000000a', true);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.actor_id', 'f0000000-0000-4000-8000-000000000001', true);
select lives_ok(
  $$ insert into customer.business_todo (tenant_id, business_customer_id, application_id, kind, doc_type, message, created_by) values
     ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a',
      'DOCUMENT', 'BANK_STATEMENTS_3M', 'Please upload the last 3 months of statements.', 'f0000000-0000-4000-8000-000000000001'),
     ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000c', 'd0000000-0000-4000-8000-00000000000c',
      'OTHER', null, 'Please confirm the trading address.', 'f0000000-0000-4000-8000-000000000001') $$,
  'staff create to-dos'
);
select throws_ok(
  $$ insert into customer.business_todo (tenant_id, business_customer_id, application_id, kind, message, created_by) values
     ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a',
      'DOCUMENT', 'x', 'f0000000-0000-4000-8000-000000000001') $$,
  '23514', null,
  'a document to-do names its document type'
);

select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000a', true);
select is((select count(*)::int from customer.business_todo), 1, 'a business sees only its own to-dos');
select throws_ok(
  $$ insert into customer.business_todo (tenant_id, business_customer_id, application_id, kind, message, created_by) values
     ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a',
      'OTHER', 'x', 'e0000000-0000-4000-8000-00000000000a') $$,
  '42501', null,
  'customers do not create to-dos'
);
select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select is((select count(*)::int from customer.business_todo), 0, 'rule 4: another tenant sees nothing');
reset role;

select * from finish();
rollback;
