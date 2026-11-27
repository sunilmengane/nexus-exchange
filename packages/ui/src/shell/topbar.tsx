// story: P19-05 · mockup top bar (.tbar, .ibn, .me). Only controls that work are rendered: the
// notifications control is a real link; the account chip is information until sign-in lands (P1).
import { Bell } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { cn } from '../lib/cn';
import type { LinkProps } from './app-shell';

export function TopbarSpacer() {
  return <div className="flex-1" />;
}

export function NotificationsLink({
  href,
  label,
  unreadLabel,
  hasUnread,
  linkComponent: Link,
}: {
  href: string;
  /** Accessible name, e.g. "Notifications". */
  label: string;
  /** Read after the name when there is something unread, e.g. "2 unread". */
  unreadLabel?: string | undefined;
  hasUnread: boolean;
  linkComponent: ComponentType<LinkProps>;
}) {
  return (
    <Link
      href={href}
      className="bg-card relative grid size-10 shrink-0 place-items-center rounded-[10px] border"
    >
      <Bell className="size-[18px]" aria-hidden="true" />
      <span className="sr-only">
        {label}
        {hasUnread && unreadLabel ? `, ${unreadLabel}` : ''}
      </span>
      {hasUnread ? (
        <span
          aria-hidden="true"
          className="bg-destructive border-card absolute top-2 right-[9px] size-2 rounded-full border-2"
        />
      ) : null}
    </Link>
  );
}

export function AccountChip({
  name,
  role,
  initials,
  className,
}: {
  name: string;
  role: string;
  initials: string;
  className?: string | undefined;
}) {
  return (
    <div
      className={cn(
        'bg-card flex h-10 shrink-0 items-center gap-2 rounded-[10px] border pr-2.5 pl-1',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="bg-primary text-primary-foreground grid size-8 place-items-center rounded-full text-xs font-bold"
      >
        {initials}
      </span>
      <span className="hidden text-left leading-tight min-[600px]:block">
        <span className="block text-[13.5px] font-semibold">{name}</span>
        <span className="text-muted-foreground block text-[11.5px]">{role}</span>
      </span>
      <span className="sr-only min-[600px]:hidden">{`${name}, ${role}`}</span>
    </div>
  );
}

export function TopbarActions({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-2">{children}</div>;
}
