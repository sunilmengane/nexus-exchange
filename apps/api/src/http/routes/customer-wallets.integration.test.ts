// story: C9-01, P7-01 · 11 §3 · BR-WL-01, BR-WL-03 · rules 1, 2, 4, 10 · GET /v1/customer/wallets end
// to end against the local database: token (verifier stubbed), withTenant() RLS, balances from the
// ledger (available = posted − held), the modules.wallet switch. Fresh ids every run.
import { randomUUID } from 'node:crypto';
import type { FlagKey, SwitchState } from '@nexus/core';
import {
  createDatabase,
  sql,
  withTenant,
  type Kysely,
  type TenantContext,
  type Transaction,
} from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { LedgerService } from '../../modules/ledger';
import type { SwitchResolver } from '../../modules/platform-settings';
import { openWallet } from '../../modules/wallet';
import { databaseActorResolver } from '../auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = randomUUID();
const TENANT_B = randomUUID();
const META = { requestId: 'it-wallets', ip: null, userAgent: null };
interface Person {
  authUser: string;
  account: string;
  tenant: string;
  customer: string | null;
}
const person = (tenant: string, customer: boolean): Person => ({
  authUser: randomUUID(),
  account: randomUUID(),
  tenant,
  customer: customer ? randomUUID() : null,
});
const tunde = person(TENANT_A, true);
const ada = person(TENANT_A, true);
const bola = person(TENANT_B, true);
const staff = person(TENANT_A, false);

let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let platformDb: Kysely<unknown>;
let app: ReturnType<typeof createApp>;
let walletSwitch: SwitchState = { enabled: true };

const switches: SwitchResolver = {
  resolve: async (key: FlagKey) => (key === 'modules.wallet' ? walletSwitch : { enabled: true }),
  isEnabled: async (key: FlagKey) => key !== 'modules.wallet' || walletSwitch.enabled,
};

const customerCtx = (p: Person): TenantContext => ({
  tenantId: p.tenant,
  actorType: 'CUSTOMER',
  actorId: p.account,
  customerId: p.customer,
});
const asCustomer = <T>(p: Person, fn: (trx: Transaction<unknown>) => Promise<T>) =>
  withTenant(db, customerCtx(p), fn);

/** P-11 top-up settled: Dr SAFEGUARD_BANK / Cr CUSTOMER_WALLET (posted here as platform work). */
async function credit(p: Person, currency: 'GBP' | 'EUR', minor: bigint) {
  const wallet = await asCustomer(p, (trx) =>
    openWallet(trx, customerCtx(p), META, p.customer ?? '', currency),
  );
  await platformDb.transaction().execute(async (trx) => {
    await sql`select set_config('app.actor_type', 'SYSTEM', true)`.execute(trx);
    const safeguard = await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', {
      currency,
    });
    const account = await LedgerService.resolvePlatformAccount(trx, 'CUSTOMER_WALLET', {
      currency,
      tenantId: p.tenant,
      customerId: p.customer ?? '',
    });
    expect(account.id).toBe(wallet.ledgerAccountId);
    const topUp = randomUUID();
    await LedgerService.postPlatform(trx, {
      idempotencyKey: `WALLET_TOPUP:${topUp}`,
      eventType: 'WALLET_TOPUP',
      tenantId: p.tenant,
      reference: { type: 'wallet_tx', id: topUp },
      lines: [
        { account: safeguard, side: 'DEBIT', amountMinor: minor, currency },
        { account, side: 'CREDIT', amountMinor: minor, currency },
      ],
    });
  });
  return wallet;
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  platformDb = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 1 });
  for (const id of [TENANT_A, TENANT_B]) {
    await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
              values (${id}, ${`it-wal-${id.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(admin);
  }
  let ref = Math.floor(Math.random() * 900_000) + 100_000;
  for (const p of [tunde, ada, bola, staff]) {
    const email = `${p.account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${p.authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${p.account}, ${p.authUser}, ${p.customer ? 'CUSTOMER' : 'TENANT_STAFF'},
                      ${p.tenant}, ${email})`.execute(admin);
    if (p.customer) {
      await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
                values (${p.customer}, ${p.tenant}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${ref++}`}, 'T1')`.execute(
        admin,
      );
      await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
                values (${p.customer}, ${p.account}, ${p.tenant})`.execute(admin);
    } else {
      await sql`insert into identity.staff_role_assignment (user_id, role_id)
                select ${p.account}, id from identity.role where code = 'TENANT_ADMIN' and tenant_id is null`.execute(
        admin,
      );
    }
  }
  app = createApp({
    wallet: {
      db,
      switches,
      auth: {
        verifyToken: async (token) => ({ authUserId: token.split('.')[1] ?? '', aal: 'aal2' }),
        resolveActor: databaseActorResolver(db),
      },
    },
  });
});

afterAll(async () => {
  const tenants = [TENANT_A, TENANT_B];
  // Ledger journals are immutable by design; the run's ids are fresh, so they are left in place.
  await sql`delete from audit.audit_event where tenant_id = any(${tenants}::uuid[])`
    .execute(admin)
    .catch(() => undefined);
  await sql`delete from wallet.wallet where tenant_id = any(${tenants}::uuid[])`.execute(admin);
  const accounts = [tunde, ada, bola, staff].map((p) => p.account);
  await sql`delete from identity.staff_role_assignment where user_id = any(${accounts}::uuid[])`.execute(
    admin,
  );
  for (const table of ['customer.customer_user', 'customer.customer', 'identity.user_account']) {
    await sql`delete from ${sql.table(table)} where tenant_id = any(${tenants}::uuid[])`.execute(
      admin,
    );
  }
  const authUsers = [tunde, ada, bola, staff].map((p) => p.authUser);
  await sql`delete from auth.users where id = any(${authUsers}::uuid[])`.execute(admin);
  await sql`delete from tenancy.tenant where id = any(${tenants}::uuid[])`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy(), platformDb?.destroy()]);
});

const get = (p: Person | null) =>
  app.request('/v1/customer/wallets', {
    headers: p ? { authorization: `Bearer x.${p.authUser}.y` } : {},
  });
type Wallet = Record<string, unknown> & { currency: string };
const walletsOf = async (p: Person) => ((await (await get(p)).json()) as { data: Wallet[] }).data;

describe('GET /v1/customer/wallets (C9-01)', () => {
  it('401 without a token, 403 for staff (customers only)', async () => {
    expect((await get(null)).status).toBe(401);
    expect((await get(staff)).status).toBe(403);
  });

  it('a customer with no wallet sees GBP then EUR at zero, nothing opened by reading', async () => {
    const res = await get(ada);
    expect(res.status).toBe(200);
    const zero = (currency: string) => ({ amountMinor: '0', currency });
    expect(((await res.json()) as { data: Wallet[] }).data).toEqual([
      {
        id: null,
        currency: 'GBP',
        status: 'ACTIVE',
        available: zero('GBP'),
        reserved: zero('GBP'),
        balance: zero('GBP'),
      },
      {
        id: null,
        currency: 'EUR',
        status: 'ACTIVE',
        available: zero('EUR'),
        reserved: zero('EUR'),
        balance: zero('EUR'),
      },
    ]);
    const { rows } =
      await sql`select 1 from wallet.wallet where customer_id = ${ada.customer}`.execute(admin);
    expect(rows).toHaveLength(0);
  });

  it('balances are the ledger’s: available = balance − reserved (BR-WL-03)', async () => {
    const gbp = await credit(tunde, 'GBP', 482_055n);
    await credit(tunde, 'EUR', 125_000n);
    await asCustomer(tunde, async (trx) => {
      const account = await LedgerService.resolveAccount(trx, 'CUSTOMER_WALLET', {
        currency: 'GBP',
        tenantId: TENANT_A,
        customerId: tunde.customer ?? '',
      });
      expect(account.id).toBe(gbp.ledgerAccountId);
      const transfer = randomUUID();
      await LedgerService.placeHold(trx, {
        idempotencyKey: `WALLET_HOLD:${transfer}`,
        eventType: 'WALLET_HOLD',
        tenantId: TENANT_A,
        reference: { type: 'transfer', id: transfer },
        account,
        amountMinor: 30_240n,
      });
    });
    const [gbpWallet, eurWallet] = await walletsOf(tunde);
    expect(gbpWallet).toMatchObject({
      id: gbp.id,
      currency: 'GBP',
      status: 'ACTIVE',
      balance: { amountMinor: '482055', currency: 'GBP' },
      reserved: { amountMinor: '30240', currency: 'GBP' },
      available: { amountMinor: '451815', currency: 'GBP' },
    });
    expect(eurWallet).toMatchObject({ available: { amountMinor: '125000', currency: 'EUR' } });
  });

  it('rule 4: another customer, even of the same brand, never sees those balances', async () => {
    await credit(bola, 'GBP', 10_000n);
    expect((await walletsOf(ada)).map((w) => w.id)).toEqual([null, null]);
    expect((await walletsOf(bola))[0]).toMatchObject({ balance: { amountMinor: '10000' } });
    const tundeIds = (await walletsOf(tunde)).map((w) => w.id);
    expect((await walletsOf(bola)).map((w) => w.id)).not.toContain(tundeIds[0]);
  });

  it('opening twice returns the same wallet and audits it once', async () => {
    const first = await asCustomer(ada, (trx) =>
      openWallet(trx, customerCtx(ada), META, ada.customer ?? '', 'EUR'),
    );
    const again = await asCustomer(ada, (trx) =>
      openWallet(trx, customerCtx(ada), META, ada.customer ?? '', 'EUR'),
    );
    expect(again).toEqual(first);
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from audit.audit_event
      where action = 'wallet.open' and target_id = ${first.id}`.execute(admin);
    expect(rows[0]?.n).toBe(1);
  });

  it('rule 10: modules.wallet Off answers 503 MODULE_DISABLED, tenant Off 403', async () => {
    walletSwitch = { enabled: false, disabledBy: 'PLATFORM' };
    const off = await get(tunde);
    expect(off.status).toBe(503);
    expect(((await off.json()) as { code: string }).code).toBe('MODULE_DISABLED');
    walletSwitch = { enabled: false, disabledBy: 'TENANT' };
    expect((await get(tunde)).status).toBe(403);
    walletSwitch = { enabled: true };
  });
});
