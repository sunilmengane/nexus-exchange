// story: T2-01 · LOCAL SAMPLE DATA ONLY (CLAUDE.md: never real personal data; never run against
// staging or production). `pnpm db:seed:sample`: gives the sample tenant "nexus" its data key and the
// eleven sample customers the console mock shows (same ids and references, so the still-mocked
// customer 360 keeps working), with names encrypted exactly as real customers' are (P17-01).
// Emails use the reserved .test domain. Re-running changes nothing.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  searchHash,
  tenantKeys,
} from '../src/security';

const TENANT = '10000000-0000-4000-8000-000000000001';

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
  await admin.transaction().execute(async (trx) => {
    await ensureTenantDataKey(trx, provider, TENANT);
    const { rows } = await sql<{ wrapped_key: string }>`
      select wrapped_key from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(trx);
    const keys = tenantKeys(TENANT, await provider.unwrap(rows[0]?.wrapped_key ?? ''));

    for (const [cid, ref, name, email, type, tier, status, risk, days] of SAMPLES) {
      const inserted = await sql<{ id: string }>`
        insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier, risk_band, created_at)
        values (${cid}, ${TENANT}, ${type}, ${status}, ${ref}, ${tier}, ${risk},
                now() - make_interval(days => ${days}))
        on conflict (id) do nothing returning id`.execute(trx);
      if (inserted.rows.length === 0) continue; // already seeded

      if (type === 'BUSINESS') {
        await sql`insert into customer.business (customer_id, tenant_id, legal_name)
                  values (${cid}, ${TENANT}, ${name})`.execute(trx);
      } else {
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
        await sql`insert into auth.users (id, email) values (${authUser}, ${email})
                  on conflict (id) do nothing`.execute(trx);
        await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
                  values (${account}, ${authUser}, 'CUSTOMER', ${TENANT}, ${email})
                  on conflict do nothing`.execute(trx);
        await sql`insert into customer.customer_user (customer_id, user_id, tenant_id, biz_role)
                  values (${cid}, ${account}, ${TENANT}, ${type === 'BUSINESS' ? 'OWNER' : null})
                  on conflict do nothing`.execute(trx);
      }
    }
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
