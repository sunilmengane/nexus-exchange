// story: P3-03 · 10 P-02, P-05..P-07 · 09 §10 ledger.hold · BR-WL-12 · BR-TR-16 · rule 1
// A hold reserves part of an account's balance (available = posted − held) until it is captured
// by a journal or released. Only accounts with a floor take holds (P3-03 decision 1): wallets
// (P-02, BR-WL-12) and payout prefunds (P-05). Checked here first, then by ledger.place_hold().
import { ACCOUNT_TEMPLATES, UUID_PATTERN, isAccountTemplate } from './chart';
import {
  LedgerRejection,
  MAX_MINOR,
  keyProblems,
  type LedgerAccountRef,
  type LedgerProblem,
} from './journal';

export interface HoldDraft {
  /** `{event_type}:{reference_id}[:{attempt}]`, as for journals: a replay returns the same hold. */
  readonly idempotencyKey: string;
  /** e.g. WALLET_HOLD (P-02), PAYOUT_HOLD (P-05). */
  readonly eventType: string;
  /** The tenant the hold is for (also for a prefund hold on a platform account); null = none. */
  readonly tenantId: string | null;
  readonly reference: { readonly type: string; readonly id: string };
  readonly account: LedgerAccountRef;
  /** Integer minor units in the account's currency (rule 1). */
  readonly amountMinor: bigint;
}

/** The template part of an account code (TEMPLATE[:dimension]:CCY). */
function templateOf(account: LedgerAccountRef): string {
  return account.code.split(':', 1)[0] ?? '';
}

/** True for accounts that may hold funds in reserve: those that may never go negative. */
export function takesHolds(account: LedgerAccountRef): boolean {
  const template = templateOf(account);
  if (!isAccountTemplate(template)) return false;
  const def = ACCOUNT_TEMPLATES[template];
  return 'noNegative' in def && def.noNegative === true;
}

/** Throws LedgerRejection listing every problem; the database repeats the checks under lock. */
export function validateHoldDraft(draft: HoldDraft): void {
  const problems: LedgerProblem[] = keyProblems(draft);
  const { account, amountMinor } = draft;

  if (draft.tenantId !== null && !UUID_PATTERN.test(draft.tenantId))
    problems.push({ reason: 'BAD_TENANT_ID' });
  if (typeof amountMinor !== 'bigint') problems.push({ reason: 'AMOUNT_NOT_MINOR_UNITS' });
  else if (amountMinor <= 0n) problems.push({ reason: 'AMOUNT_NOT_POSITIVE' });
  else if (amountMinor > MAX_MINOR) problems.push({ reason: 'AMOUNT_TOO_LARGE' });

  if (!takesHolds(account)) problems.push({ reason: 'HOLD_NOT_ALLOWED' });
  if (account.status !== 'ACTIVE') problems.push({ reason: 'ACCOUNT_NOT_ACTIVE' });
  if (
    account.scope !== 'PLATFORM' &&
    (draft.tenantId === null || account.tenantId !== draft.tenantId)
  )
    problems.push({ reason: 'ACCOUNT_OTHER_TENANT' });

  if (problems.length > 0) throw new LedgerRejection(problems);
}
