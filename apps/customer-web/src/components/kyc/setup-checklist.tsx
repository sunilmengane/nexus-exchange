// story: C3-01 · screen M07 (docs/mockups/screens/M07-kyc-pending.png) · Home's "Get set up" list
// while the customer cannot send yet: what is done, what is being checked, what is left. The web
// has no Face ID item (mobile only, OQ-178).
import { t } from '@nexus/i18n';
import { cn } from '@nexus/ui';
import { CheckCircle2, Circle, Loader2 } from 'lucide-react';
import NextLink from 'next/link';
import type { Kyc } from '../../lib/kyc/wizard';

type State = 'done' | 'checking' | 'todo';

export function SetupChecklist({ kyc, hasRecipient }: { kyc: Kyc; hasRecipient: boolean }) {
  const done = (key: string) => kyc.steps.find((s) => s.key === key)?.done ?? false;
  const checking = kyc.status === 'VERIFYING' || kyc.status === 'UNDER_REVIEW';
  const items: { label: string; state: State; href?: string }[] = [
    { label: t('kyc.setup.verify'), state: 'done' },
    {
      label: t('kyc.setup.details'),
      state: done('personal') && done('address') && done('purpose') ? 'done' : 'todo',
    },
    {
      label: t('kyc.setup.identity'),
      state: kyc.status === 'APPROVED' ? 'done' : checking ? 'checking' : 'todo',
    },
    {
      label: t('kyc.setup.recipient'),
      state: hasRecipient ? 'done' : 'todo',
      href: '/recipients/new',
    },
  ];
  const count = items.filter((i) => i.state === 'done').length;
  return (
    <section aria-labelledby="setup-title" className="mb-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 id="setup-title" className="font-semibold">
          {t('kyc.setup.title')}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t('kyc.setup.progress', { done: String(count), total: String(items.length) })}
        </p>
      </div>
      <ul className="bg-card divide-y rounded-2xl border">
        {items.map((item) => {
          const Icon =
            item.state === 'done' ? CheckCircle2 : item.state === 'checking' ? Loader2 : Circle;
          const body = (
            <>
              <Icon
                aria-hidden="true"
                className={cn(
                  'size-5 shrink-0',
                  item.state === 'done' ? 'text-tone-success-fg' : 'text-muted-foreground',
                  item.state === 'checking' && 'animate-spin',
                )}
              />
              <span className={cn('flex-1', item.state === 'done' && 'line-through opacity-70')}>
                {item.label}
                <span className="text-muted-foreground block text-sm no-underline">
                  {item.state === 'done'
                    ? t('kyc.setup.done')
                    : item.state === 'checking'
                      ? t('kyc.setup.checking')
                      : t('kyc.setup.todo')}
                </span>
              </span>
            </>
          );
          return (
            <li key={item.label}>
              {item.href && item.state === 'todo' ? (
                <NextLink href={item.href} className="flex items-center gap-3 px-4 py-3">
                  {body}
                </NextLink>
              ) : (
                <div className="flex items-center gap-3 px-4 py-3">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
