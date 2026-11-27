// story: P19-05 · 23 §1 · Page header, KPI card, icon tile, status chip and list rows (mockup .ph,
// .kpi, .ico, .chip, .li). Components carry no text of their own: every string arrives as a prop.
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Badge, type BadgeTone } from '../primitives/badge';
import { Card } from '../primitives/card';

export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string | undefined;
}) {
  return (
    <header className={cn('mb-4 flex flex-wrap items-end gap-3', className)}>
      <div className="min-w-0 flex-1">
        <h1 className="text-[26px] leading-tight font-bold tracking-tight">{title}</h1>
        {description ? <p className="text-muted-foreground mt-0.5">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export type Trend = 'up' | 'down' | 'flat';

export function StatCard({
  label,
  value,
  trend,
  change,
  caption,
}: {
  label: ReactNode;
  value: ReactNode;
  trend?: Trend | undefined;
  /** Short change text, e.g. "11.8%". Shown with an arrow for its trend. */
  change?: ReactNode;
  caption?: ReactNode;
}) {
  return (
    <Card>
      <p className="text-muted-foreground text-[12.5px]">{label}</p>
      <p className="my-0.5 text-2xl font-bold tracking-tight tabular-nums">{value}</p>
      {change || caption ? (
        <p className="text-muted-foreground text-[12.5px]">
          {change ? (
            <span
              className={cn(
                'mr-1 font-semibold',
                trend === 'up' && 'text-success',
                trend === 'down' && 'text-destructive',
              )}
            >
              {trend === 'up' ? <span aria-hidden="true">▲ </span> : null}
              {trend === 'down' ? <span aria-hidden="true">▼ </span> : null}
              {change}
            </span>
          ) : null}
          {caption}
        </p>
      ) : null}
    </Card>
  );
}

export type Tone = Exclude<BadgeTone, 'count'>;

const tileTone: Record<Tone, string> = {
  success: 'bg-tone-success-bg text-tone-success-fg',
  info: 'bg-tone-info-bg text-tone-info-fg',
  danger: 'bg-tone-danger-bg text-tone-danger-fg',
  warning: 'bg-tone-warning-bg text-tone-warning-fg',
  neutral: 'bg-tone-neutral-bg text-tone-neutral-fg',
  violet: 'bg-tone-violet-bg text-tone-violet-fg',
};

/** Square tinted icon holder (mockup .ico). The icon is decorative; the row text carries meaning. */
export function IconTile({
  tone = 'info',
  children,
  className,
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-[34px] shrink-0 place-items-center rounded-[10px] [&_svg]:size-[17px]',
        tileTone[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A status label in its tone. Use the customer label from @nexus/core customerStatusView (07 §1.1). */
export function StatusChip({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <Badge tone={tone}>{children}</Badge>;
}

/** A row in a list card (mockup .li): leading visual, title + detail, trailing slot. */
export function ListRow({
  leading,
  title,
  detail,
  trailing,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'title'> & {
  leading?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div
      className={cn('flex w-full items-center gap-3 border-b py-2.5 last:border-0', className)}
      {...props}
    >
      {leading}
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{title}</p>
        {detail ? <p className="text-muted-foreground truncate text-[12.5px]">{detail}</p> : null}
      </div>
      {trailing}
    </div>
  );
}

/** Initials avatar used for people in lists (mockup .av). Name is read by screen readers elsewhere. */
export function InitialsAvatar({
  name,
  tone = 'info',
  className,
}: {
  name: string;
  tone?: Tone;
  className?: string | undefined;
}) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-bold',
        tileTone[tone],
        className,
      )}
    >
      {initials}
    </span>
  );
}
