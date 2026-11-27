// story: T1-01 · "/" opens the signed-in staff member's own tenant (from the token, never guessed).
import { redirect } from 'next/navigation';
import { getTenantApi } from '../lib/api/tenant-api';

export default async function Root() {
  const tenant = await getTenantApi().getTenant();
  redirect(`/t/${tenant.slug}/overview`);
}
