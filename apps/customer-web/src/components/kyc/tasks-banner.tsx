// story: C3-04 · screens M07, /profile/documents (OQ-226) · What the customer is asked for, linked
// from home and from the wizard: a document goes to /profile/documents, a new ID check to the ID
// check itself (M05). It names the action only, never why (rule 12).
import { t } from '@nexus/i18n';
import { Alert } from '@nexus/ui';
import { FileUp } from 'lucide-react';
import NextLink from 'next/link';

export interface OpenKycTask {
  readonly id: string;
  readonly kind: string;
  readonly docType?: string | null | undefined;
}

const LINK =
  'bg-card text-foreground ml-auto shrink-0 rounded-[10px] border px-3 py-1.5 text-[13px] font-semibold';

export function KycTasksBanner({ tasks }: { tasks: readonly OpenKycTask[] }) {
  const upload = tasks.some((task) => task.kind === 'UPLOAD');
  const idCheck = tasks.some((task) => task.kind === 'ID_CHECK');
  if (!upload && !idCheck) return null;
  return (
    <Alert tone="info" className="mb-4">
      <FileUp aria-hidden="true" />
      <p>
        <strong>{t('kycDocs.banner.title')}</strong> {t('kycDocs.banner.body')}
      </p>
      {upload ? (
        <NextLink href="/profile/documents" className={LINK}>
          {t('limits.upgrade.sendDocuments')}
        </NextLink>
      ) : null}
      {idCheck ? (
        <NextLink href="/onboarding/kyc/document" className={LINK}>
          {t('kycDocs.idCheck')}
        </NextLink>
      ) : null}
    </Alert>
  );
}
