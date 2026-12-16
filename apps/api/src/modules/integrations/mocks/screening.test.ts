// story: P8-01 · 12 §6 · EC-ST-14 · The offline screening mock and which adapter the API uses.
import { describe, expect, it } from 'vitest';
import { MockInProductionError } from '../messaging';
import { screeningPort } from '../screening';
import { mockScreening } from './screening';

const screen = (name: string) =>
  mockScreening().screenPerson({ ref: 'ref-1', name, country: 'NG' });

describe('mock screening (12 §6)', () => {
  it.each(['Test Sanction', 'Ada Okafor SANCTION', '  Test   sanction  ', 'Sanction'])(
    'surname Sanction is a potential match: %s',
    async (name) => expect(await screen(name)).toEqual({ outcome: 'POTENTIAL_MATCH' }),
  );

  it.each(['Ada Okafor', 'Sanction Okafor', 'Ada Sanctions'])('%s is clear', async (name) => {
    expect(await screen(name)).toEqual({ outcome: 'CLEAR' });
  });

  it('a name that is empty is an error, never CLEAR', async () => {
    await expect(screen('   ')).rejects.toThrow();
  });

  it('EC-ST-14: the mock is refused in production, and there is no live adapter yet', () => {
    expect(() => screeningPort('mock', 'production')).toThrow(MockInProductionError);
    expect(() => screeningPort('live', 'preview')).toThrow(/no live screening adapter/);
    expect(() => screeningPort(undefined, undefined)).toThrow(/use mock/);
    expect(screeningPort('mock', 'preview')).toBeDefined();
  });
});
