// story: C4-12 · BR-KYB-10 · Checks on a business document the moment it arrives, so the business
// sees plain-language problems at once (B03). The limits are per document type (document.doc_type:
// allowed_mime, max_size_bytes, has_expiry) and the catalogue's maximum age, never hard-coded here.

export interface DocTypeRules {
  readonly allowedMime: readonly string[];
  readonly maxSizeBytes: number;
  /** e.g. proof of address: dated within 3 months (BR-KYB-10). Null when age does not matter. */
  readonly maxAgeMonths: number | null;
  /** The document carries an expiry date, which must not have passed. */
  readonly hasExpiry: boolean;
}

export interface UploadFacts {
  readonly mime: string;
  readonly sizeBytes: number;
  /** ISO date the document was issued or dated (YYYY-MM-DD), when the business gave one. */
  readonly issuedOn: string | null;
  /** ISO expiry date (YYYY-MM-DD), when the document has one. */
  readonly expiresOn: string | null;
}

/** i18n keys `kyb.upload.problem.*` on B03. */
export type UploadProblem =
  | 'FILE_TYPE_NOT_ALLOWED'
  | 'FILE_TOO_LARGE'
  | 'FILE_EMPTY'
  | 'DATE_REQUIRED'
  | 'TOO_OLD'
  | 'DATED_IN_FUTURE'
  | 'EXPIRY_REQUIRED'
  | 'EXPIRED';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIsoDate(value: string): { y: number; m: number; d: number } | null {
  const match = ISO_DATE.exec(value);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return { y, m, d };
}

/** The same calendar day `months` earlier, clamped to the month's last day (31 May - 3 = 28/29 Feb). */
export function monthsBefore(isoDate: string, months: number): string {
  const p = parseIsoDate(isoDate);
  if (!p) throw new RangeError('not an ISO date');
  const index = p.y * 12 + (p.m - 1) - months;
  const y = Math.floor(index / 12);
  const m = index - y * 12 + 1;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const d = Math.min(p.d, lastDay);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Every problem with this upload, empty when it passes. `today` is the London date (YYYY-MM-DD). */
export function checkUpload(
  rules: DocTypeRules,
  facts: UploadFacts,
  today: string,
): UploadProblem[] {
  const problems: UploadProblem[] = [];
  if (!rules.allowedMime.includes(facts.mime)) problems.push('FILE_TYPE_NOT_ALLOWED');
  if (facts.sizeBytes <= 0) problems.push('FILE_EMPTY');
  else if (facts.sizeBytes > rules.maxSizeBytes) problems.push('FILE_TOO_LARGE');

  if (rules.maxAgeMonths !== null) {
    if (facts.issuedOn === null || !parseIsoDate(facts.issuedOn)) problems.push('DATE_REQUIRED');
    else if (facts.issuedOn > today) problems.push('DATED_IN_FUTURE');
    else if (facts.issuedOn < monthsBefore(today, rules.maxAgeMonths)) problems.push('TOO_OLD');
  }
  if (rules.hasExpiry) {
    if (facts.expiresOn === null || !parseIsoDate(facts.expiresOn))
      problems.push('EXPIRY_REQUIRED');
    else if (facts.expiresOn < today) problems.push('EXPIRED');
  }
  return problems;
}
