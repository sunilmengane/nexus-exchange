// story: C3-01 · screen M07 · "Verifying…" while the ID provider and our checks answer.
import { t } from '@nexus/i18n';
import type { Metadata } from 'next';
import { VerifyingPoll } from '../../../../../components/kyc/verifying';

export const metadata: Metadata = { title: t('kyc.verifying.heading') };

export default function VerifyingPage() {
  return <VerifyingPoll />;
}
