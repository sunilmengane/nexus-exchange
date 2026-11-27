// story: P19-05 · Signed-in area: shell around every customer page. Sign-in itself lands with P1.
import { t } from '@nexus/i18n';
import type { ReactNode } from 'react';
import { CustomerShell } from '../../components/customer-shell';
import { getCustomerApi } from '../../lib/api/customer-api';

export default async function SignedInLayout({ children }: { children: ReactNode }) {
  const profile = await getCustomerApi().getProfile();
  const name = `${profile.firstName} ${profile.lastName}`;
  const initials = `${profile.firstName[0] ?? ''}${profile.lastName[0] ?? ''}`.toUpperCase();
  const role =
    profile.customerType === 'BUSINESS' ? t('customer.role.business') : t('customer.role.personal');
  return <CustomerShell person={{ name, initials, role }}>{children}</CustomerShell>;
}
