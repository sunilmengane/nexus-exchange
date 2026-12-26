// story: C9-05 · OWASP CSV injection · The statement CSV never hands a spreadsheet a formula.
import { describe, expect, it } from 'vitest';
import { csvCell } from './customer-statements';

describe('csvCell (C9-05)', () => {
  it.each(['=1+1', '+1', '-1', '@SUM(A1)', '|cmd', '  =1+1', ' \t+1', '\tx', '\rx', '\nx'])(
    'a cell a spreadsheet could run is defused: %j',
    (value) => {
      expect(csvCell(value).startsWith(`"'`)).toBe(true);
    },
  );

  it('plain cells are quoted, quotes doubled', () => {
    expect(csvCell('Top up')).toBe('"Top up"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('£1,234.56')).toBe('"£1,234.56"');
  });
});
