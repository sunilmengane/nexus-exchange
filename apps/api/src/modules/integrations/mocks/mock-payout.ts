// story: P4-01 · 12 §6 · rule 9 · Offline payout partner: nothing leaves the machine. A payout
// succeeds `delaySeconds` after it was accepted. Magic amounts (12 §6), on the minor units:
//   ending 13  refused (invalid account)
//   ending 99  unknown answer, then success on the second status check
//   ending 77  success, then RETURNED a minute after the success (12 §6)
// and one magic account (OQ-102): an account number ending 0013 is refused (invalid account) whatever
// the amount. The website cannot reach a kobo ending of 13 at the seeded rate (1,976.00 is a whole
// number of naira per pound), and a corrected recipient gets the same amount, so the demo's failed
// payout uses this account and the correction to any other account is paid.
// With a directory, payouts are kept in one file each and survive a restart of the local API;
// without one they live as long as the instance. The fee is the ₦50.00 of the worked example in
// 10 §3: mock configuration only, never a tariff.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PayoutPort, PayoutStatus } from '../ports/payout';

export const MOCK_PAYOUT_PARTNER = 'MOCKPAY';
export const MOCK_PAYOUT_DELAY_SECONDS = 10;
/** 12 §6: ending 77 comes back a minute after it was paid. */
export const MOCK_RETURN_AFTER_SECONDS = 60;
const MOCK_FEE_MINOR: Readonly<Record<string, bigint>> = { NGN: 5000n };

export interface MockPayoutOptions {
  readonly partner?: string;
  readonly delaySeconds?: number;
  readonly dir?: string;
  /** Test seam, epoch milliseconds. */
  readonly now?: () => number;
}

interface MockPayout {
  outcome: 'OK' | 'REJECTED' | 'UNKNOWN' | 'RETURNED';
  acceptedAt: number;
  checks: number;
}

export function mockPayout(options: MockPayoutOptions = {}): PayoutPort {
  const {
    partner = MOCK_PAYOUT_PARTNER,
    delaySeconds = MOCK_PAYOUT_DELAY_SECONDS,
    dir,
    now = Date.now,
  } = options;
  const memory = new Map<string, MockPayout>();
  const hash = (ref: string) => createHash('sha256').update(ref).digest('hex');
  const file = (ref: string) => join(dir ?? '', `${hash(ref)}.json`);

  const load = (ref: string): MockPayout | undefined => {
    if (!dir) return memory.get(ref);
    try {
      return JSON.parse(readFileSync(file(ref), 'utf8')) as MockPayout;
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return undefined;
      throw error;
    }
  };
  const save = (ref: string, payout: MockPayout) => {
    if (!dir) {
      memory.set(ref, payout);
      return;
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(file(ref), JSON.stringify(payout));
  };

  const answer = (ref: string, outcome: MockPayout['outcome']) => ({
    status:
      outcome === 'OK' || outcome === 'RETURNED'
        ? ('ACCEPTED' as const)
        : outcome === 'REJECTED'
          ? ('REJECTED' as const)
          : ('UNKNOWN' as const),
    partnerRef: `MOCKPO-${hash(ref).slice(0, 16)}`,
  });

  return {
    partner,
    statusCheckSeconds: Math.max(1, Math.min(5, delaySeconds)),
    returnWatchSeconds: delaySeconds + MOCK_RETURN_AFTER_SECONDS + 1,
    fee: ({ currency }) => ({ minor: MOCK_FEE_MINOR[currency] ?? 0n, currency }),
    async submit({ payoutRef, amount, recipient }) {
      // The reference is the idempotency key: the same one never pays twice.
      const known = load(payoutRef);
      if (known) return answer(payoutRef, known.outcome);
      const ending = amount.minor % 100n;
      const outcome =
        ending === 13n || recipient.accountNumber.endsWith('0013')
          ? 'REJECTED'
          : ending === 99n
            ? 'UNKNOWN'
            : ending === 77n
              ? 'RETURNED'
              : 'OK';
      save(payoutRef, { outcome, acceptedAt: now(), checks: 0 });
      return answer(payoutRef, outcome);
    },
    async getStatus(payoutRef): Promise<PayoutStatus> {
      const p = load(payoutRef);
      if (!p) return 'NOT_FOUND';
      if (p.outcome === 'REJECTED') return 'FAILED';
      if (p.outcome === 'UNKNOWN') {
        save(payoutRef, { ...p, checks: p.checks + 1 });
        return p.checks + 1 >= 2 ? 'SUCCEEDED' : 'PENDING';
      }
      const paidAt = p.acceptedAt + delaySeconds * 1000;
      if (now() < paidAt) return 'PENDING';
      return p.outcome === 'RETURNED' && now() >= paidAt + MOCK_RETURN_AFTER_SECONDS * 1000
        ? 'RETURNED'
        : 'SUCCEEDED';
    },
  };
}
