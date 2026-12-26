// story: C9-05, C9-02, C9-07, C9-04 · Test support only (integration tests of the wallet routes):
// a fresh tenant with customers, a staff member, a corridor, a recipient and transfers in any state,
// plus ledger postings made as platform work. Every run uses fresh ids; journals are immutable, so
// they are left in place. Fake data only.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { WalletCurrency } from '@nexus/core';
import { createDatabase, sql, withTenant, type Kysely, type TenantContext } from '@nexus/db';
import { LedgerService } from '../../modules/ledger';
import { openWallet } from '../../modules/wallet';
import {
  encryptField,
  ensureTenantDataKey,
  envKeyProvider,
  tenantKeyring,
  type TenantKeyring,
} from '../../security';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

export interface Person {
  readonly authUser: string;
  readonly account: string;
  readonly tenant: string;
  readonly customer: string | null;
}

export interface WalletWorld {
  readonly admin: Kysely<unknown>;
  readonly db: Kysely<unknown>;
  readonly platformDb: Kysely<unknown>;
  readonly keyring: TenantKeyring;
  readonly tenant: string;
  readonly corridor: string;
  readonly pricing: string;
  readonly people: Person[];
  /** A verified NGN bank recipient per customer id. */
  readonly recipients: Map<string, { id: string; version: string }>;
}

const META = { requestId: 'it-wallet-support', ip: null, userAgent: null };

export const customerCtx = (p: Person): TenantContext => ({
  tenantId: p.tenant,
  actorType: 'CUSTOMER',
  actorId: p.account,
  customerId: p.customer,
});

/** The stubbed verifier reads the auth user from the middle of the token. */
export const bearer = (p: Person) => ({ authorization: `Bearer x.${p.authUser}.y` });
export const stubVerifier = async (token: string) => ({
  authUserId: token.split('.')[1] ?? '',
  aal: 'aal2' as const,
});

export async function createWalletWorld(label: string): Promise<WalletWorld> {
  const admin = createDatabase<unknown>({
    connectionString: env('DATABASE_URL_DIRECT'),
    max: 1,
  });
  const db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  const platformDb = createDatabase<unknown>({
    connectionString: env('DATABASE_URL_PLATFORM'),
    max: 1,
  });
  const keyProvider = envKeyProvider(randomBytes(32).toString('base64'));
  const keyring = tenantKeyring(keyProvider);
  const tenant = randomUUID();
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${tenant}, ${`it-${label}-${tenant.slice(0, 8)}`}, 'IT', 'IT', 'GB')`.execute(
    admin,
  );
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, keyProvider, tenant));
  const corridor = randomUUID();
  await sql`insert into pricing.corridor (id, code, source_country, source_currency, dest_country,
      dest_currency, payout_method, status, min_minor, max_minor)
    values (${corridor}, 'IS-ISK_NG-NGN_BANK', 'IS', 'ISK', 'NG', 'NGN', 'BANK', 'DISABLED', 100,
      1000000)
    on conflict do nothing`.execute(admin);
  const { rows } = await sql<{ id: string }>`
    select id from pricing.corridor where code = 'IS-ISK_NG-NGN_BANK'`.execute(admin);
  const corridorId = rows[0]?.id ?? corridor;
  // One pricing row per test run, never removed (quotes of earlier runs may point at it).
  const pricing = randomUUID();
  await sql`insert into pricing.base_pricing (id, corridor_id, version, status, effective_from,
      client_margin_bps, tenant_margin_floor_bps, tenant_margin_cap_bps, fee_schedule)
    values (${pricing}, ${corridorId}, ${randomInt(1000, 2_000_000_000)}, 'SUPERSEDED', now(), 50,
      0, 100, '[]')`.execute(admin);
  return {
    admin,
    db,
    platformDb,
    keyring,
    tenant,
    corridor: corridorId,
    pricing,
    people: [],
    recipients: new Map(),
  };
}

/** A customer (ACTIVE, tier T1 unless said otherwise) or, with customer false, tenant staff. */
export async function addPerson(
  w: WalletWorld,
  opts: { customer: boolean; status?: string; tier?: string } = { customer: true },
): Promise<Person> {
  const p: Person = {
    authUser: randomUUID(),
    account: randomUUID(),
    tenant: w.tenant,
    customer: opts.customer ? randomUUID() : null,
  };
  const email = `${p.account}@test.invalid`;
  await sql`insert into auth.users (id, email) values (${p.authUser}, ${email})`.execute(w.admin);
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
            values (${p.account}, ${p.authUser}, ${p.customer ? 'CUSTOMER' : 'TENANT_STAFF'},
                    ${p.tenant}, ${email})`.execute(w.admin);
  if (p.customer) {
    await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
              values (${p.customer}, ${p.tenant}, 'INDIVIDUAL', ${opts.status ?? 'ACTIVE'},
                      ${`CUS-${randomInt(100000, 999999)}`}, ${opts.tier ?? 'T1'})`.execute(
      w.admin,
    );
    await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
              values (${p.customer}, ${p.account}, ${p.tenant})`.execute(w.admin);
  } else {
    await sql`insert into identity.staff_role_assignment (user_id, role_id)
              select ${p.account}, id from identity.role where code = 'TENANT_ADMIN' and tenant_id is null`.execute(
      w.admin,
    );
  }
  w.people.push(p);
  return p;
}

async function recipientOf(w: WalletWorld, p: Person) {
  const known = w.recipients.get(p.customer ?? '');
  if (known) return known;
  const keys = await withTenant(
    w.db,
    { tenantId: w.tenant, actorType: 'SYSTEM', actorId: null },
    (trx) => w.keyring.forTenant(trx, w.tenant),
  );
  const id = randomUUID();
  const version = randomUUID();
  await sql`insert into recipient.recipient (id, tenant_id, customer_id, status, relationship)
            values (${id}, ${w.tenant}, ${p.customer}, 'VERIFIED', 'FAMILY')`.execute(w.admin);
  const enc = (field: string, v: string) => encryptField(keys, field, v);
  await sql`insert into recipient.recipient_version (id, tenant_id, recipient_id, version,
      recipient_type, first_name, last_name, country, currency, payout_method, bank_code, bank_name,
      account_number, account_last4)
    values (${version}, ${w.tenant}, ${id}, 1, 'INDIVIDUAL', ${enc('recipient_first_name', 'Mama')},
      ${enc('recipient_last_name', 'Bello')}, 'NG',
      'NGN', 'BANK', '058', 'GTBank', ${enc('recipient_account_number', '0123456785')}, '6785')`.execute(
    w.admin,
  );
  const made = { id, version };
  w.recipients.set(p.customer ?? '', made);
  return made;
}

/** Test setup only: puts a transfer in a state the guard would not let it reach in one step. */
export const forceStatus = (w: WalletWorld, id: string, status: string) =>
  w.admin.transaction().execute(async (trx) => {
    await sql`set local session_replication_role = replica`.execute(trx);
    await sql`update transfer.transfer set status = ${status}, last_event = 'forced',
      version = version + 1 where id = ${id}::uuid`.execute(trx);
  });

/** A GBP → NGN transfer of the customer's, £sendMinor + £3.00 fee, locked for 15 minutes. */
export async function newTransfer(
  w: WalletWorld,
  p: Person,
  opts: { status?: string; payInMethod?: string; sendMinor?: bigint; lockMinutes?: number } = {},
): Promise<{ id: string; ref: string; quote: string; totalMinor: bigint }> {
  const recipient = await recipientOf(w, p);
  const id = randomUUID();
  const quote = randomUUID();
  const send = opts.sendMinor ?? 50_000n;
  const total = send + 300n;
  const lock = opts.lockMinutes ?? 15;
  await sql`insert into pricing.quote (id, tenant_id, customer_id, corridor_id, type, send_minor,
      send_currency, receive_minor, receive_currency, mode, provider_rate, customer_rate,
      client_margin_bps, tenant_margin_bps, mid_stale, client_fee_minor, cost_recovery_minor,
      tenant_fee_minor, fee_minor, total_minor, tenant_fx_revenue_minor, client_fx_revenue_minor,
      client_fee_share_minor, base_pricing_id, locked_at, expires_at, created_at)
    values (${quote}, ${w.tenant}, ${p.customer}, ${w.corridor}, 'LOCKED', ${send}, 'GBP',
      ${send * 1976n}, 'NGN', 'SEND', 1994, 1976, 50, 40, true, 300, 200, 0, 300, ${total}, 200,
      250, 100, ${w.pricing}, now(), now() + make_interval(mins => ${lock}), now())`.execute(
    w.admin,
  );
  const ref = `NX-261226-${Array.from({ length: 6 }, () => '0123456789'[randomInt(10)]).join('')}`;
  await sql`insert into transfer.transfer (id, tenant_id, customer_id, ref, corridor_id, status,
      last_event, quote_id, purpose, send_minor, send_currency, fee_minor, total_minor,
      receive_minor, receive_currency, customer_rate, recipient_id, recipient_version_id,
      pay_in_method, created_by_user_id, expires_at, channel)
    values (${id}, ${w.tenant}, ${p.customer}, ${ref}, ${w.corridor}, 'AWAITING_PAYMENT', 'create',
      ${quote}, 'GIFT', ${send}, 'GBP', 300, ${total}, ${send * 1976n}, 'NGN', 1976, ${recipient.id},
      ${recipient.version}, ${opts.payInMethod ?? 'WALLET'}, ${p.account},
      now() + interval '24 hours', 'WEB')`.execute(w.admin);
  if (opts.status && opts.status !== 'AWAITING_PAYMENT') await forceStatus(w, id, opts.status);
  return { id, ref, quote, totalMinor: total };
}

/** Posts a two-line journal as platform work (SYSTEM) and returns its id. */
export async function postAsPlatform(
  w: WalletWorld,
  p: Person,
  opts: {
    eventType: string;
    reference: { type: string; id: string };
    currency: WalletCurrency;
    minor: bigint;
    /** IN: Dr SAFEGUARD_BANK / Cr CUSTOMER_WALLET; OUT: Dr CUSTOMER_WALLET / Cr TRANSFER_PAYABLE. */
    direction: 'IN' | 'OUT';
  },
): Promise<string> {
  await withTenant(w.db, customerCtx(p), (trx) =>
    openWallet(trx, customerCtx(p), META, p.customer ?? '', opts.currency),
  );
  return w.platformDb.transaction().execute(async (trx) => {
    await sql`select set_config('app.actor_type', 'SYSTEM', true)`.execute(trx);
    const wallet = await LedgerService.resolvePlatformAccount(trx, 'CUSTOMER_WALLET', {
      currency: opts.currency,
      tenantId: p.tenant,
      customerId: p.customer ?? '',
    });
    const other =
      opts.direction === 'IN'
        ? await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', {
            currency: opts.currency,
          })
        : await LedgerService.resolvePlatformAccount(trx, 'TRANSFER_PAYABLE', {
            currency: opts.currency,
            tenantId: p.tenant,
          });
    const [dr, cr] = opts.direction === 'IN' ? [other, wallet] : [wallet, other];
    return LedgerService.postPlatform(trx, {
      idempotencyKey: `${opts.eventType}:${opts.reference.id}`,
      eventType: opts.eventType,
      tenantId: p.tenant,
      reference: opts.reference,
      lines: [
        { account: dr, side: 'DEBIT', amountMinor: opts.minor, currency: opts.currency },
        { account: cr, side: 'CREDIT', amountMinor: opts.minor, currency: opts.currency },
      ],
    });
  });
}

/** Removes what the world made (journals stay: they are immutable). */
export async function destroyWalletWorld(w: WalletWorld, extraTables: string[] = []) {
  const t = w.tenant;
  for (const table of [
    ...extraTables,
    'audit.audit_event',
    'jobs.outbox_event',
    'transfer.transfer_status_history',
    'transfer.transfer',
    'pricing.quote',
    'wallet.wallet',
    'recipient.recipient_version',
    'recipient.recipient',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${t}`
      .execute(w.admin)
      .catch(() => undefined);
  }
  const accounts = w.people.map((p) => p.account);
  await sql`delete from identity.staff_role_assignment where user_id = any(${accounts}::uuid[])`.execute(
    w.admin,
  );
  for (const table of ['customer.customer_user', 'customer.customer', 'identity.user_account']) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${t}`
      .execute(w.admin)
      .catch(() => undefined);
  }
  const authUsers = w.people.map((p) => p.authUser);
  await sql`delete from auth.users where id = any(${authUsers}::uuid[])`.execute(w.admin);
  await Promise.all([w.admin.destroy(), w.db.destroy(), w.platformDb.destroy()]);
}
