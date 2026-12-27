// story: C3-02, C3-04 · 17 · BR-NT-01 · rules 5, 11, 12 · OQ-225 · A customer's messages about their
// verification: a request for a document (C3-04) and the outcome of raising a limit (C3-02). By
// email only, recorded and claimed like the transfer messages (transfer-notices.ts). The copy names
// no reason, reason code, template, review or compliance step (rule 12).
import type { NoticeChannel } from '@nexus/core';
import { t, type MessageKey } from '@nexus/i18n';
import type { Transaction } from '@nexus/db';
import { queueNotices, type PendingNotice, type TransferNoticeInput } from './transfer-notices';

export type KycNoticeKind = 'infoRequested' | 'upgradeApproved' | 'upgradeDeclined';

/** Which applicant event tells the customer what (null: nothing to tell). */
export function kycNotice(
  eventType: string,
  applicant: { kind: 'ONBOARDING' | 'TIER_UPGRADE' },
): KycNoticeKind | null {
  if (eventType === 'kyc_applicant.info_requested') return 'infoRequested';
  if (applicant.kind !== 'TIER_UPGRADE') return null; // OQ-225: onboarding outcomes come later
  if (eventType === 'kyc_applicant.approved') return 'upgradeApproved';
  if (eventType === 'kyc_applicant.rejected') return 'upgradeDeclined';
  return null;
}

/** The copy of one KYC notice (exported for the rule 12 copy check). */
export function renderKycNotice(
  kind: KycNoticeKind,
  values: { brand: string },
): { subject: string; text: string } {
  return {
    subject: t(`notify.kyc.${kind}.subject` as MessageKey, values),
    text: t(`notify.kyc.${kind}.email` as MessageKey, values),
  };
}

export function queueKycNotice(
  trx: Transaction<unknown>,
  input: {
    readonly tenantId: string;
    readonly eventId: string;
    readonly applicantId: string;
    readonly kind: KycNoticeKind;
    readonly brand: string;
    readonly person: TransferNoticeInput['person'];
    /** notify.email (Platform Off overrides everything, rule 10). */
    readonly emailOn: boolean;
  },
): Promise<{ pending: PendingNotice[]; claimedElsewhere: boolean }> {
  const channels: NoticeChannel[] = input.emailOn ? ['EMAIL'] : [];
  return queueNotices(trx, {
    tenantId: input.tenantId,
    eventId: input.eventId,
    aggregateId: input.applicantId,
    eventKey: `kyc.${input.kind}`,
    brand: input.brand,
    person: input.person,
    channels,
    render: () => renderKycNotice(input.kind, { brand: input.brand }),
  });
}
