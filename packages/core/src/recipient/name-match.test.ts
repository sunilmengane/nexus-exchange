// story: C6-02 · BR-RC-03, BR-RC-09
import { describe, expect, it } from 'vitest';
import { nameMatchOutcome, nameMatchScore } from './name-match';

describe('nameMatchScore (BR-RC-03)', () => {
  it('is 1 for the same name in another order, case or accent', () => {
    expect(nameMatchScore('Tunde Adebayo', 'ADEBAYO TUNDE')).toBe(1);
    expect(nameMatchScore('Chídí Okafor', 'CHIDI OKAFOR')).toBe(1);
  });

  it('verifies a small typo or an extra middle name', () => {
    expect(nameMatchOutcome(nameMatchScore('Tunde Adebayo', 'TUNDE ADEBAYOH'))).toBe('VERIFIED');
    expect(nameMatchOutcome(nameMatchScore('Tunde Adebayo', 'TUNDE OLUWASEUN ADEBAYO'))).toBe(
      'VERIFIED',
    );
  });

  it('BR-RC-09: a different person is a mismatch; nothing typed scores 0', () => {
    expect(nameMatchOutcome(nameMatchScore('Tunde Adebayo', 'NGOZI EZE'))).toBe('MISMATCH');
    expect(nameMatchScore('', 'NGOZI EZE')).toBe(0);
  });

  it('a shared surname with another first name lands in between (customer confirms)', () => {
    expect(nameMatchOutcome(nameMatchScore('Kunle Adebayo', 'MAMA ADEBAYO'))).toBe('PARTIAL');
  });
});
