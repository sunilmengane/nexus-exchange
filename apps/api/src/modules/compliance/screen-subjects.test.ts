// story: P8-01 · BR-TR-20 · Fails closed: only clear answers for every subject are CLEAR.
import { describe, expect, it } from 'vitest';
import type { ScreeningPort } from '../integrations';
import { screenSubjects } from './screen-subjects';

const subjects = [
  { ref: 't:SENDER', name: 'Tunde Adebayo', country: 'GB' },
  { ref: 't:RECIPIENT', name: 'Test Okafor', country: 'NG' },
];
/** One answer per subject, in order; an Error is thrown. */
const port = (...answers: (string | Error)[]): ScreeningPort => ({
  screenPerson: async () => {
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return { outcome: next as 'CLEAR' };
  },
});
const down = new Error('provider down');

describe('screenSubjects (P8-01)', () => {
  it('is CLEAR only when every subject is', async () => {
    expect(await screenSubjects(port('CLEAR', 'CLEAR'), subjects)).toEqual({
      outcome: 'CLEAR',
      complete: true,
    });
  });

  it.each([
    ['sender', ['POTENTIAL_MATCH', 'CLEAR']],
    ['recipient', ['CLEAR', 'POTENTIAL_MATCH']],
  ])('is a potential match when the %s matches', async (_who, answers) => {
    expect(await screenSubjects(port(...answers), subjects)).toEqual({
      outcome: 'POTENTIAL_MATCH',
      complete: true,
    });
  });

  it.each([
    ['the other call fails', ['POTENTIAL_MATCH', down]],
    ['an earlier call failed', [down, 'POTENTIAL_MATCH']],
  ])('keeps a match when %s, marked incomplete', async (_label, answers) => {
    expect(await screenSubjects(port(...answers), subjects)).toEqual({
      outcome: 'POTENTIAL_MATCH',
      complete: false,
    });
  });

  it.each([
    ['an error', ['CLEAR', down]],
    ['an unknown answer', ['CLEAR', 'MAYBE']],
  ])('throws on %s without a match, never CLEAR', async (_label, answers) => {
    await expect(screenSubjects(port(...answers), subjects)).rejects.toThrow();
  });

  it('throws when there is nobody to screen', async () => {
    await expect(screenSubjects(port(), [])).rejects.toThrow();
  });
});
