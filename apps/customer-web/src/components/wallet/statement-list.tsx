// story: C9-05, C12-01 · screens W05, M21 · One row per month, newest first ("November 2026 (so
// far)" for the running month): view and print it, or download it as CSV.
import { t } from '@nexus/i18n';
import { Button } from '@nexus/ui';
import { Download } from 'lucide-react';
import NextLink from 'next/link';
import { monthLabel } from './statement-view';

export function StatementList({ months }: { months: readonly string[] }) {
  return (
    <ul className="divide-y">
      {months.map((month, i) => {
        const label = monthLabel(month);
        return (
          <li key={month} className="flex items-center gap-2 py-2.5">
            <span className="text-muted-foreground flex-1 text-sm">
              {i === 0 ? t('statement.soFar', { month: label }) : label}
            </span>
            <Button asChild variant="outline" size="sm">
              <NextLink href={`/statements/${month}`}>{t('statement.view')}</NextLink>
            </Button>
            <Button asChild variant="outline" size="sm">
              <a
                href={`/api/statements/${month}`}
                download
                aria-label={t('statement.csvLabel', { month: label })}
              >
                <Download aria-hidden="true" />
                {t('statement.csv')}
              </a>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
