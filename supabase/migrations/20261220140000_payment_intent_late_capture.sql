-- P6-02 · 07 §2 · OQ-70, OQ-82 · EC-PI-05 · rule 3: the acquirer can capture a card payment after we
-- cancelled or expired the attempt. The capture is recorded (CANCELLED>CAPTURED, EXPIRED>CAPTURED,
-- event `captured`) so its money can be posted to suspense and refunded. A chargeback can arrive
-- while that refund is pending (REFUND_PENDING>CHARGEBACK_OPEN, event `chargebackOpened`): it is
-- recorded and the refund is then never sent. Mirrors
-- PAYMENT_INTENT_MOVES (packages/core/src/state-machines/payment-intent.ts). Only the move list
-- changes; the rest of the guard is as in 20261216090000.
create or replace function payment.payment_intent_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.customer_id, new.purpose, new.purpose_id, new.method, new.provider,
      new.amount_minor, new.currency, new.created_at) is distinct from
     (old.tenant_id, old.customer_id, old.purpose, old.purpose_id, old.method, old.provider,
      old.amount_minor, old.currency, old.created_at) then
    raise exception 'a payment intent''s owner, purpose and amount never change' using errcode = '42501';
  end if;
  if old.provider_payment_id is not null and new.provider_payment_id is distinct from old.provider_payment_id then
    raise exception 'a payment intent''s provider payment id never changes' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'payment intent % was changed by someone else', old.id using errcode = '40001';
  end if;
  if new.status is distinct from old.status and (old.status || '>' || new.status) not in (
    'CREATED>REQUIRES_ACTION', 'CREATED>AUTHORISED', 'REQUIRES_ACTION>AUTHORISED',
    'CREATED>CAPTURED', 'REQUIRES_ACTION>CAPTURED', 'AUTHORISED>CAPTURED', 'CAPTURED>SETTLED',
    'CANCELLED>CAPTURED', 'EXPIRED>CAPTURED',
    'CREATED>FAILED', 'REQUIRES_ACTION>FAILED', 'AUTHORISED>FAILED', 'CREATED>CANCELLED',
    'REQUIRES_ACTION>CANCELLED', 'AUTHORISED>CANCELLED', 'CREATED>EXPIRED',
    'REQUIRES_ACTION>EXPIRED', 'AUTHORISED>EXPIRED', 'CAPTURED>REFUND_PENDING',
    'SETTLED>REFUND_PENDING', 'REFUND_PENDING>REFUNDED', 'REFUND_PENDING>CAPTURED',
    'REFUND_PENDING>SETTLED', 'CAPTURED>CHARGEBACK_OPEN', 'SETTLED>CHARGEBACK_OPEN',
    'REFUND_PENDING>CHARGEBACK_OPEN', 'REFUNDED>CHARGEBACK_OPEN', 'CHARGEBACK_OPEN>CHARGEBACK_WON', 'CHARGEBACK_OPEN>CHARGEBACK_LOST'
  ) then
    raise exception 'payment intent cannot go from % to %', old.status, new.status using errcode = '23514';
  end if;
  return new;
end;
$$;
