-- C4-05, C4-11 · 07 §6 · rules 3, 4, 11, 12: KYB applications move only along the state machine with
-- optimistic locking and history; applications and people are isolated per tenant and per business;
-- reviewer notes are never visible to customers; personal data of people is stored only encrypted;
-- a person's personal session stays personal after they open a business.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(19);

create temporary table enc as select 'enc:v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:Q0lQSEVS'::text as v;
grant select on enc to app_user;

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into auth.users (id, email) values ('e1000000-0000-4000-8000-00000000000a', 'owner@test.invalid');
insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci) values
  ('e0000000-0000-4000-8000-00000000000a', 'e1000000-0000-4000-8000-00000000000a', 'CUSTOMER',
   'a0000000-0000-4000-8000-00000000000a', 'owner@test.invalid');
-- Personal customer c..0a; its business c..f0 sorts BEFORE it by id, so the preference is tested.
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-90001', 'T2'),
  ('c0000000-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-00000000000a', 'BUSINESS', 'REGISTERED', 'BUS-90001', null),
  ('c0000000-0000-4000-8000-0000000000b0', 'a0000000-0000-4000-8000-00000000000a', 'BUSINESS', 'REGISTERED', 'BUS-90002', null),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'BUSINESS', 'REGISTERED', 'BUS-90003', null);
insert into customer.customer_user (customer_id, user_id, tenant_id, biz_role, status) values
  ('c0000000-0000-4000-8000-00000000000a', 'e0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', null, 'ACTIVE'),
  ('c0000000-0000-4000-8000-000000000000', 'e0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'OWNER', 'ACTIVE');
insert into customer.business (customer_id, tenant_id, legal_name, company_type, company_status) values
  ('c0000000-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-00000000000a', 'Test Foods Ltd', 'LTD', 'ACTIVE');
insert into customer.business_application (id, tenant_id, business_customer_id, applicant_user_id, applicant_is_director) values
  ('d0000000-0000-4000-8000-0000000000b0', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-0000000000b0',
   'e0000000-0000-4000-8000-00000000000a', true);
insert into customer.business_staff_note (tenant_id, application_id, kind, body, author_id) values
  ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-0000000000b0', 'NOTE', 'internal', 'e0000000-0000-4000-8000-00000000000a');

select is(
  (select customer_id from identity.resolve_actor('e1000000-0000-4000-8000-00000000000a')),
  'c0000000-0000-4000-8000-00000000000a'::uuid,
  'opening a business keeps the account''s personal customer as its default'
);
select is(
  (select biz_role from customer.business_role('e0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-000000000000')),
  'OWNER',
  'business_role: the owner may act for their business'
);
select results_eq(
  $$ select legal_name from customer.my_businesses('e0000000-0000-4000-8000-00000000000a') $$,
  array['Test Foods Ltd'],
  'my_businesses lists the businesses an account acts for'
);
select is_empty(
  $$ select * from customer.business_role('e0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a') $$,
  'business_role: a personal customer is not a business'
);
select matches(customer.next_business_ref(), '^BUS-[0-9]{6,8}$', 'new businesses get a BUS- reference');
select throws_ok(
  $$ insert into customer.business_application (tenant_id, business_customer_id, applicant_user_id, applicant_is_director)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000b',
             'e0000000-0000-4000-8000-00000000000a', true) $$,
  '23503', null,
  'an application cannot point at another tenant''s business'
);
select throws_ok(
  $$ insert into customer.business_party (tenant_id, business_customer_id, first_name, last_name)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-000000000000', 'Plain', 'Name') $$,
  '23514', null,
  'rule 11: a person''s name is stored only encrypted'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.actor_id', 'e0000000-0000-4000-8000-00000000000a', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-000000000000', true);

select throws_ok(
  $$ insert into customer.business_application (tenant_id, business_customer_id, applicant_user_id, applicant_is_director, status)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-000000000000',
             'e0000000-0000-4000-8000-00000000000a', true, 'SUBMITTED') $$,
  '23514', null,
  'rule 3: an application starts as DRAFT'
);
insert into customer.business_application (id, tenant_id, business_customer_id, applicant_user_id, applicant_is_director)
  values ('d0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a',
          'c0000000-0000-4000-8000-000000000000', 'e0000000-0000-4000-8000-00000000000a', true);
insert into customer.business_party (tenant_id, business_customer_id, first_name, last_name, is_director, ownership_pct, is_applicant)
  select 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-000000000000', v, v, true, 60, true from enc;

select throws_ok(
  $$ update customer.business_application set status = 'APPROVED', decided_at = now(), version = version + 1
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '23514', null,
  'a draft cannot be approved'
);
select throws_ok(
  $$ update customer.business_application set status = 'SUBMITTED'
     where id = 'd0000000-0000-4000-8000-00000000000a' $$,
  '40001', null,
  'an update that does not move the version on is refused (optimistic locking)'
);
update customer.business_application set status = 'SUBMITTED', submitted_at = now(), version = version + 1
  where id = 'd0000000-0000-4000-8000-00000000000a';
select results_eq(
  $$ select coalesce(from_status, '-') || '>' || to_status from customer.business_application_history
     where application_id = 'd0000000-0000-4000-8000-00000000000a' order by id $$,
  array['->DRAFT', 'DRAFT>SUBMITTED'],
  'every creation and move has its history row'
);
select throws_ok(
  $$ insert into customer.business_application_history (tenant_id, application_id, to_status) values
     ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'APPROVED') $$,
  '42501', null,
  'nobody writes history directly'
);
select results_eq(
  $$ select business_customer_id from customer.business_application $$,
  array['c0000000-0000-4000-8000-000000000000'::uuid],
  'a business sees only its own application'
);
select is_empty(
  $$ select * from customer.business_staff_note $$,
  'rule 12: a customer never sees reviewer notes'
);
select throws_ok(
  $$ insert into customer.business_staff_note (tenant_id, application_id, kind, body, author_id) values
     ('a0000000-0000-4000-8000-00000000000a', 'd0000000-0000-4000-8000-00000000000a', 'NOTE', 'x',
      'e0000000-0000-4000-8000-00000000000a') $$,
  '42501', null,
  'rule 12: a customer cannot write reviewer notes'
);
select is((select count(*)::int from customer.business_party), 1, 'a business sees its own people');

-- Staff of tenant A: all of tenant A, nothing of tenant B.
select set_config('app.actor_type', 'TENANT_STAFF', true);
select set_config('app.customer_id', '', true);
select is((select count(*)::int from customer.business_application), 2, 'staff see every application of their tenant');
select is((select count(*)::int from customer.business_staff_note), 1, 'staff see reviewer notes');
select set_config('app.tenant_id', 'b0000000-0000-4000-8000-00000000000b', true);
select is((select count(*)::int from customer.business_application), 0, 'rule 4: another tenant sees nothing');
reset role;

select * from finish();
rollback;
