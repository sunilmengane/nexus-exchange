// story: C9-05, C12-01 · screen: W05 (docs/mockups/screens/W05-wallet.png, "Statements")
// The last twelve London months, newest first; each opens as a printable page or downloads as CSV.
import { recentStatementMonths } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Card, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import { StatementList } from '../../../components/wallet/statement-list';

export const metadata: Metadata = { title: t('statement.title') };
export const dynamic = 'force-dynamic';

export default function StatementsPage() {
  return (
    <>
      <PageHeader title={t('statement.title')} description={t('statement.description')} />
      <Card>
        <StatementList months={recentStatementMonths(new Date(), 12)} />
      </Card>
    </>
  );
}
