// story: P8-01 · P11-02 (mock scenarios) · 12 §6 · rule 9 · Offline screening: nothing leaves the
// machine. Surname "Sanction" is a potential match; every other name is clear.
import type { ScreeningPort } from '../ports/screening';

export function mockScreening(): ScreeningPort {
  return {
    async screenPerson({ name }) {
      const surname = name.trim().split(/\s+/).at(-1)?.toLowerCase();
      if (!surname) throw new Error('mock screening: a name is required');
      return { outcome: surname === 'sanction' ? 'POTENTIAL_MATCH' : 'CLEAR' };
    },
  };
}
