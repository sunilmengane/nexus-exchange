// story: P19-05, C11-01 · Signed-in area: shell around every customer page, with the customer's own
// name (GET /v1/me/profile).
import { t } from '@nexus/i18n';
import type { ReactNode } from 'react';
import { CustomerShell } from '../../components/customer-shell';
import { getProfile } from '../../lib/api/account-source';

export default async function SignedInLayout({ children }: { children: ReactNode }) {
  const profile = await getProfile();
  const role =
    profile.customerType === 'BUSINESS' ? t('customer.role.business') : t('customer.role.personal');
  // Before their name is collected the account chip shows the account type.
  const name = profile.displayName ?? role;
  const words = name.split(/\s+/);
  const initials = `${words[0]?.[0] ?? ''}${words.length > 1 ? (words.at(-1)?.[0] ?? '') : ''}`;
  return (
    <CustomerShell
      person={{ name, initials: initials.toUpperCase(), role }}
      sample={!process.env.NEXUS_API_URL}
    >
      {children}
    </CustomerShell>
  );
}
