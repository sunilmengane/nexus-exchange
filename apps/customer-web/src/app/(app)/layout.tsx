// story: P19-05, C11-01 · Signed-in area: shell around every customer page, with the customer's own
// name (GET /v1/me/profile), and the idle sign-out of BR-SE-01 (C2-08) with the time the profile
// carries (no second call per page). Without it the platform default applies: the guard stays on.
import { SETTINGS } from '@nexus/core';
import { t } from '@nexus/i18n';
import { unstable_rethrow } from 'next/navigation';
import type { ReactNode } from 'react';
import { CustomerShell } from '../../components/customer-shell';
import { IdleGuard } from '../../components/session/idle-guard';
import { getProfile } from '../../lib/api/account-source';

/** null when the profile cannot be read: an error here would take down every signed-in page. */
async function profileOrNull() {
  try {
    return await getProfile();
  } catch (error) {
    unstable_rethrow(error); // the redirect to sign-in
    return null;
  }
}

export default async function SignedInLayout({ children }: { children: ReactNode }) {
  const profile = await profileOrNull();
  const idleMinutes = profile?.idleTimeoutMinutes ?? SETTINGS['security.sesscust_web'].default;
  const role = !profile
    ? ''
    : profile.customerType === 'BUSINESS'
      ? t('customer.role.business')
      : t('customer.role.personal');
  // Before their name is collected (or if it cannot be read) the chip shows a neutral label.
  const name = profile?.displayName ?? (role || t('customer.account.unnamed'));
  const words = name.split(/\s+/);
  const initials = `${words[0]?.[0] ?? ''}${words.length > 1 ? (words.at(-1)?.[0] ?? '') : ''}`;
  return (
    <CustomerShell
      person={{ name, initials: initials.toUpperCase(), role }}
      sample={!process.env.NEXUS_API_URL}
    >
      {children}
      <IdleGuard timeoutMinutes={idleMinutes} />
    </CustomerShell>
  );
}
