// story: C8-02, C7-08 · screens W06, M24 · 11 §3 (POST /v1/customer/transfers/{id}/payment) ·
// 07 §1.2 · BR-PI-07, BR-QT-06, BR-TR-01 · EC-PI-08 · rules 4, 5, 8, 10, 13
// The pay step for a transfer by debit card. One transaction locks the transfer (the same lock
// cancel takes, so the two cannot pass each other), checks it may be paid and that no other payment
// is live, takes the amount from the transfer (never from the client) and creates the payment
// intent. The payments module does the rest; the transfer moves when the payment event arrives.
// A payment left at 3-D Secure is resumed: the same page is returned, no second intent.
import { AppError, type Money } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { AuditRequestMeta } from '../audit';
import { sendingProfile } from '../customers';
import type { CardPort } from '../integrations';
import {
  hasLivePayment,
  pendingChallenge,
  startCardPayment,
  type CardChoice,
  type CardPaymentOutcome,
} from '../payments';
import type { SettingsService } from '../platform-settings';
import { quoteLockExpiresAt } from '../pricing';
import { listVerifiedDomains } from '../tenancy';
import type { TenantKeys } from '../../security';

export interface PayTransferDeps {
  readonly card: CardPort;
  readonly settings: Pick<SettingsService, 'get'>;
  /** CONNECTOR_MODE: `mock` allows the local-development return URLs (OQ-73). */
  readonly connectorMode?: string | undefined;
  readonly now?: () => Date;
}

/** Spends the person's step-up token in the caller's transaction (http/step-up.ts, P1-03). */
type StepUp = (trx: Transaction<unknown>) => Promise<void>;

type Run = <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) => Promise<T>;

/** Thrown out of the intent transaction (nothing written) to hand back the open 3-D Secure page. */
class ResumeChallenge extends Error {
  constructor(readonly challenge: { paymentIntentId: string; redirectUrl: string }) {
    super('resume 3-D Secure');
  }
}

/** Locks the transfer and returns what to charge, or refuses. */
async function claimForCardPayment(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  now: Date,
  stepUp: StepUp,
): Promise<Money> {
  const { rows } = await sql<{
    status: string;
    quote_id: string;
    total_minor: string;
    send_currency: Money['currency'];
    pay_in_method: string;
  }>`
    select status, quote_id, total_minor::text as total_minor, send_currency, pay_in_method
    from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid
      and customer_id = ${ctx.customerId ?? null}::uuid
    for update`.execute(trx);
  const t = rows[0];
  if (!t) throw new AppError('NOT_FOUND');
  const profile = await sendingProfile(trx, ctx.customerId ?? '');
  if (profile?.status === 'FROZEN') throw new AppError('CUSTOMER_FROZEN');
  if (profile?.status !== 'ACTIVE') throw new AppError('CUSTOMER_NOT_ACTIVE');
  if (t.status !== 'AWAITING_PAYMENT') {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: 'this transfer cannot be paid now' });
  }
  const challenge = await pendingChallenge(trx, ctx.tenantId, transferId);
  if (!challenge && (await hasLivePayment(trx, ctx.tenantId, transferId))) {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: 'a payment is already in progress' });
  }
  if (t.pay_in_method !== 'CARD') throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
  const lockEnds = await quoteLockExpiresAt(trx, ctx.tenantId, t.quote_id);
  if (!lockEnds || lockEnds <= now) throw new AppError('QUOTE_EXPIRED');
  // P1-03 (OQ-72): every check has passed, so the step-up token is spent here, in the transaction
  // that creates the payment: a refusal above, or a failure below, leaves the token usable.
  await stepUp(trx);
  if (challenge) throw new ResumeChallenge(challenge);
  return { minor: BigInt(t.total_minor), currency: t.send_currency };
}

export async function payTransferByCard(
  deps: PayTransferDeps,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  input: {
    readonly transferId: string;
    readonly card: CardChoice;
    readonly returnUrl: string;
    /** Called once the transfer may be paid; throws when there is no valid step-up token. */
    readonly stepUp: StepUp;
  },
  run: Run,
): Promise<CardPaymentOutcome> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  if (!(await deps.settings.get('payin.card'))) throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
  const now = deps.now ?? (() => new Date());
  // OQ-73: where 3-D Secure may send the customer back to.
  const domains = await run((trx) => listVerifiedDomains(trx, ctx.tenantId));
  try {
    return await startCardPayment(
      deps.card,
      ctx,
      meta,
      {
        purpose: 'TRANSFER',
        purposeId: input.transferId,
        amount: (trx) => claimForCardPayment(trx, ctx, input.transferId, now(), input.stepUp),
        card: input.card,
        returnUrl: input.returnUrl,
        returnUrlPolicy: { domains, localDevelopment: deps.connectorMode === 'mock' },
      },
      {
        creditAllowed: await deps.settings.get('payin.credit'),
        declinesBeforeBlock: await deps.settings.get('limits.card_declines_block'),
      },
      run,
      now,
    );
  } catch (error) {
    if (error instanceof ResumeChallenge) return { status: 'REQUIRES_ACTION', ...error.challenge };
    throw error;
  }
}
