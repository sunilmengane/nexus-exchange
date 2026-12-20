// story: P1-03 · 11 §1, §3 (🔐, STEP_UP_REQUIRED, X-Step-Up-Token) · 13 §2 · OQ-72, OQ-80 · rule 11
// What a 🔐 route calls. The route does its own permission and request checks first, then runs its
// work through requireStepUp(): the work asks `check(trx)` at the point where it is sure it will go
// ahead (after its own state checks) and in the same transaction that does the write, so a refusal or
// a failure later rolls the token's spending back. Without a valid token the transaction is undone,
// a challenge is made (a code goes to the person's email) and the answer is 403 STEP_UP_REQUIRED
// with the challenge id and the methods. The client verifies the code at POST /v1/me/step-up/{id}/verify
// and repeats the request with the token in X-Step-Up-Token.
import { AppError } from '@nexus/core';
import type { TenantContext, Transaction } from '@nexus/db';
import type { Context } from 'hono';
import type { StepUpService, StepUpSummary } from '../modules/identity';
import type { AppEnv } from './context';

export const STEP_UP_HEADER = 'X-Step-Up-Token';

/** Thrown by check() when there is no valid token; turned into the 403 once the work has unwound. */
class StepUpMissing extends Error {
  constructor() {
    super('step-up required');
    this.name = 'StepUpMissing';
  }
}

export type StepUpCheck = (trx: Transaction<unknown>) => Promise<void>;

/**
 * Runs `work` for a 🔐 action. `action` names the exact thing being done, including the record
 * (e.g. `transfer.pay:<id>`): a token is good for that and nothing else. Without a configured
 * service the action is refused (503), never allowed.
 */
export async function requireStepUp<T>(
  c: Context<AppEnv>,
  service: StepUpService | undefined,
  ctx: TenantContext,
  action: string,
  work: (check: StepUpCheck) => Promise<T>,
  /**
   * What the emailed code says it is for (13 §2 dynamic linking), looked up only when a challenge
   * is made. If it fails the code is still sent, without the summary: the token stays bound to the
   * exact action either way.
   */
  summarise?: () => Promise<StepUpSummary | undefined>,
): Promise<T> {
  if (!service) throw new AppError('PROVIDER_UNAVAILABLE');
  const token = c.req.header(STEP_UP_HEADER);
  const check: StepUpCheck = async (trx) => {
    if (!token || !(await service.consume(trx, ctx, token, action))) throw new StepUpMissing();
  };
  try {
    return await work(check);
  } catch (error) {
    if (!(error instanceof StepUpMissing)) throw error;
    // The work's transaction has ended (nothing of it is kept): now there is a connection to spare.
    const summary = await summarise?.().catch(() => undefined);
    const { challengeId, methods } = await service.begin(ctx, c.get('ctx'), action, summary);
    throw new AppError('STEP_UP_REQUIRED', { extra: { challengeId, methods } });
  }
}
