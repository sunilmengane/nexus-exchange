// story: P6-04 · 06 BR-RF-06 · 12 §2 · rules 5, 7, 9 · The provider side of a refund, through the
// ports only. The original method decides the port: a card goes back through the card acquirer, a
// bank payment through the refund-to-source port, a wallet needs no provider. Every call carries our
// deterministic refund reference. A call that does not come back with an answer is UNKNOWN: it is
// asked about by reference (askProvider), never repeated.
import type { Money } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import type { CardPort, RefundToSourcePort } from '../integrations';
import type { RefundRecord } from './refund-store';

export interface RefundPorts {
  readonly card: CardPort;
  readonly bank: RefundToSourcePort;
}

export type ProviderOutcome =
  | { readonly kind: 'ACCEPTED'; readonly providerRefundId: string }
  | { readonly kind: 'REJECTED'; readonly reason: string }
  | { readonly kind: 'UNKNOWN' };

export type ProviderAnswer = 'PENDING' | 'SETTLED' | 'REJECTED' | 'NOT_FOUND';

/** What the provider knows of the original payment (our intent id is its reference). */
export async function sourcePayment(
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
): Promise<{ providerPaymentId: string | null; provider: string } | null> {
  const { rows } = await sql<{ provider_payment_id: string | null; provider: string }>`
    select provider_payment_id, provider from payment.payment_intent
    where id = ${intentId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  const r = rows[0];
  return r ? { providerPaymentId: r.provider_payment_id, provider: r.provider } : null;
}

/** The one provider call of an attempt. Never throws: no answer is UNKNOWN. */
export async function callProvider(
  ports: RefundPorts,
  refund: RefundRecord,
  providerPaymentId: string | null,
  amount: Money,
): Promise<ProviderOutcome> {
  try {
    if (refund.method === 'CARD') {
      if (!providerPaymentId || !refund.sourceIntentId) {
        return { kind: 'REJECTED', reason: 'no_card_payment_to_refund' };
      }
      const r = await ports.card.refund({
        reference: refund.reference,
        providerPaymentId,
        amount,
      });
      return r.status === 'ACCEPTED'
        ? { kind: 'ACCEPTED', providerRefundId: r.providerRefundId }
        : { kind: 'REJECTED', reason: r.reason };
    }
    if (refund.method === 'BANK' && refund.sourceIntentId) {
      const r = await ports.bank.refund({
        reference: refund.reference,
        sourcePaymentReference: refund.sourceIntentId,
        amount,
      });
      return r.status === 'ACCEPTED'
        ? { kind: 'ACCEPTED', providerRefundId: r.providerRefundId }
        : { kind: 'REJECTED', reason: r.reason };
    }
    return { kind: 'REJECTED', reason: 'no_provider_for_method' };
  } catch {
    return { kind: 'UNKNOWN' };
  }
}

/** Asks the provider about OUR reference (rule 7). A failed ask is NOT_FOUND-like: still unknown. */
export async function askProvider(
  ports: RefundPorts,
  refund: RefundRecord,
): Promise<ProviderAnswer> {
  try {
    return refund.method === 'CARD'
      ? await ports.card.getRefund(refund.reference)
      : await ports.bank.getRefund(refund.reference);
  } catch {
    return 'NOT_FOUND';
  }
}
