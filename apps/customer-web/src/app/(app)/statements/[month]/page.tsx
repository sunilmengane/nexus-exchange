// story: C9-05, C12-01 · screen: W05 statement (printable) · 10 §5 · rule 12
// One month's statement from GET /v1/customer/statements. A month that is not valid or has not
// started is the not-found page.
import { parseStatementMonth } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Button, PageHeader } from '@nexus/ui';
import { Download } from 'lucide-react';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { notFound } from 'next/navigation';
import { StatementPrintButton } from '../../../../components/wallet/statement-print-button';
import { StatementView, monthLabel } from '../../../../components/wallet/statement-view';
import { getStatement } from '../../../../lib/api/wallet-source';

export const metadata: Metadata = { title: t('statement.title') };
export const dynamic = 'force-dynamic';

export default async function StatementPage({ params }: { params: Promise<{ month: string }> }) {
  const month = parseStatementMonth((await params).month);
  const statement = month ? await getStatement(month) : null;
  if (!month || !statement) notFound();
  return (
    <>
      <PageHeader
        title={t('statement.pageTitle', { month: monthLabel(month) })}
        actions={
          <div className="flex gap-2 print:hidden">
            <Button asChild variant="ghost">
              <NextLink href="/statements">{t('statement.back')}</NextLink>
            </Button>
            <Button asChild variant="outline">
              <a href={`/api/statements/${month}`} download>
                <Download aria-hidden="true" />
                {t('statement.csv')}
              </a>
            </Button>
            <StatementPrintButton />
          </div>
        }
      />
      <StatementView statement={statement} />
    </>
  );
}
