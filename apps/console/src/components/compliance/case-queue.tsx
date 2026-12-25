// story: P8-03 · screen: S10 · 23 §4 (/compliance/queues) · rule 12 · WCAG 2.2 AA · The MLRO's queue
// of held-transfer cases: transfer reference, who has it, status, when it must be decided by. The
// reference is a link that opens the case (an audited read); overdue and frozen are said in words,
// not by colour alone. Components carry no text of their own beyond i18n keys.
import { formatWhen, t, type MessageKey } from '@nexus/i18n';
import {
  Badge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from '@nexus/ui';
import NextLink from 'next/link';
import type { ComplianceCase } from '../../lib/api/compliance-source';

export const LEVEL: Record<ComplianceCase['level'], MessageKey> = {
  FIRST_LINE: 'console.case.level.FIRST_LINE',
  MLRO: 'console.case.level.MLRO',
};
export const STATUS: Record<ComplianceCase['status'], MessageKey> = {
  OPEN: 'console.case.status.OPEN',
  IN_REVIEW: 'console.case.status.IN_REVIEW',
  INFO_REQUESTED: 'console.case.status.INFO_REQUESTED',
  ESCALATED_TO_MLRO: 'console.case.status.ESCALATED_TO_MLRO',
  DECIDED: 'console.case.status.DECIDED',
  CLOSED: 'console.case.status.CLOSED',
};

export function CaseQueue({
  cases,
  now,
  hrefFor,
  selectedId = null,
}: {
  cases: readonly ComplianceCase[];
  now: Date;
  /** URL that opens one case, keeping the queue's view. */
  hrefFor: (id: string) => string;
  selectedId?: string | null;
}) {
  return (
    <Table aria-label={t('console.case.title')}>
      <TableHeader>
        <TableRow>
          <TableHead>{t('console.case.col.ref')}</TableHead>
          <TableHead>{t('console.case.col.level')}</TableHead>
          <TableHead>{t('console.case.col.status')}</TableHead>
          <TableHead>{t('console.case.col.due')}</TableHead>
          <TableHead>{t('console.case.col.assigned')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {cases.map((c) => (
          <TableRow
            key={c.id}
            className={cn('hover:bg-muted/60 relative', c.id === selectedId && 'bg-muted')}
          >
            <TableCell className="font-semibold">
              <NextLink
                href={hrefFor(c.id)}
                scroll={false}
                aria-label={t('console.case.open', { ref: c.transferRef })}
                aria-current={c.id === selectedId ? 'true' : undefined}
                className="focus-visible:ring-ring rounded-sm after:absolute after:inset-0 focus-visible:ring-2 focus-visible:outline-none"
              >
                {c.transferRef}
              </NextLink>
            </TableCell>
            <TableCell>{t(LEVEL[c.level])}</TableCell>
            <TableCell>
              {t(STATUS[c.status])}
              {c.frozen ? (
                <>
                  {' '}
                  <Badge tone="info">{t('console.case.frozen')}</Badge>
                </>
              ) : null}
            </TableCell>
            <TableCell>
              {c.status === 'CLOSED' ? (
                <span className="text-muted-foreground">
                  {c.decision ? t(`console.case.decision.${c.decision}`) : ''}
                </span>
              ) : (
                <>
                  {formatWhen(c.slaDueAt, now)}
                  {c.slaBreached ? (
                    <>
                      {' '}
                      <Badge tone="danger">{t('console.case.overdue')}</Badge>
                    </>
                  ) : null}
                </>
              )}
            </TableCell>
            <TableCell className="text-muted-foreground">
              {c.assignedTo ? t('console.case.assignedYou') : t('console.case.unassigned')}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
