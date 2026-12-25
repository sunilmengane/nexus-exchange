// story: T2-01 · LOCAL SAMPLE DATA ONLY (CLAUDE.md: never real personal data; never run against
// staging or production). `pnpm db:seed:sample`: gives the sample tenant "nexus" its data key and the
// eleven sample customers the console mock shows (same ids and references, so the still-mocked
// customer 360 keeps working), with names encrypted exactly as real customers' are (P17-01).
// Emails use the reserved .test domain. Re-running changes nothing.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { loginAlias } from '../src/modules/identity';
import { MOCK_PAYOUT_PARTNER } from '../src/modules/integrations';
import { LedgerService } from '../src/modules/ledger';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  searchHash,
  tenantKeys,
} from '../src/security';

/** The sample customer who can sign in (FAKE, local only; e2e/totp.ts uses the same values). */
export const SAMPLE_CUSTOMER_LOGIN = {
  email: 'tunde.a@mail.test',
  password: 'local-customer-only-password',
  totpSecret: 'NEXUSLOCALCUSTOMERTOTPSEEDONLYAB',
} as const;

const TENANT = '10000000-0000-4000-8000-000000000001';
/** FAKE opening float at the mock payout partner: NGN 500,000,000.00. */
const OPENING_PREFUND_NGN = 50_000_000_000n;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (apps/api/.env.local, see .env.example)`);
  return value;
}

const direct = env('DATABASE_URL_DIRECT');
const host = new URL(direct).hostname;
if (!['127.0.0.1', 'localhost', 'host.docker.internal'].includes(host)) {
  throw new Error(`refusing to seed sample data into ${host}: local databases only`);
}

type Sample = readonly [
  id: string,
  ref: string,
  name: string,
  email: string | null,
  type: 'INDIVIDUAL' | 'BUSINESS',
  tier: string | null,
  status: string,
  risk: 'LOW' | 'MEDIUM' | 'HIGH' | null,
  joinedDaysAgo: number,
];

const id = (n: number) => `c1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SAMPLES: readonly Sample[] = [
  [
    id(1),
    'CUS-20418',
    'Tunde Adebayo',
    'tunde.a@mail.test',
    'INDIVIDUAL',
    'T2',
    'ACTIVE',
    'LOW',
    260,
  ],
  [id(2), 'CUS-20577', 'Ada Okoro', 'ada.o@mail.test', 'INDIVIDUAL', 'T2', 'ACTIVE', 'LOW', 170],
  [
    id(3),
    'CUS-21032',
    'Femi Johnson',
    'femi.j@mail.test',
    'INDIVIDUAL',
    'T2',
    'ACTIVE',
    'MEDIUM',
    320,
  ],
  [
    id(4),
    'CUS-21877',
    'Kemi Alade',
    'kemi.a@mail.test',
    'INDIVIDUAL',
    'T1',
    'KYC_PENDING_REVIEW',
    null,
    0,
  ],
  [
    id(5),
    'BUS-00412',
    'Okon Ventures Ltd',
    'ops@okon.test',
    'BUSINESS',
    'BUSINESS',
    'ACTIVE',
    'MEDIUM',
    290,
  ],
  [
    id(6),
    'CUS-22003',
    'Daniel Etim',
    'daniel.e@mail.test',
    'INDIVIDUAL',
    null,
    'KYC_IN_PROGRESS',
    null,
    0,
  ],
  [
    id(7),
    'CUS-19620',
    'Chioma Obi',
    'chioma.o@mail.test',
    'INDIVIDUAL',
    'T2',
    'RESTRICTED',
    'LOW',
    350,
  ],
  [id(8), 'CUS-20991', 'Grace Nwosu', 'grace.n@mail.test', 'INDIVIDUAL', 'T1', 'ACTIVE', 'LOW', 95],
  [
    id(9),
    'CUS-20810',
    'Samuel Eze',
    'samuel.e@mail.test',
    'INDIVIDUAL',
    'T2',
    'ACTIVE',
    'LOW',
    140,
  ],
  [
    id(10),
    'CUS-20134',
    'Tobi Oladipo',
    'tobi.o@mail.test',
    'INDIVIDUAL',
    'T1',
    'ACTIVE',
    'LOW',
    210,
  ],
  [
    id(11),
    'CUS-20356',
    'Musa Ibrahim',
    'musa.i@mail.test',
    'INDIVIDUAL',
    'T2',
    'ACTIVE',
    'LOW',
    230,
  ],
];

async function seed(admin: Kysely<unknown>) {
  const provider = envKeyProvider(env('FIELD_ENC_KEY'));
  const aliasKey = env('LOGIN_ALIAS_KEY');
  const platformDomain = env('PLATFORM_DOMAIN');
  await admin.transaction().execute(async (trx) => {
    // P4-01: currency delivered to the mock partner's prefund (10 §3 P-04), so payouts can be paid.
    // The idempotency key makes re-running post nothing.
    const account = (template: 'PAYOUT_PREFUND' | 'FX_PROVIDER') =>
      LedgerService.resolvePlatformAccount(trx, template, {
        currency: 'NGN',
        ...(template === 'PAYOUT_PREFUND' ? { partner: MOCK_PAYOUT_PARTNER } : {}),
      });
    await LedgerService.postPlatform(trx, {
      idempotencyKey: 'TREASURY_PREFUND:local-opening',
      eventType: 'TREASURY_PREFUND',
      tenantId: null,
      reference: { type: 'treasury', id: 'local-opening' },
      lines: [
        {
          account: await account('PAYOUT_PREFUND'),
          side: 'DEBIT',
          amountMinor: OPENING_PREFUND_NGN,
          currency: 'NGN',
        },
        {
          account: await account('FX_PROVIDER'),
          side: 'CREDIT',
          amountMinor: OPENING_PREFUND_NGN,
          currency: 'NGN',
        },
      ],
    });

    await ensureTenantDataKey(trx, provider, TENANT);
    // T3-03: the demo tenant reviews its own holds, so sample staff can release one in the console.
    await sql`update tenancy.tenant set compliance_mode = 'FIRST_LINE' where id = ${TENANT}`.execute(
      trx,
    );
    const { rows } = await sql<{ wrapped_key: string }>`
      select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(trx);
    const keys = tenantKeys(TENANT, await provider.unwrap(rows[0]?.wrapped_key ?? ''));

    for (const [cid, ref, name, email, type, tier, status, risk, days] of SAMPLES) {
      const inserted = await sql<{ id: string }>`
        insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier, risk_band, created_at)
        values (${cid}, ${TENANT}, ${type}, ${status}, ${ref}, ${tier}, ${risk},
                now() - make_interval(days => ${days}))
        on conflict (id) do nothing returning id`.execute(trx);
      const fresh = inserted.rows.length > 0;

      if (fresh && type === 'BUSINESS') {
        await sql`insert into customer.business (customer_id, tenant_id, legal_name)
                  values (${cid}, ${TENANT}, ${name})`.execute(trx);
      } else if (fresh) {
        const [first = '', ...rest] = name.split(' ');
        const last = rest.join(' ');
        await sql`
          insert into customer.individual_profile (customer_id, tenant_id, first_name, last_name, name_search_hash)
          values (${cid}, ${TENANT}, ${encryptField(keys, 'first_name', first)},
                  ${encryptField(keys, 'last_name', last)}, ${searchHash(keys, 'full_name', name)})`.execute(
          trx,
        );
      }

      if (email) {
        const authUser = cid.replace(/^c1/, 'e1');
        const account = cid.replace(/^c1/, 'f1');
        // Customers sign in with a tenant-specific alias login (08 §9, OQ-38), never their real email.
        const alias = loginAlias(TENANT, email, aliasKey, platformDomain);
        await sql`insert into auth.users (id, email) values (${authUser}, ${alias})
                  on conflict (id) do update set email = excluded.email`.execute(trx);
        await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
                  values (${account}, ${authUser}, 'CUSTOMER', ${TENANT}, ${email})
                  on conflict do nothing`.execute(trx);
        await sql`insert into customer.customer_user (customer_id, user_id, tenant_id, biz_role)
                  values (${cid}, ${account}, ${TENANT}, ${type === 'BUSINESS' ? 'OWNER' : null})
                  on conflict do nothing`.execute(trx);
      }
    }

    // T2-02: Tunde's personal details for the Customer 360 (FAKE, encrypted like real ones).
    await sql`
      update customer.individual_profile set
        dob = ${encryptField(keys, 'dob', '1988-04-12')},
        address = ${encryptField(
          keys,
          'address',
          JSON.stringify({
            line1: '22 Rye Lane',
            city: 'London',
            postcode: 'SE15 4QL',
            country: 'GB',
          }),
        )},
        nationality = '{NG,GB}', occupation = 'Software engineer'
      where customer_id = ${id(1)} and dob is null`.execute(trx);
    await sql`update identity.user_account set phone_e164 = '+447700900123'
              where id = 'f1000000-0000-4000-8000-000000000001' and phone_e164 is null`.execute(
      trx,
    );

    // C6-01: Tunde's saved recipients (FAKE names and account numbers, encrypted like real ones).
    const RECIPIENTS = [
      [1, 'Mama', 'Adebayo', '058', 'GTBank', '0123456785', 'FAMILY', true],
      [2, 'Kunle', 'Adebayo', '044', 'Access Bank', '0987654326', 'FAMILY', false],
      [3, 'Ngozi', 'Eze', '057', 'Zenith Bank', '1122334457', 'FRIEND', false],
      // P22-05 demo: the mock screening holds any transfer whose recipient surname is "Sanction"
      // (mocks/screening.ts) and the mock name enquiry cannot return that name, so the demo's held
      // transfer uses this recipient, saved as verified. FAKE name and account number.
      [4, 'Test', 'Sanction', '058', 'GTBank', '0001234515', 'OTHER', false],
      // P22-05 scene 3: the mock payout partner refuses any account ending 0013 (invalid account,
      // OQ-102), so a transfer to this recipient fails at the bank and the customer can correct it
      // or take a refund. FAKE name and account number (a valid GTBank NUBAN).
      [5, 'Bola', 'Adebayo', '058', 'GTBank', '1000040013', 'FAMILY', false],
    ] as const;
    for (const [
      n,
      first,
      last,
      bankCode,
      bankName,
      account,
      relationship,
      favourite,
    ] of RECIPIENTS) {
      const rid = `d1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      const added = await sql<{ id: string }>`
        insert into recipient.recipient (id, tenant_id, customer_id, status, relationship, is_favourite)
        values (${rid}, ${TENANT}, ${id(1)}, 'ACTIVE', ${relationship}, ${favourite})
        on conflict (id) do nothing returning id`.execute(trx);
      if (added.rows.length === 0) continue;
      await sql`
        insert into recipient.recipient_version (tenant_id, recipient_id, version, recipient_type,
          first_name, last_name, country, currency, payout_method, bank_code, bank_name,
          account_number, account_last4, name_enquiry_status)
        values (${TENANT}, ${rid}, 1, 'INDIVIDUAL',
          ${encryptField(keys, 'recipient_first_name', first)},
          ${encryptField(keys, 'recipient_last_name', last)}, 'NG', 'NGN', 'BANK', ${bankCode},
          ${bankName}, ${encryptField(keys, 'recipient_account_number', account)},
          ${account.slice(-4)}, 'VERIFIED')`.execute(trx);
    }

    // P22-05 demo: the console shows a residence country, so active individuals get one (FAKE data,
    // UK senders); nothing is changed once a country is on file.
    await sql`update customer.customer set residence_country = 'GB'
              where tenant_id = ${TENANT} and type = 'INDIVIDUAL' and status = 'ACTIVE'
                and residence_country is null`.execute(trx);

    // Tunde can sign in on the customer website (C2-03): password and an authenticator (TOTP)
    // factor whose secret is published here. FAKE and local only, like the staff member in seed.sql.
    const tunde = 'e1000000-0000-4000-8000-000000000001';
    await sql`
      update auth.users set
        instance_id = '00000000-0000-0000-0000-000000000000', aud = 'authenticated',
        role = 'authenticated',
        encrypted_password = extensions.crypt(${SAMPLE_CUSTOMER_LOGIN.password}, extensions.gen_salt('bf')),
        email_confirmed_at = coalesce(email_confirmed_at, now()),
        raw_app_meta_data = '{"provider":"email","providers":["email"]}',
        raw_user_meta_data = '{}', created_at = coalesce(created_at, now()), updated_at = now(),
        confirmation_token = '', recovery_token = '', email_change_token_new = '', email_change = ''
      where id = ${tunde}`.execute(trx);
    await sql`
      insert into auth.identities
        (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
      select gen_random_uuid(), u.id, u.id::text, 'email',
             jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
             now(), now(), now()
      from auth.users u where u.id = ${tunde}
      on conflict (provider_id, provider) do update set identity_data = excluded.identity_data`.execute(
      trx,
    );
    await sql`
      insert into auth.mfa_factors
        (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
      values ('e1000000-0000-4000-8000-0000000000f1', ${tunde}, 'Local authenticator', 'totp',
              'verified', now(), now(), ${SAMPLE_CUSTOMER_LOGIN.totpSecret})
      on conflict (id) do nothing`.execute(trx);
  });
}

const admin = createDatabase<unknown>({
  connectionString: direct,
  max: 1,
  applicationName: 'nexus-seed',
});
try {
  await seed(admin);
  console.log(`Sample customers seeded for tenant "nexus" (${SAMPLES.length}).`);
} finally {
  await admin.destroy();
}
