'use client';
// story: P19-05 · 23 §1 · mockup shell (.app / .side / .tbar): 232px sidebar from 900px up, an
// off-canvas 260px menu below it (Radix Dialog: focus trapped, Escape closes, focus returns to the
// menu button). No text of its own: labels arrive as props from i18n. Links are rendered with the
// app's own link component (next/link) so packages/ui stays framework-free.
import { Dialog } from 'radix-ui';
import { Menu, X } from 'lucide-react';
import { useState, type ComponentType, type ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface NavItem {
  id: string;
  label: string;
  href: string;
  icon: ReactNode;
  /** Unread or pending count; shown as a badge with `countLabel` read to screen readers. */
  count?: number | undefined;
  countLabel?: string | undefined;
  countTone?: 'alert' | 'muted' | undefined;
}

export interface NavSection {
  id: string;
  title: string;
  items: readonly NavItem[];
}

export interface LinkProps {
  href: string;
  className?: string | undefined;
  'aria-current'?: 'page' | undefined;
  onClick?: (() => void) | undefined;
  children: ReactNode;
}

export interface AppShellLabels {
  skipToContent: string;
  mainNavigation: string;
  openMenu: string;
  closeMenu: string;
}

export interface AppShellProps {
  brand: {
    name: string;
    badge: string;
    badgeTone: 'personal' | 'admin';
    logo?: ReactNode | undefined;
  };
  sections: readonly NavSection[];
  /** id of the current page's nav item (gets aria-current="page"). */
  activeItemId?: string | undefined;
  footer?: ReactNode | undefined;
  /** Top bar content after the menu button: search, actions, notifications, account. */
  topbar: ReactNode;
  labels: AppShellLabels;
  linkComponent?: ComponentType<LinkProps> | undefined;
  children: ReactNode;
}

function DefaultLink({ children, ...props }: LinkProps) {
  return <a {...props}>{children}</a>;
}

function Brand({ brand }: { brand: AppShellProps['brand'] }) {
  return (
    <div className="flex items-center gap-2.5 px-2 pt-1 pb-3.5">
      <span
        aria-hidden="true"
        className="bg-primary text-primary-foreground grid size-9 shrink-0 place-items-center overflow-hidden rounded-[11px] font-extrabold"
      >
        {brand.logo ?? brand.name.slice(0, 1)}
      </span>
      <div className="min-w-0">
        <p className="truncate text-[15px] font-bold">{brand.name}</p>
        <span
          className={cn(
            'mt-1 inline-block rounded-md px-2 py-0.5 text-[10px] font-extrabold tracking-[0.12em] uppercase',
            brand.badgeTone === 'admin'
              ? 'bg-tone-warning-bg text-tone-warning-fg'
              : 'bg-tone-info-bg text-tone-info-fg',
          )}
        >
          {brand.badge}
        </span>
      </div>
    </div>
  );
}

function NavList({
  sections,
  activeItemId,
  Link,
  label,
  onNavigate,
}: {
  sections: readonly NavSection[];
  activeItemId?: string | undefined;
  Link: ComponentType<LinkProps>;
  label: string;
  onNavigate?: (() => void) | undefined;
}) {
  return (
    <nav aria-label={label}>
      {sections.map((section) => (
        <div key={section.id} role="group" aria-labelledby={`nav-${section.id}`}>
          <h2
            id={`nav-${section.id}`}
            className="text-muted-foreground mx-2.5 mt-3.5 mb-1 text-[11.5px] font-semibold"
          >
            {section.title}
          </h2>
          <ul>
            {section.items.map((item) => {
              const active = item.id === activeItemId;
              return (
                <li key={item.id}>
                  <Link
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    onClick={onNavigate}
                    className={cn(
                      'text-sidebar-foreground hover:bg-accent flex min-h-[38px] w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-sm [&_svg]:size-[18px] [&_svg]:shrink-0',
                      active
                        ? 'bg-primary-soft text-primary font-semibold [&_svg]:text-primary'
                        : '[&_svg]:text-sidebar-muted',
                    )}
                  >
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                    {item.count ? (
                      <span
                        className={cn(
                          'ml-auto rounded-full px-[7px] py-px text-[11px] font-bold',
                          item.countTone === 'muted'
                            ? 'bg-tone-neutral-bg text-tone-neutral-fg'
                            : 'bg-destructive text-destructive-foreground',
                        )}
                      >
                        <span aria-hidden="true">{item.count}</span>
                        {item.countLabel ? (
                          <span className="sr-only">{item.countLabel}</span>
                        ) : null}
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function AppShell({
  brand,
  sections,
  activeItemId,
  footer,
  topbar,
  labels,
  linkComponent,
  children,
}: AppShellProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const Link = linkComponent ?? DefaultLink;

  return (
    <div className="grid min-h-screen grid-cols-1 min-[900px]:grid-cols-[232px_minmax(0,1fr)]">
      <a
        href="#main"
        className="bg-primary text-primary-foreground sr-only z-50 rounded-md px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {labels.skipToContent}
      </a>

      <aside className="bg-sidebar sticky top-0 hidden h-screen flex-col overflow-auto border-r px-2.5 py-3.5 min-[900px]:flex">
        <Brand brand={brand} />
        <NavList
          sections={sections}
          activeItemId={activeItemId}
          Link={Link}
          label={labels.mainNavigation}
        />
        {footer ? (
          <div className="text-muted-foreground mt-auto px-2 pt-3 pb-1 text-xs">{footer}</div>
        ) : null}
      </aside>

      <div className="flex min-h-screen min-w-0 flex-col">
        <header className="bg-background/90 sticky top-0 z-20 flex items-center gap-2.5 border-b px-3.5 py-2.5 backdrop-blur min-[900px]:px-[22px]">
          <Dialog.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <Dialog.Trigger
              aria-label={labels.openMenu}
              className="bg-card grid size-10 shrink-0 place-items-center rounded-[10px] border min-[900px]:hidden"
            >
              <Menu className="size-[18px]" aria-hidden="true" />
            </Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/30" />
              <Dialog.Content className="bg-sidebar fixed inset-y-0 left-0 z-[75] flex w-[260px] flex-col overflow-auto px-2.5 py-3.5 shadow-2xl">
                <Dialog.Title className="sr-only">{labels.mainNavigation}</Dialog.Title>
                <Dialog.Description className="sr-only">{brand.name}</Dialog.Description>
                <div className="flex items-start justify-between">
                  <Brand brand={brand} />
                  <Dialog.Close
                    aria-label={labels.closeMenu}
                    className="grid size-9 place-items-center rounded-md"
                  >
                    <X className="size-[18px]" aria-hidden="true" />
                  </Dialog.Close>
                </div>
                <NavList
                  sections={sections}
                  activeItemId={activeItemId}
                  Link={Link}
                  label={labels.mainNavigation}
                  onNavigate={() => setMenuOpen(false)}
                />
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
          {topbar}
        </header>
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1360px] flex-1 p-4 pb-20 outline-none min-[900px]:p-[22px]"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
