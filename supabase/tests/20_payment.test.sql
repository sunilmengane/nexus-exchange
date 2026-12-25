-- P6-01, C8-02 · 09 §7, §0.3 · 07 §2 · BR-PI-09, BR-PI-10 · rules 3, 4, 11: payment intents and saved
-- cards are isolated per tenant and per customer, card tokens are stored only encrypted, status
-- moves only as the state machine allows with optimistic locking and history, and declines are
-- insert-only.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(19);

create temporary table enc as select 'enc:v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:Q0lQSEVS'::text as v;
grant select on enc to app_user;

insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
  ('a0000000-0000-4000-8000-00000000000a', 'brand-a', 'A', 'A', 'GB'),
  ('b0000000-0000-4000-8000-00000000000b', 'brand-b', 'B', 'B', 'GB');
insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier) values
  ('c0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-91001', 'T2'),
  ('c0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'INDIVIDUAL', 'ACTIVE', 'CUS-91002', 'T2'),
  ('c0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'INDIVIDUAL', 'ACTIVE', 'CUS-91003', 'T2');
insert into payment.card_token (id, tenant_id, customer_id, provider, token, fingerprint, brand, last4, exp_month, exp_year, funding)
  select 'e0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a',
         'mock-card', v, 'mockfp_aaaaaaaaaaaa', 'VISA', '4242', 12, 2030, 'DEBIT' from enc;
insert into payment.card_token (tenant_id, customer_id, provider, token, fingerprint, brand, last4, exp_month, exp_year, funding)
  select 'b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b',
         'mock-card', v, 'mockfp_bbbbbbbbbbbb', 'VISA', '4242', 12, 2030, 'DEBIT' from enc;
insert into payment.payment_intent (id, tenant_id, customer_id, purpose, purpose_id, method, provider, amount_minor, currency, card_fingerprint)
  values
  ('f0000000-0000-4000-8000-00000000000a', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a',
   'TRANSFER', '10000000-0000-4000-8000-000000000001', 'CARD', 'mock-card', 50300, 'GBP', 'mockfp_aaaaaaaaaaaa'),
  ('f0000000-0000-4000-8000-00000000000c', 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000c',
   'TRANSFER', '10000000-0000-4000-8000-000000000002', 'OPEN_BANKING', 'mock-ob', 10000, 'GBP', null),
  ('f0000000-0000-4000-8000-00000000000b', 'b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b',
   'TRANSFER', '10000000-0000-4000-8000-000000000003', 'CARD', 'mock-card', 10000, 'GBP', 'mockfp_bbbbbbbbbbbb');

select throws_ok(
  $$ insert into payment.card_token (tenant_id, customer_id, provider, token, fingerprint, brand, last4, exp_month, exp_year, funding)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000c',
             'mock-card', 'tok_plain', 'mockfp_cccccccccccc', 'VISA', '4242', 12, 2030, 'DEBIT') $$,
  '23514', null,
  'rule 11: a plain card token is refused; only encrypted values are stored'
);
select throws_ok(
  $$ insert into payment.card_token (tenant_id, customer_id, provider, token, fingerprint, brand, last4, exp_month, exp_year, funding)
     select 'a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a',
            'mock-card', v, 'mockfp_aaaaaaaaaaaa', 'VISA', '4242', 12, 2030, 'DEBIT' from enc $$,
  '23505', null,
  'the same card is saved once per customer'
);
select throws_ok(
  $$ insert into payment.payment_intent (tenant_id, customer_id, purpose, purpose_id, method, provider, amount_minor, currency, card_fingerprint)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a',
             'TRANSFER', '10000000-0000-4000-8000-000000000001', 'CARD', 'mock-card', 50300, 'GBP', 'mockfp_aaaaaaaaaaaa') $$,
  '23505', null,
  'one open payment intent per transfer'
);
select throws_ok(
  $$ insert into payment.payment_intent (tenant_id, customer_id, purpose, purpose_id, method, provider, amount_minor, currency, card_token_id, card_fingerprint)
     values ('b0000000-0000-4000-8000-00000000000b', 'c0000000-0000-4000-8000-00000000000b',
             'TRANSFER', '10000000-0000-4000-8000-000000000009', 'CARD', 'mock-card', 100, 'GBP',
             'e0000000-0000-4000-8000-00000000000a', 'mockfp_aaaaaaaaaaaa') $$,
  '23503', null,
  'an intent cannot use another tenant''s saved card'
);

-- P6-02: a capture after the attempt was cancelled is recorded (EC-PI-05); nothing else leaves CAPTURED that way.
update payment.payment_intent set status = 'CANCELLED', version = version + 1
  where id = 'f0000000-0000-4000-8000-00000000000c';
select lives_ok(
  $$ update payment.payment_intent set status = 'CAPTURED', version = version + 1
     where id = 'f0000000-0000-4000-8000-00000000000c' $$,
  'P6-02: a capture that arrives after cancel is recorded (CANCELLED to CAPTURED)'
);
select throws_ok(
  $$ update payment.payment_intent set status = 'CANCELLED', version = version + 1
     where id = 'f0000000-0000-4000-8000-00000000000c' $$,
  '23514', null,
  'P6-02: a captured payment cannot go back to cancelled'
);
update payment.payment_intent set status = 'REFUND_PENDING', version = version + 1
  where id = 'f0000000-0000-4000-8000-00000000000c';
select lives_ok(
  $$ update payment.payment_intent set status = 'CHARGEBACK_OPEN', version = version + 1
     where id = 'f0000000-0000-4000-8000-00000000000c' $$,
  'P6-02: a chargeback while the refund is pending is recorded (REFUND_PENDING to CHARGEBACK_OPEN)'
);

grant app_user to postgres;
grant usage on schema extensions to app_user;
set local role app_user;
select set_config('app.tenant_id', 'a0000000-0000-4000-8000-00000000000a', true);
select set_config('app.actor_type', 'TENANT_STAFF', true);

select is((select count(*)::int from payment.payment_intent), 2, 'staff of tenant A see only tenant A payment intents');
select is((select count(*)::int from payment.card_token), 1, 'and only tenant A saved cards');
select throws_ok($$ delete from payment.payment_intent $$, '42501', null, 'payment intents are never deleted');
select throws_ok(
  $$ insert into payment.payment_intent (tenant_id, customer_id, purpose, purpose_id, method, provider, amount_minor, currency, status, card_fingerprint)
     values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000a',
             'TRANSFER', '10000000-0000-4000-8000-000000000005', 'CARD', 'mock-card', 100, 'GBP', 'CAPTURED', 'mockfp_aaaaaaaaaaaa') $$,
  '23514', null,
  'rule 3: an intent starts as CREATED'
);
select throws_ok(
  $$ update payment.payment_intent set status = 'SETTLED', version = version + 1
     where id = 'f0000000-0000-4000-8000-00000000000a' $$,
  '23514', null,
  'rule 3: CREATED cannot jump to SETTLED'
);
select throws_ok(
  $$ update payment.payment_intent set status = 'REQUIRES_ACTION'
     where id = 'f0000000-0000-4000-8000-00000000000a' $$,
  '40001', null,
  'optimistic locking: an update must bump the version'
);
select throws_ok(
  $$ update payment.payment_intent set amount_minor = 1, version = version + 1
     where id = 'f0000000-0000-4000-8000-00000000000a' $$,
  '42501', null,
  'the amount never changes'
);
update payment.payment_intent set status = 'REQUIRES_ACTION', version = version + 1
  where id = 'f0000000-0000-4000-8000-00000000000a';
update payment.payment_intent set status = 'CAPTURED', provider_payment_id = 'mockpay_1', version = version + 1
  where id = 'f0000000-0000-4000-8000-00000000000a';
select results_eq(
  $$ select coalesce(from_status, '-') || '>' || to_status from payment.payment_intent_status_history
     where payment_intent_id = 'f0000000-0000-4000-8000-00000000000a' order by id $$,
  array['->CREATED', 'CREATED>REQUIRES_ACTION', 'REQUIRES_ACTION>CAPTURED'],
  'every creation and move is in the history'
);

insert into payment.card_decline (tenant_id, customer_id, fingerprint, payment_intent_id, decline_code)
  values ('a0000000-0000-4000-8000-00000000000a', 'c0000000-0000-4000-8000-00000000000c',
          'mockfp_cccccccccccc', 'f0000000-0000-4000-8000-00000000000c', 'do_not_honour');
select throws_ok($$ update payment.card_decline set decline_code = 'x' $$, '42501', null, 'BR-PI-10: declines are never changed');

-- A customer sees only their own (restrictive policy, 09 §0.3).
select set_config('app.actor_type', 'CUSTOMER', true);
select set_config('app.customer_id', 'c0000000-0000-4000-8000-00000000000c', true);
select results_eq(
  $$ select id from payment.payment_intent $$,
  array['f0000000-0000-4000-8000-00000000000c'::uuid],
  'a customer sees only their own payment intents'
);
select is((select count(*)::int from payment.card_token), 0, 'and not another customer''s saved card');

select is(
  payment.payment_intent_tenant('f0000000-0000-4000-8000-00000000000b'),
  'b0000000-0000-4000-8000-00000000000b'::uuid,
  'a webhook can learn an intent''s tenant, and only that'
);

select * from finish();
rollback;
