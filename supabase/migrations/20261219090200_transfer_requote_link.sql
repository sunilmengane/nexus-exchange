-- C11-04 · 07 §2 (REQUOTE_REQUIRED, requoteAccepted: "new quote snapshot linked") · BR-TR-12 · rule 15
-- A transfer's quote, receive amount and customer rate never change (BR-QT-03), except in one move:
-- the customer accepts the new rate of money that has already arrived (requoteAccepted,
-- REQUOTE_REQUIRED -> FUNDS_RECEIVED). Then the new quote snapshot is linked and the receive amount
-- and rate follow it. The send amount, fee, owner, reference and recipient version still never
-- change. The list of allowed moves is unchanged from 20261203142607_transfer_tables.sql (the drift
-- test reads this, the newest definition).

create or replace function transfer.transfer_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.tenant_id, new.customer_id, new.ref, new.created_at, new.send_minor, new.fee_minor,
      new.recipient_version_id) is distinct from
     (old.tenant_id, old.customer_id, old.ref, old.created_at, old.send_minor, old.fee_minor,
      old.recipient_version_id) then
    raise exception 'a transfer''s owner, quote and amounts never change' using errcode = '42501';
  end if;
  -- The one exception (07 §2, BR-TR-12): when the customer accepts the new rate of money that has
  -- already arrived, the transfer links the new quote snapshot and its receive amount and rate.
  if (new.quote_id, new.receive_minor, new.customer_rate) is distinct from
     (old.quote_id, old.receive_minor, old.customer_rate)
     and not (old.status = 'REQUOTE_REQUIRED' and new.status = 'FUNDS_RECEIVED'
              and new.last_event = 'requoteAccepted') then
    raise exception 'a transfer''s owner, quote and amounts never change' using errcode = '42501';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'transfer % was changed by someone else', old.id using errcode = '40001';
  end if;
  if (new.status, new.last_event) is distinct from (old.status, old.last_event)
     and (new.last_event || ':' || old.status || '>' || new.status) not in (
    'submit:DRAFT>PENDING_APPROVAL', 'submit:DRAFT>AWAITING_PAYMENT',
    'approve:PENDING_APPROVAL>AWAITING_PAYMENT', 'reject:PENDING_APPROVAL>CANCELLED',
    'reject:ON_HOLD>REJECTED', 'approvalTimeout:PENDING_APPROVAL>EXPIRED',
    'payInInitiated:AWAITING_PAYMENT>PAYMENT_PROCESSING',
    'walletDebited:AWAITING_PAYMENT>FUNDS_RECEIVED', 'cancel:AWAITING_PAYMENT>CANCELLED',
    'cancel:PAYMENT_PROCESSING>CANCELLED', 'paymentTimeout:AWAITING_PAYMENT>EXPIRED',
    'paymentTimeout:PAYMENT_PROCESSING>EXPIRED',
    'fundsSettled:PAYMENT_PROCESSING>REQUOTE_REQUIRED',
    'fundsSettled:PAYMENT_PROCESSING>FUNDS_RECEIVED',
    'fundsSettled:AWAITING_TOP_UP>FUNDS_RECEIVED', 'fundsShort:PAYMENT_PROCESSING>AWAITING_TOP_UP',
    'paymentFailed:PAYMENT_PROCESSING>AWAITING_PAYMENT',
    'paymentFailed:PAYMENT_PROCESSING>EXPIRED',
    'customerChoseRefund:AWAITING_TOP_UP>REFUND_PENDING',
    'customerChoseRefund:REQUOTE_REQUIRED>REFUND_PENDING',
    'decisionTimeout:AWAITING_TOP_UP>REFUND_PENDING',
    'decisionTimeout:REQUOTE_REQUIRED>REFUND_PENDING',
    'requoteAccepted:REQUOTE_REQUIRED>FUNDS_RECEIVED', 'startScreening:FUNDS_RECEIVED>SCREENING',
    'screeningClear:SCREENING>READY_FOR_FX', 'screeningHit:SCREENING>ON_HOLD',
    'ruleHold:SCREENING>ON_HOLD', 'manualApprovalRequired:SCREENING>ON_HOLD',
    'release:ON_HOLD>READY_FOR_FX', 'freeze:ON_HOLD>FROZEN', 'unfreeze:FROZEN>READY_FOR_FX',
    'unfreeze:FROZEN>REFUND_PENDING', 'autoRefund:REJECTED>REFUND_PENDING',
    'fxBooked:READY_FOR_FX>FX_BOOKED', 'cancelBySupport:READY_FOR_FX>REFUND_PENDING',
    'cancelBySupport:FX_BOOKED>REFUND_PENDING', 'submitPayout:FX_BOOKED>PAYOUT_SUBMITTED',
    'insufficientLiquidity:FX_BOOKED>AWAITING_LIQUIDITY',
    'liquidityRestored:AWAITING_LIQUIDITY>FX_BOOKED',
    'submitAmbiguous:FX_BOOKED>PAYOUT_PENDING_CONFIRMATION',
    'submitAmbiguous:PAYOUT_SUBMITTED>PAYOUT_PENDING_CONFIRMATION',
    'payoutSucceeded:PAYOUT_SUBMITTED>COMPLETED',
    'payoutSucceeded:PAYOUT_PENDING_CONFIRMATION>COMPLETED',
    'payoutFailed:PAYOUT_SUBMITTED>PAYOUT_FAILED',
    'payoutFailed:PAYOUT_PENDING_CONFIRMATION>PAYOUT_FAILED',
    'partnerSaysNotFound:PAYOUT_PENDING_CONFIRMATION>FX_BOOKED',
    'recipientCorrected:PAYOUT_FAILED>FX_BOOKED', 'recipientCorrected:RETURNED>FX_BOOKED',
    'refund:PAYOUT_FAILED>REFUND_PENDING', 'refund:RETURNED>REFUND_PENDING',
    'payoutReturned:COMPLETED>RETURNED', 'refundSettled:REFUND_PENDING>REFUNDED',
    'refundFailed:REFUND_PENDING>REFUND_PENDING'
  ) then
    raise exception 'transfer cannot go from % to % on %', old.status, new.status, new.last_event
      using errcode = '23514';
  end if;
  return new;
end;
$$;
