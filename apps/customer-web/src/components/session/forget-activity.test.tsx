// story: C2-08 · BR-SE-01 · The log-in page forgets the last activity time, so the idle guard of the
// next sign-in starts a new period (and a stale time from an old session never signs it out).
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ACTIVITY_KEY } from './idle-guard';
import { ForgetActivity } from './forget-activity';

afterEach(cleanup);

describe('ForgetActivity (C2-08)', () => {
  it('clears the stored activity time when the log-in page opens', () => {
    localStorage.setItem(ACTIVITY_KEY, String(Date.now() - 60 * 60_000));
    render(<ForgetActivity />);
    expect(localStorage.getItem(ACTIVITY_KEY)).toBeNull();
  });
});
