// story: C11-04 · 07 §1.1 · 11 §5 (actions) · rules 12, 14 · Every state of 07 §1.1 has the customer
// label the spec gives it, and an action list (empty where the customer has nothing to do). The table
// is read from the spec itself, so the code and the spec cannot drift apart.
import {
  CUSTOMER_TRANSFER_ACTIONS,
  TRANSFER_STATUSES,
  customerActionsFor,
  customerStatusView,
  isOnItsWay,
} from '@nexus/core';
import { t } from '@nexus/i18n';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SPEC = fileURLToPath(
  new URL('../../../../../docs/specs/07-state-machines.md', import.meta.url),
);

/** `| `STATE` | meaning | label | terminal |` rows of 07 §1.1. */
function specLabels(): Map<string, string> {
  const text = readFileSync(SPEC, 'utf8');
  const section = text.slice(text.indexOf('### 1.1 States'), text.indexOf('### 1.2 Transitions'));
  const rows = [...section.matchAll(/^\| `([A-Z_]+)` \| [^|]+ \| ([^|]+) \|/gm)];
  return new Map(rows.map((r) => [r[1] ?? '', (r[2] ?? '').trim()]));
}

describe('customer view of every transfer state (07 §1.1)', () => {
  it('every state in 07 §1.1 has a customer label and an action list', () => {
    const spec = specLabels();
    expect([...spec.keys()].sort()).toEqual([...TRANSFER_STATUSES].sort());
    for (const status of TRANSFER_STATUSES) {
      const label = t(`transfer.status.${customerStatusView(status).label}`);
      expect([status, label]).toEqual([status, spec.get(status)]);
      const actions = customerActionsFor(status);
      expect(Array.isArray(actions)).toBe(true);
      for (const a of actions) expect(CUSTOMER_TRANSFER_ACTIONS).toContain(a);
    }
  });

  it('C11-04 the states that need the customer offer a way out, and only they do', () => {
    for (const status of TRANSFER_STATUSES) {
      const offers = customerActionsFor(status).length > 0;
      expect([status, offers]).toEqual([status, customerStatusView(status).needsCustomer]);
    }
    expect(customerActionsFor('AWAITING_TOP_UP')).toEqual(['REFUND']);
    expect(customerActionsFor('REQUOTE_REQUIRED')).toEqual(['ACCEPT_REQUOTE', 'REFUND']);
    expect(customerActionsFor('PAYOUT_FAILED')).toEqual(['CORRECT_RECIPIENT', 'REFUND']);
    expect(customerActionsFor('RETURNED')).toEqual(['CORRECT_RECIPIENT', 'REFUND']);
  });

  it('Review-5 a held, rejected or frozen transfer offers nothing and reads Under review or Cancelled', () => {
    for (const status of ['ON_HOLD', 'FROZEN', 'REJECTED'] as const) {
      expect(customerActionsFor(status)).toEqual([]);
      expect(t(`transfer.status.${customerStatusView(status).label}`)).toMatch(
        /^(Under review|Cancelled)$/,
      );
    }
  });

  it('Review-5 held and frozen are both "on its way": the same expected-by and taking-longer notice', () => {
    expect(isOnItsWay('ON_HOLD')).toBe(true);
    expect(isOnItsWay('FROZEN')).toBe(true);
    // Exactly the funded states the customer sees as on its way (and nothing they must answer).
    const onItsWay = TRANSFER_STATUSES.filter(isOnItsWay);
    expect(onItsWay).toEqual([
      'FUNDS_RECEIVED',
      'SCREENING',
      'ON_HOLD',
      'READY_FOR_FX',
      'FX_BOOKED',
      'AWAITING_LIQUIDITY',
      'PAYOUT_SUBMITTED',
      'PAYOUT_PENDING_CONFIRMATION',
      'FROZEN',
    ]);
    for (const s of onItsWay) expect(customerActionsFor(s)).toEqual([]);
  });
});
