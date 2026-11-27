// story: P19-05 · 23 §1 "States for every data view: loading (skeleton), empty, error (retry),
// partial (stale data banner), permission-denied". All text arrives as props (i18n in the app).
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Alert, Skeleton } from '../primitives/feedback';
import { Button } from '../primitives/button';

function StateBlock({
  icon,
  title,
  body,
  action,
  role,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
  role?: 'alert' | 'status';
  className?: string | undefined;
}) {
  return (
    <div
      role={role}
      className={cn('flex flex-col items-center gap-2 px-4 py-10 text-center', className)}
    >
      {icon ? <div className="text-muted-foreground [&_svg]:size-8">{icon}</div> : null}
      <p className="font-semibold">{title}</p>
      {body ? <p className="text-muted-foreground max-w-sm text-[13px]">{body}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function EmptyState(props: {
  icon?: ReactNode;
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
  className?: string | undefined;
}) {
  return <StateBlock {...props} />;
}

export function ErrorState({
  title,
  body,
  retryLabel,
  onRetry,
  className,
}: {
  title: ReactNode;
  body?: ReactNode;
  retryLabel: string;
  onRetry?: () => void;
  className?: string | undefined;
}) {
  return (
    <StateBlock
      role="alert"
      title={title}
      body={body}
      className={className}
      action={
        onRetry ? (
          <Button variant="outline" onClick={onRetry}>
            {retryLabel}
          </Button>
        ) : undefined
      }
    />
  );
}

export function ForbiddenState(props: {
  title: ReactNode;
  body?: ReactNode;
  className?: string | undefined;
}) {
  return <StateBlock role="status" {...props} />;
}

/** Shown above data that is older than it should be (23 §1 "partial"). */
export function StaleBanner({ children }: { children: ReactNode }) {
  return <Alert tone="warning">{children}</Alert>;
}

/** Skeleton rows for lists and tables while data loads. `label` is announced once to screen readers. */
export function LoadingRows({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-3 py-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="size-9 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="h-3.5 w-20" />
        </div>
      ))}
    </div>
  );
}
