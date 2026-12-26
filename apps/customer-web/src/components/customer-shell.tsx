'use client';
// story: P19-05 · screen: W01–W08 shell (docs/mockups/web-portal.html). Only pages that exist are
// in the menu; each screen PR adds its own entry.
import { t } from '@nexus/i18n';
import {
  AccountChip,
  AppShell,
  Button,
  TopbarSpacer,
  type LinkProps,
  type NavSection,
} from '@nexus/ui';
import {
  ArrowLeftRight,
  ArrowRightLeft,
  House,
  LogOut,
  Send,
  ShieldCheck,
  Users,
  Wallet,
  Zap,
} from 'lucide-react';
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

const sections: NavSection[] = [
  {
    id: 'personal',
    title: t('customer.nav.personal'),
    items: [
      { id: 'home', label: t('customer.nav.home'), href: '/home', icon: <House /> },
      { id: 'send', label: t('customer.nav.send'), href: '/send', icon: <Zap /> },
      {
        id: 'recipients',
        label: t('customer.nav.recipients'),
        href: '/recipients',
        icon: <Users />,
      },
      {
        id: 'activity',
        label: t('customer.nav.activity'),
        href: '/transfers',
        icon: <ArrowRightLeft />,
      },
      { id: 'wallet', label: t('customer.nav.wallet'), href: '/wallet', icon: <Wallet /> },
      {
        id: 'security',
        label: t('customer.nav.security'),
        href: '/profile/security',
        icon: <ShieldCheck />,
      },
    ],
  },
];

export function CustomerShell({
  person,
  sample,
  children,
}: {
  person: { name: string; initials: string; role: string };
  /** True when the pages show sample data (no API configured). */
  sample: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const active = sections.flatMap((s) => s.items).find((i) => pathname.startsWith(i.href));

  return (
    <AppShell
      brand={{
        name: t('common.brand'),
        badge: t('customer.shell.badge'),
        badgeTone: 'personal',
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
          <p>{t('customer.shell.footer')}</p>
          {sample ? <p>{t('common.sampleData')}</p> : null}
        </>
      }
      topbar={
        <>
          <TopbarSpacer />
          <Button asChild className="hidden min-[600px]:inline-flex">
            <NextLink href="/send">
              <Send aria-hidden="true" />
              {t('customer.nav.send')}
            </NextLink>
          </Button>
          <AccountChip name={person.name} initials={person.initials} role={person.role} />
          {/* C2-03: a plain form, so signing out works without JavaScript and only by POST. */}
          <form action="/logout" method="post">
            <button
              type="submit"
              aria-label={t('customer.signOut')}
              title={t('customer.signOut')}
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
