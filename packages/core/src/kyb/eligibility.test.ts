// story: C4-10, C4-11 · BR-KYB-06, BR-KYB-07, BR-KYB-09
import { describe, expect, it } from 'vitest';
import {
  type KybParty,
  isSignificantOwner,
  kybIneligibleReasons,
  mustVerify,
  peopleProgress,
  totalOwnershipPct,
} from './eligibility';

const ok = {
  companyType: 'LTD',
  companyStatus: 'ACTIVE',
  applicantIsDirector: true,
  hasLetterOfAuthority: false,
} as const;

describe('who can apply (BR-KYB-06, BR-KYB-07)', () => {
  it('an active Ltd with a director applying is eligible', () => {
    expect(kybIneligibleReasons(ok)).toEqual([]);
    expect(kybIneligibleReasons({ ...ok, companyType: 'LLP' })).toEqual([]);
  });

  it('other company forms wait until configuration allows them', () => {
    expect(kybIneligibleReasons({ ...ok, companyType: 'SOLE_TRADER' })).toEqual([
      'COMPANY_TYPE_NOT_SUPPORTED',
    ]);
    expect(
      kybIneligibleReasons({ ...ok, companyType: 'SOLE_TRADER' }, ['LTD', 'SOLE_TRADER']),
    ).toEqual([]);
  });

  it('a dissolved company is blocked (C4-01)', () => {
    expect(kybIneligibleReasons({ ...ok, companyStatus: 'DISSOLVED' })).toEqual([
      'COMPANY_NOT_ACTIVE',
    ]);
  });

  it('a non-director needs a letter of authority', () => {
    const notDirector = { ...ok, applicantIsDirector: false };
    expect(kybIneligibleReasons(notDirector)).toEqual(['APPLICANT_NOT_AUTHORISED']);
    expect(kybIneligibleReasons({ ...notDirector, hasLetterOfAuthority: true })).toEqual([]);
  });
});

const party = (over: Partial<KybParty>): KybParty => ({
  id: 'p',
  isDirector: false,
  ownershipPct: null,
  verification: 'NOT_STARTED',
  ...over,
});

describe('people who verify themselves (BR-KYB-09)', () => {
  it('25% exactly is significant, 24.99% is not', () => {
    expect(isSignificantOwner('25')).toBe(true);
    expect(isSignificantOwner('25.00')).toBe(true);
    expect(isSignificantOwner('24.99')).toBe(false);
    expect(isSignificantOwner(null)).toBe(false);
    expect(isSignificantOwner('abc')).toBe(false);
    expect(isSignificantOwner('100.001')).toBe(false);
  });

  it('every director and owner of 25% or more must verify', () => {
    expect(mustVerify(party({ isDirector: true }))).toBe(true);
    expect(mustVerify(party({ ownershipPct: '40' }))).toBe(true);
    expect(mustVerify(party({ ownershipPct: '10' }))).toBe(false);
  });

  it('tracks who is still outstanding', () => {
    const progress = peopleProgress([
      party({ id: 'a', isDirector: true, ownershipPct: '60', verification: 'VERIFIED' }),
      party({ id: 'b', ownershipPct: '40', verification: 'INVITED' }),
      party({ id: 'c', ownershipPct: '0' }),
    ]);
    expect(progress).toEqual({ required: 2, verified: 1, outstanding: ['b'] });
  });

  it('adds declared ownership exactly', () => {
    expect(
      totalOwnershipPct([party({ ownershipPct: '33.33' }), party({ ownershipPct: '66.67' })]),
    ).toBe('100.00');
  });
});
