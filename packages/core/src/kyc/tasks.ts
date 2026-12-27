// story: C3-04, C3-02 · 06 §6.1 · BR-KYC-03 · 25 kyc.poa · OQ-220, OQ-222 · What a customer is asked
// for: the task an information request template stands for, and the documents of the next tier.
// The customer sees the document asked for, never why (rule 12).

export const KYC_TASK_DOC_TYPES = ['PROOF_OF_ADDRESS', 'PROOF_OF_INCOME'] as const;
export type KycTaskDocType = (typeof KYC_TASK_DOC_TYPES)[number];

export type KycTaskKind = 'UPLOAD' | 'ID_CHECK';

export interface KycTaskSpec {
  readonly kind: KycTaskKind;
  readonly docType: KycTaskDocType | null;
}

/**
 * OQ-220: proof of address is uploaded on the website (C3-04); the other templates are answered by
 * taking the ID check again in the provider's SDK (C3-01), shown as one task.
 */
export function kycTaskOfTemplate(templateKey: string): KycTaskSpec | null {
  switch (templateKey) {
    case 'kyc.info.proof_of_address':
      return { kind: 'UPLOAD', docType: 'PROOF_OF_ADDRESS' };
    case 'kyc.info.clearer_document':
    case 'kyc.info.other_document':
    case 'kyc.info.new_selfie':
      return { kind: 'ID_CHECK', docType: null };
    default:
      return null;
  }
}

export type UpgradeTier = 'T2' | 'T3';

/** C3-02: one tier up at a time, for a verified person (T0 verifies first; T3 is the top). */
export function nextKycTier(tier: string | null): UpgradeTier | null {
  if (tier === 'T1') return 'T2';
  if (tier === 'T2') return 'T3';
  return null;
}

/**
 * 06 §6.1 (OQ-222): T2 = T1 + proof of address (while `kyc.poa` is on) + occupation (asked in the
 * wizard); T3 = T2 + proof of income or bank statements. Each document is asked again for the
 * upgrade, so the reviewer sees a current one.
 */
export function upgradeRequirements(
  target: UpgradeTier,
  settings: { readonly poa: boolean },
): KycTaskDocType[] {
  const out: KycTaskDocType[] = settings.poa ? ['PROOF_OF_ADDRESS'] : [];
  if (target === 'T3') out.push('PROOF_OF_INCOME');
  return out;
}
