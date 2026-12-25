// story: P8-03 · screen: S10 · 23 §4 (/compliance/cases/{id}) · rules 12, 14 · One case: why it was
// held, who has it, what has happened, and the actions the API offers. For the MLRO only: the API
// refuses everyone else, and nothing here is ever sent to a customer or a tenant.
import { formatWhen, t, type MessageKey } from '@nexus/i18n';
import { Alert, Badge, Card } from '@nexus/ui';
import type { ComplianceCaseDetail } from '../../lib/api/compliance-source';
import { CaseActions, type CaseFormAction } from './case-actions';
import { LEVEL, STATUS } from './case-queue';

const SOURCE: Record<ComplianceCaseDetail['source'], MessageKey> = {
  SCREENING_HIT: 'console.case.source.SCREENING_HIT',
  RULE_HOLD: 'console.case.source.RULE_HOLD',
  MANUAL_APPROVAL: 'console.case.source.MANUAL_APPROVAL',
};
const EVENT: Record<string, MessageKey> = {
  OPENED: 'console.case.event.OPENED',
  ASSIGNED: 'console.case.event.ASSIGNED',
  NOTE: 'console.case.event.NOTE',
  INFO_REQUEST: 'console.case.event.INFO_REQUEST',
  ESCALATION: 'console.case.event.ESCALATION',
  RESCREEN: 'console.case.event.RESCREEN',
  DECISION: 'console.case.event.DECISION',
  SLA_BREACH: 'console.case.event.SLA_BREACH',
  ATTACHMENT: 'console.case.event.ATTACHMENT',
};

export function CaseDetail({
  detail,
  now,
  action,
}: {
  detail: ComplianceCaseDetail;
  now: Date;
  action: CaseFormAction;
}) {
  return (
    <section aria-labelledby="case-title" className="grid gap-3">
      <h2 id="case-title" className="text-lg font-bold">
        {t('console.case.detail.title', { ref: detail.transferRef })}
      </h2>
      <p className="text-muted-foreground text-[13px]">
        {t(SOURCE[detail.source])} · {t(LEVEL[detail.level])} · {t(STATUS[detail.status])}
        {detail.frozen ? (
          <>
            {' '}
            <Badge tone="info">{t('console.case.frozen')}</Badge>
          </>
        ) : null}
      </p>
      {detail.incomplete && detail.status !== 'CLOSED' ? (
        <Alert tone="warning">{t('console.case.incomplete')}</Alert>
      ) : null}
      <CaseActions caseId={detail.id} actions={detail.actions} action={action} />
      <Card className="p-3.5">
        <h3 className="mb-1 text-sm font-bold">{t('console.case.detail.decision')}</h3>
        {detail.decision ? (
          <p>
            {t(`console.case.decision.${detail.decision}`)}
            {detail.decisionRationale ? ` · ${detail.decisionRationale}` : ''}
          </p>
        ) : (
          <p className="text-muted-foreground">{t('console.case.detail.decisionNone')}</p>
        )}
      </Card>
      <Card className="p-3.5">
        <h3 className="mb-1 text-sm font-bold">{t('console.case.detail.events')}</h3>
        <ol className="grid gap-1 text-[13px]">
          {detail.events.map((e) => (
            <li key={e.id}>
              <span className="font-semibold">{t(EVENT[e.type] ?? 'console.case.event.NOTE')}</span>
              {e.body && e.type !== 'OPENED' && e.type !== 'SLA_BREACH' ? ` · ${e.body}` : ''}{' '}
              <span className="text-muted-foreground">{formatWhen(e.at, now)}</span>
            </li>
          ))}
        </ol>
      </Card>
    </section>
  );
}
