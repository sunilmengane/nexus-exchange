// story: C6-01, C7-05 · 07 §7 · CLAUDE.md rule 12
import { describe, expect, it } from 'vitest';
import { RECIPIENT_STATUSES, customerRecipientView, isRecipientStatus } from './status';

describe('customer recipient view (07 §7)', () => {
  it('maps every recipient state', () => {
    expect(RECIPIENT_STATUSES).toHaveLength(9);
    for (const s of RECIPIENT_STATUSES) expect(customerRecipientView(s)).toBeDefined();
  });

  it('C7-05: only verified or active recipients can be paid', () => {
    const payable = RECIPIENT_STATUSES.filter((s) => customerRecipientView(s).canSend);
    expect(payable).toEqual(['VERIFIED', 'ACTIVE']);
  });

  it('shows a name check in progress as "being checked"', () => {
    expect(customerRecipientView('PENDING_VERIFICATION')).toEqual({
      label: 'beingChecked',
      tone: 'warning',
      canSend: false,
    });
  });

  it('rule 12: a sanctions block looks exactly like a deleted recipient', () => {
    expect(customerRecipientView('BLOCKED')).toEqual(customerRecipientView('DELETED'));
    expect(customerRecipientView('BLOCKED').label).toBe('unavailable');
  });

  it('recognises valid states only', () => {
    expect(isRecipientStatus('ACTIVE')).toBe(true);
    expect(isRecipientStatus('active')).toBe(false);
  });
});
