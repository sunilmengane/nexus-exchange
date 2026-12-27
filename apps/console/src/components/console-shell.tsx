'use client';
// story: T1-01 · screen: T01–T15 shell (docs/mockups/tenant-console.html). Only pages that exist are
// in the menu; each screen PR adds its own entry. The badge reads "Admin console" as in the mockup.
import { t } from '@nexus/i18n';
import { AccountChip, AppShell, TopbarSpacer, type LinkProps, type NavSection } from '@nexus/ui';
import { ArrowLeftRight, ArrowRightLeft, House, Users, LogOut, ShieldCheck } from 'lucide-react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

function Link({ href, className, onClick, children, 'aria-current': ariaCurrent }: LinkProps) {
  return (
    // Next's LinkProps types optional props without `| undefined`, so pass each one only when set.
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

export function ConsoleShell({
  tenantSlug,
  brandName,
  person,
  needsActionCount,
  dataNote,
  children,
}: {
  tenantSlug: string;
  brandName: string;
  person: { name: string; initials: string; role: string };
  /** Transfers that need a person (T02 "Needs action"), shown as the nav badge. */
  needsActionCount: number;
  /** What in the console is still sample data (the footer note). */
  dataNote: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const base = `/t/${tenantSlug}`;
  const sections: NavSection[] = [
    {
      id: 'run',
      title: t('console.nav.run'),
      items: [
        {
          id: 'overview',
          label: t('console.nav.overview'),
          href: `${base}/overview`,
          icon: <House />,
        },
        {
          id: 'transactions',
          label: t('console.nav.transactions'),
          href: `${base}/transactions`,
          icon: <ArrowRightLeft />,
          count: needsActionCount,
          countLabel: t('console.nav.needsActionCount', { count: String(needsActionCount) }),
        },
        {
          id: 'customers',
          label: t('console.nav.customers'),
          href: `${base}/customers`,
          icon: <Users />,
        },
        {
          id: 'kyc-review',
          label: t('console.nav.kycReview'),
          href: `${base}/compliance/kyc`,
          icon: <ShieldCheck />,
        },
      ],
    },
  ];
  const active = sections.flatMap((s) => s.items).find((i) => pathname.startsWith(i.href));

  return (
    <AppShell
      brand={{
        name: brandName,
        badge: t('console.badge'),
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
          <p>{t('console.footer')}</p>
          <p>{dataNote}</p>
        </>
      }
      topbar={
        <>
          <TopbarSpacer />
          <AccountChip name={person.name} initials={person.initials} role={person.role} />
          {/* P1-05: a plain form, so signing out works without JavaScript and only by POST. */}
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
