// story: T4-01 · screens /t/{slug}/compliance/kyc, /admin/compliance/kyc (23 §3) · rules 11, 12, 14 ·
// WCAG 2.2 AA · The KYC review queue (oldest first, with when it must be decided by) and one applicant
// beside it: masked personal data, the provider's answer and labels, the screening answer, the checks
// with their images (opened with a reason), the review history and the decision form. Staff only:
// none of this is ever shown to a customer. Components carry no text of their own beyond i18n keys.
import { formatWhen, t, type MessageKey } from '@nexus/i18n';
import {
  Badge,
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from '@nexus/ui';
import NextLink from 'next/link';
import type { KycDetail, KycItem } from '../../lib/api/kyc-review-source';
import { KycDecisionForm, type KycDecisionAction, type KycVerify } from './kyc-decision';
import { KycDocumentView, type OpenDocument } from './kyc-document-view';

const LEVEL: Record<KycItem['level'], MessageKey> = {
  FIRST_LINE: 'console.kyc.level.FIRST_LINE',
  MLRO: 'console.kyc.level.MLRO',
};

export function KycQueue({
  items,
  now,
  hrefFor,
  selectedId = null,
}: {
  items: readonly KycItem[];
  now: Date;
  hrefFor: (id: string) => string;
  selectedId?: string | null;
}) {
  return (
    <Table aria-label={t('console.kyc.title')}>
      <TableHeader>
        <TableRow>
          <TableHead>{t('console.kyc.col.customer')}</TableHead>
          <TableHead>{t('console.kyc.col.level')}</TableHead>
          <TableHead>{t('console.kyc.col.waiting')}</TableHead>
          <TableHead>{t('console.kyc.col.due')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((i) => (
          <TableRow
            key={i.id}
            className={cn('hover:bg-muted/60 relative', i.id === selectedId && 'bg-muted')}
          >
            <TableCell className="font-semibold">
              <NextLink
                href={hrefFor(i.id)}
                scroll={false}
                aria-label={t('console.kyc.open', {
                  name: i.nameUnavailable ? t('console.kyc.nameUnavailable') : i.customerName,
                })}
                aria-current={i.id === selectedId ? 'true' : undefined}
                className="focus-visible:ring-ring rounded-sm after:absolute after:inset-0 focus-visible:ring-2 focus-visible:outline-none"
              >
                {i.nameUnavailable ? t('console.kyc.nameUnavailable') : i.customerName}
              </NextLink>
            </TableCell>
            <TableCell>{t(LEVEL[i.level])}</TableCell>
            <TableCell>{formatWhen(i.pendingSince, now)}</TableCell>
            <TableCell>
              {formatWhen(i.slaDueAt, now)}
              {i.slaBreached ? (
                <>
                  {' '}
                  <Badge tone="danger">{t('console.kyc.overdue')}</Badge>
                </>
              ) : null}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function KycReviewDetail({
  detail,
  now,
  tiers,
  reasons,
  templates,
  decide,
  verifyCode,
  openDocument,
}: {
  detail: KycDetail;
  now: Date;
  tiers: readonly string[];
  reasons: readonly string[];
  templates: readonly string[];
  decide: KycDecisionAction;
  verifyCode?: KycVerify | undefined;
  openDocument: OpenDocument;
}) {
  return (
    <section aria-labelledby="kyc-detail-title" className="grid gap-3">
      <Card className="p-3.5">
        <h2 id="kyc-detail-title" className="text-base font-bold">
          {detail.customer.name}
        </h2>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
          <dt className="text-muted-foreground">{t('console.kyc.field.country')}</dt>
          <dd>{detail.customer.country}</dd>
          <dt className="text-muted-foreground">{t('console.kyc.field.dob')}</dt>
          <dd>{detail.customer.dateOfBirthMasked ?? t('console.kyc.field.none')}</dd>
          <dt className="text-muted-foreground">{t('console.kyc.field.result')}</dt>
          <dd>
            {detail.providerResult
              ? t(`console.kyc.result.${detail.providerResult}`)
              : t('console.kyc.field.none')}
          </dd>
          <dt className="text-muted-foreground">{t('console.kyc.field.labels')}</dt>
          <dd>
            {detail.providerLabels.length > 0
              ? detail.providerLabels.join(', ')
              : t('console.kyc.field.none')}
          </dd>
          <dt className="text-muted-foreground">{t('console.kyc.field.screening')}</dt>
          <dd>
            {detail.screening
              ? t(`console.kyc.screening.${detail.screening}`)
              : t('console.kyc.field.none')}
          </dd>
          <dt className="text-muted-foreground">{t('console.kyc.field.due')}</dt>
          <dd>
            {formatWhen(detail.slaDueAt, now)}
            {detail.slaBreached ? (
              <>
                {' '}
                <Badge tone="danger">{t('console.kyc.overdue')}</Badge>
              </>
            ) : null}
          </dd>
        </dl>
      </Card>
      <KycDecisionForm
        key={detail.id}
        applicantId={detail.id}
        actions={detail.actions}
        tiers={tiers}
        reasons={reasons}
        templates={templates}
        action={decide}
        verifyCode={verifyCode}
      />
      <Card className="p-3.5">
        <h3 className="mb-2 text-sm font-bold">{t('console.kyc.checks.title')}</h3>
        {detail.checks.length === 0 ? (
          <p className="text-muted-foreground text-[13px]">{t('console.kyc.checks.empty')}</p>
        ) : (
          <ul className="grid gap-3">
            {detail.checks.map((c, n) => (
              <li key={`${c.type}-${n}`} className="grid gap-1 text-[13px]">
                <span>
                  {c.type} · {t(`console.kyc.result.${c.result}`)} · {formatWhen(c.at, now)}
                </span>
                {c.documentId ? (
                  <KycDocumentView documentId={c.documentId} label={c.type} open={openDocument} />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {detail.events.length > 0 ? (
        <Card className="p-3.5">
          <h3 className="mb-2 text-sm font-bold">{t('console.kyc.history.title')}</h3>
          <ol className="grid gap-2 text-[13px]">
            {detail.events.map((e, n) => (
              <li key={`${e.at}-${n}`}>
                <span className="font-semibold">
                  {t(`console.kyc.event.${e.type}` as MessageKey)}
                </span>{' '}
                · {t(LEVEL[e.level])} · {formatWhen(e.at, now)}
                <p className="text-muted-foreground">{e.rationale}</p>
              </li>
            ))}
          </ol>
        </Card>
      ) : null}
    </section>
  );
}
