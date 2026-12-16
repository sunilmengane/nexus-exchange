// story: P8-01 · BR-TR-20 · rule 9 · Screens the people it is given. It fails closed: CLEAR only
// when every one of them is clear. A match stands even if another check fails (the result is then
// incomplete); with no match, any failure or unknown answer throws.
import type { ScreeningPort, ScreeningRequest } from '../integrations';

export type CheckOutcome = 'CLEAR' | 'POTENTIAL_MATCH';

export interface SubjectsResult {
  readonly outcome: CheckOutcome;
  /** False when a match was found but not everyone could be screened. */
  readonly complete: boolean;
}

export async function screenSubjects(
  port: ScreeningPort,
  subjects: readonly ScreeningRequest[],
): Promise<SubjectsResult> {
  if (subjects.length === 0) throw new Error('screening: nobody to screen');
  let held = false;
  let failure: unknown;
  for (const subject of subjects) {
    try {
      const { outcome } = await port.screenPerson(subject);
      if (outcome === 'POTENTIAL_MATCH') held = true;
      else if (outcome !== 'CLEAR') throw new Error('screening: unknown outcome');
    } catch (error) {
      failure ??= error;
    }
  }
  if (held) return { outcome: 'POTENTIAL_MATCH', complete: failure === undefined };
  if (failure !== undefined) throw failure;
  return { outcome: 'CLEAR', complete: true };
}
