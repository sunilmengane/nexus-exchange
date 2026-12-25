'use client';
// story: P13-02 · screen: S01–S15 shell (docs/mockups/super-admin.html) · Only pages that exist are in
// the menu; each screen PR adds its own entry. The badge reads "Super admin" as in the mockup.
import { t } from '@nexus/i18n';
import { AppShell, TopbarSpacer, type LinkProps, type NavSection } from '@nexus/ui';
import { ArrowLeftRight, LogOut, Scale } from 'lucide-react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

function Link({ href, className, onClick, children, 'aria-current': ariaCurrent }: LinkProps) {
  return (
    <NextLink
      href={href}
      aria-current={ariaCurrent}
      {...(className ? { className } : {})}
      {...(onClick ? { onClick } : {})}
    >
      {children}
    </NextLink>
  );
}

export function AdminShell({ dataNote, children }: { dataNote: string; children: ReactNode }) {
  const pathname = usePathname();
  const sections: NavSection[] = [
    {
      id: 'control',
      title: t('admin.nav.control'),
      items: [
        {
          id: 'reconciliation',
          label: t('admin.nav.reconciliation'),
          href: '/admin/treasury/reconciliation',
          icon: <Scale />,
        },
      ],
    },
  ];
  const active = sections.flatMap((s) => s.items).find((i) => pathname.startsWith(i.href));
  return (
    <AppShell
      brand={{
        name: t('admin.brand'),
        badge: t('admin.badge'),
        badgeTone: 'admin',
        logo: <ArrowLeftRight className="size-5" strokeWidth={2.5} />,
      }}
      sections={sections}
      activeItemId={active?.id}
      linkComponent={Link}
      labels={{
        skipToContent: t('shell.skipToContent'),
        mainNavigation: t('shell.mainNavigation'),
        openMenu: t('shell.openMenu'),
        closeMenu: t('shell.closeMenu'),
      }}
      footer={
        <>
          <p>{t('admin.footer')}</p>
          <p>{dataNote}</p>
        </>
      }
      topbar={
        <>
          <TopbarSpacer />
          {/* A plain form, so signing out works without JavaScript and only by POST. */}
          <form action="/logout" method="post">
            <button
              type="submit"
              aria-label={t('console.signOut')}
              title={t('console.signOut')}
              className="bg-card hover:bg-muted focus-visible:ring-ring grid size-10 place-items-center rounded-[10px] border focus-visible:ring-2 focus-visible:outline-none"
            >
              <LogOut className="size-[18px]" aria-hidden="true" />
            </button>
          </form>
        </>
      }
    >
      {children}
    </AppShell>
  );
}
