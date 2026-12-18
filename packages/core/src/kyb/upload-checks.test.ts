// story: C4-12 · BR-KYB-10
import { describe, expect, it } from 'vitest';
import { type DocTypeRules, checkUpload, monthsBefore } from './upload-checks';

const proofOfAddress: DocTypeRules = {
  allowedMime: ['application/pdf', 'image/jpeg', 'image/png'],
  maxSizeBytes: 10 * 1024 * 1024,
  maxAgeMonths: 3,
  hasExpiry: false,
};
const fine = { mime: 'application/pdf', sizeBytes: 1000, issuedOn: '2026-11-01', expiresOn: null };
const today = '2026-12-06';

describe('upload checks on arrival (BR-KYB-10)', () => {
  it('a recent PDF passes', () => {
    expect(checkUpload(proofOfAddress, fine, today)).toEqual([]);
  });

  it('refuses other file types and files over the limit', () => {
    expect(checkUpload(proofOfAddress, { ...fine, mime: 'image/gif' }, today)).toEqual([
      'FILE_TYPE_NOT_ALLOWED',
    ]);
    expect(
      checkUpload(proofOfAddress, { ...fine, sizeBytes: 10 * 1024 * 1024 + 1 }, today),
    ).toEqual(['FILE_TOO_LARGE']);
    expect(checkUpload(proofOfAddress, { ...fine, sizeBytes: 0 }, today)).toEqual(['FILE_EMPTY']);
  });

  it('proof of address must be dated within 3 months', () => {
    expect(checkUpload(proofOfAddress, { ...fine, issuedOn: '2026-09-06' }, today)).toEqual([]);
    expect(checkUpload(proofOfAddress, { ...fine, issuedOn: '2026-09-05' }, today)).toEqual([
      'TOO_OLD',
    ]);
    expect(checkUpload(proofOfAddress, { ...fine, issuedOn: null }, today)).toEqual([
      'DATE_REQUIRED',
    ]);
    expect(checkUpload(proofOfAddress, { ...fine, issuedOn: '2026-12-07' }, today)).toEqual([
      'DATED_IN_FUTURE',
    ]);
  });

  it('a document with an expiry date must not have expired', () => {
    const rules = { ...proofOfAddress, maxAgeMonths: null, hasExpiry: true };
    expect(checkUpload(rules, { ...fine, expiresOn: '2026-12-06' }, today)).toEqual([]);
    expect(checkUpload(rules, { ...fine, expiresOn: '2026-12-05' }, today)).toEqual(['EXPIRED']);
    expect(checkUpload(rules, { ...fine, expiresOn: '2026-02-30' }, today)).toEqual([
      'EXPIRY_REQUIRED',
    ]);
  });

  it('months are calendar months, clamped at month end', () => {
    expect(monthsBefore('2026-05-31', 3)).toBe('2026-02-28');
    expect(monthsBefore('2026-01-15', 3)).toBe('2025-10-15');
  });
});
