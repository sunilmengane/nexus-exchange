// story: C3-04, C3-02 · screen: /profile/documents (23 §2 route map; no mockup, built from the design
// system) · 11 §3.2 GET /customer/kyc/tasks · What the customer is asked to send: the document only,
// never the reason or the reviewer's note (rule 12). Uploads go through the scan (TaskUpload); a new
// ID check is done in the ID check itself (M05, /onboarding/kyc/document). Design tokens and i18n keys only (rule 14).
import { t } from '@nexus/i18n';
import { Card, CardDescription, CardTitle, PageHeader, buttonVariants } from '@nexus/ui';
import NextLink from 'next/link';
import type { Metadata } from 'next';
import { TaskUpload } from '../../../../components/kyc/task-upload';
import { listKycTasks } from '../../../../lib/api/account-source';

export const metadata: Metadata = { title: t('kycDocs.title') };
export const dynamic = 'force-dynamic';

export default async function DocumentsPage() {
  const tasks = await listKycTasks();
  return (
    <>
      <PageHeader title={t('kycDocs.title')} description={t('kycDocs.description')} />
      {tasks.length === 0 ? (
        <Card>
          <p className="text-sm">{t('kycDocs.none')}</p>
        </Card>
      ) : (
        <ul className="grid gap-3.5">
          {tasks.map((task) => (
            <li key={task.id}>
              <Card>
                <section aria-labelledby={`task-${task.id}`}>
                  {task.kind === 'UPLOAD' && task.docType ? (
                    <>
                      <CardTitle id={`task-${task.id}`} className="text-base">
                        {t(`kycDocs.doc.${task.docType}`)}
                      </CardTitle>
                      <CardDescription>{t(`kycDocs.doc.${task.docType}.body`)}</CardDescription>
                      <TaskUpload taskId={task.id} document={t(`kycDocs.doc.${task.docType}`)} />
                    </>
                  ) : (
                    <>
                      <CardTitle id={`task-${task.id}`} className="text-base">
                        {t('kycDocs.idCheck')}
                      </CardTitle>
                      <CardDescription>{t('kycDocs.idCheck.body')}</CardDescription>
                      <NextLink
                        href="/onboarding/kyc/document"
                        className={buttonVariants({ className: 'mt-3' })}
                      >
                        {t('kycDocs.idCheck')}
                      </NextLink>
                    </>
                  )}
                </section>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
