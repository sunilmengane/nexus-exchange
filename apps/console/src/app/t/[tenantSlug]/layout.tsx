// story: T1-01 · 23 §3 tenant console routes (/t/{tenantSlug}). The tenant comes from the staff
// member's token; the slug in the URL must match it or the page does not exist (rule 4: no tenant
// is reachable by editing the URL).
import { t, type MessageKey } from '@nexus/i18n';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { ConsoleShell } from '../../../components/console-shell';
import type { StaffProfile } from '../../../lib/api/schemas';
import { getTenantApi } from '../../../lib/api/tenant-api';
import { apiConnected, transfersSource } from '../../../lib/api/transfers-source';

const ROLE: Record<StaffProfile['role'], MessageKey> = {
  ADMIN: 'console.role.ADMIN',
  OPERATOR: 'console.role.OPERATOR',
  FINANCE: 'console.role.FINANCE',
  COMPLIANCE: 'console.role.COMPLIANCE',
  SUPPORT: 'console.role.SUPPORT',
};

export default async function TenantLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ tenantSlug: string }>;
}) {
  const api = getTenantApi();
  const [{ tenantSlug }, tenant, staff, needsAction] = await Promise.all([
    params,
    api.getTenant(),
    api.getStaffProfile(),
    transfersSource().list({ limit: 200, filter: 'NEEDS_ACTION', q: '', cursor: null }),
  ]);
  if (tenantSlug !== tenant.slug) notFound();
  const initials = staff.name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0] ?? '')
    .join('')
    .toUpperCase();
  return (
    <ConsoleShell
      tenantSlug={tenant.slug}
      brandName={tenant.brandName}
      person={{ name: staff.name, initials, role: t(ROLE[staff.role]) }}
      needsActionCount={needsAction.data.length}
      dataNote={apiConnected() ? t('console.footer.liveData') : t('common.sampleData')}
    >
      {children}
    </ConsoleShell>
  );
}
