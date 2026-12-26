// story: C3-01 · LOCAL TEST DATA ONLY (CLAUDE.md: never real personal data; never against staging or
// production). The e2e KYC journeys' factory: a new personal customer of the sample tenant "nexus"
// who has signed up (REGISTERED: no name, no ID check yet) and can sign in on the website with a
// password and an authenticator. Each call makes a fresh one, so the journeys can run again without a
// reset. Prints the login as JSON: { email, password, totpSecret } (fake, local only).
//   tsx --env-file-if-exists=.env.local scripts/e2e-kyc-customer.ts
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createDatabase, sql } from '@nexus/db';
import { loginAlias } from '../src/modules/identity';

const TENANT = '10000000-0000-4000-8000-000000000001';
const PASSWORD = 'local-kyc-e2e-only-password';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (apps/api/.env.local, see .env.example)`);
  return value;
}

const direct = env('DATABASE_URL_DIRECT');
if (!['127.0.0.1', 'localhost', 'host.docker.internal'].includes(new URL(direct).hostname)) {
  throw new Error('refusing to create test customers outside a local database');
}

const totpSecret = Array.from(randomBytes(32), (b) => BASE32[b % 32]).join('');
const email = `kyc.${randomUUID().slice(0, 8)}@mail.test`;
const customer = randomUUID();
const authUser = randomUUID();
const account = randomUUID();
const alias = loginAlias(TENANT, email, env('LOGIN_ALIAS_KEY'), env('PLATFORM_DOMAIN'));

const db = createDatabase<unknown>({
  connectionString: direct,
  max: 1,
  applicationName: 'nexus-e2e',
});
try {
  await db.transaction().execute(async (trx) => {
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref)
              values (${customer}, ${TENANT}, 'INDIVIDUAL', 'REGISTERED',
                      ${`CUS-${String(randomInt(10_000_000, 99_999_999))}`})`.execute(trx);
    await sql`
      insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
        email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change_token_new, email_change)
      values (${authUser}, '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', ${alias}, extensions.crypt(${PASSWORD}, extensions.gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '')`.execute(
      trx,
    );
    await sql`
      insert into auth.identities
        (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
      values (gen_random_uuid(), ${authUser}, ${authUser}, 'email',
              jsonb_build_object('sub', ${authUser}::text, 'email', ${alias}::text, 'email_verified', true),
              now(), now(), now())`.execute(trx);
    await sql`
      insert into auth.mfa_factors
        (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
      values (gen_random_uuid(), ${authUser}, 'Local authenticator', 'totp', 'verified', now(),
              now(), ${totpSecret})`.execute(trx);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, 'CUSTOMER', ${TENANT}, ${email})`.execute(trx);
    await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
              values (${customer}, ${account}, ${TENANT})`.execute(trx);
  });
  process.stdout.write(`${JSON.stringify({ email, password: PASSWORD, totpSecret })}\n`);
} finally {
  await db.destroy();
}
