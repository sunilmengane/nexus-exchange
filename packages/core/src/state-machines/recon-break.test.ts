// story: P13-02 · rule 3 · 09 §12 recon.break
import { describe, expect, it } from 'vitest';
import { RECON_BREAK_STATUSES, canTransitionReconBreak, reconBreakTransition } from './recon-break';

describe('P13-02 reconciliation break state machine', () => {
  it('allows exactly OPEN -> RESOLVED | WRITTEN_OFF', () => {
    const allowed: string[] = [];
    for (const from of RECON_BREAK_STATUSES) {
      for (const to of RECON_BREAK_STATUSES) {
        if (canTransitionReconBreak(from, to)) allowed.push(`${from}>${to}`);
      }
    }
    expect(allowed.sort()).toEqual(['OPEN>RESOLVED', 'OPEN>WRITTEN_OFF']);
  });

  it('names the outbox event, and refuses anything else', () => {
    expect(reconBreakTransition('OPEN', 'RESOLVED')).toEqual({
      from: 'OPEN',
      to: 'RESOLVED',
      outboxEvent: 'recon_break.resolved',
    });
    expect(() => reconBreakTransition('RESOLVED', 'OPEN')).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
    );
  });
});
