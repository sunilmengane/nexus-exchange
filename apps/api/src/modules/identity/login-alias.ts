// story: C2-03, P22-04 · 08 §9 · OQ-38 (decided: alias model) · A customer is a separate account at
// each tenant, so their Supabase Auth login uses a hidden alias email per tenant:
// c_{tenantId}_{hmac}@login.{platformDomain}. The HMAC uses a server secret (LOGIN_ALIAS_KEY), so an
// alias cannot be traced back to a known email from the auth tables. The real email stays with the
// account (identity.user_account.email_ci) and is what customers type; they never see the alias.
import { createHmac } from 'node:crypto';

export function normaliseLoginEmail(email: string): string {
  return email.normalize('NFKC').trim().toLowerCase();
}

export function loginAlias(
  tenantId: string,
  email: string,
  aliasKey: string,
  platformDomain: string,
): string {
  if (aliasKey.length < 32) throw new Error('LOGIN_ALIAS_KEY must be at least 32 characters');
  const digest = createHmac('sha256', aliasKey)
    .update(`${tenantId.toLowerCase()}:${normaliseLoginEmail(email)}`)
    .digest('hex')
    .slice(0, 40);
  return `c_${tenantId.toLowerCase().replaceAll('-', '')}_${digest}@login.${platformDomain}`;
}
