// story: T1-02 · screen: T01 "Needs attention: things only a person can do"
// One row per kind with a count and context. Rows link to their queue once that screen exists
// (`hrefs`); until then they are plain rows, never links to pages that are not there.
import { t, type MessageKey } from '@nexus/i18n';
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  IconTile,
  ListRow,
  type Tone,
} from '@nexus/ui';
import {
  BookOpen,
  ChevronRight,
  MessageSquare,
  ShieldAlert,
  TriangleAlert,
  Users,
} from 'lucide-react';
import NextLink from 'next/link';
import type { ReactNode } from 'react';
import type { AttentionItem } from '../../lib/api/schemas';

type Kind = AttentionItem['kind'];

const COPY: Record<Kind, { one: MessageKey; other: MessageKey; icon: ReactNode; tone: Tone }> = {
  TRANSFERS_ON_HOLD: {
    one: 'console.attention.onHold.one',
    other: 'console.attention.onHold.other',
    icon: <ShieldAlert />,
    tone: 'warning',
  },
  KYC_TO_REVIEW: {
    one: 'console.attention.kyc.one',
    other: 'console.attention.kyc.other',
    icon: <Users />,
    tone: 'info',
  },
  FAILED_PAYOUTS: {
    one: 'console.attention.failed.one',
    other: 'console.attention.failed.other',
    icon: <TriangleAlert />,
    tone: 'danger',
  },
  TICKETS_NEAR_DEADLINE: {
    one: 'console.attention.tickets.one',
    other: 'console.attention.tickets.other',
    icon: <MessageSquare />,
    tone: 'violet',
  },
  COMPLAINTS_DUE: {
    one: 'console.attention.complaints.one',
    other: 'console.attention.complaints.other',
    icon: <BookOpen />,
    tone: 'warning',
  },
};

/** 130 -> "2 h 10 min", 38 -> "38 min". */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return t('common.duration.minutes', { m: String(m) });
  if (m === 0) return t('common.duration.hours', { h: String(h) });
  return t('common.duration.hoursMinutes', { h: String(h), m: String(m) });
}

export function attentionTitle(item: AttentionItem): string {
  const copy = COPY[item.kind];
  return t(item.count === 1 ? copy.one : copy.other, { count: String(item.count) });
}

export function attentionDetail(item: AttentionItem): string | undefined {
  switch (item.kind) {
    case 'TRANSFERS_ON_HOLD':
      return item.minutes === undefined
        ? undefined
        : t('console.attention.oldestWaiting', { duration: formatDuration(item.minutes) });
    case 'TICKETS_NEAR_DEADLINE':
      return item.minutes === undefined
        ? undefined
        : t('console.attention.nextDue', { duration: formatDuration(item.minutes) });
    case 'COMPLAINTS_DUE':
      return item.businessDaysLeft === undefined
        ? undefined
        : t('console.attention.businessDaysLeft', { days: String(item.businessDaysLeft) });
    default:
      return undefined;
  }
}

export function AttentionList({
  items,
  hrefs = {},
}: {
  items: readonly AttentionItem[];
  hrefs?: Partial<Record<Kind, string>>;
}) {
  return (
    <Card aria-labelledby="attention-title">
      <CardHeader className="mb-1 flex-col gap-0">
        <CardTitle id="attention-title" className="text-base">
          {t('console.attention.title')}
        </CardTitle>
        <CardDescription>{t('console.attention.subtitle')}</CardDescription>
      </CardHeader>
      {items.length === 0 ? (
        <EmptyState title={t('console.attention.empty')} />
      ) : (
        <ul>
          {items.map((item) => {
            const href = hrefs[item.kind];
            const row = (
              <ListRow
                leading={<IconTile tone={COPY[item.kind].tone}>{COPY[item.kind].icon}</IconTile>}
                title={attentionTitle(item)}
                detail={attentionDetail(item)}
                trailing={
                  href ? (
                    <ChevronRight className="text-muted-foreground size-4" aria-hidden="true" />
                  ) : null
                }
              />
            );
            return (
              <li key={item.kind}>
                {href ? (
                  <NextLink href={href} className="hover:bg-accent -mx-2 block rounded-lg px-2">
                    {row}
                  </NextLink>
                ) : (
                  row
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
