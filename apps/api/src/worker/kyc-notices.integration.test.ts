// story: C3-02, C3-04 · 17 · rules 5, 12 · OQ-225 · The customer hears of an information request and
// of their upgrade's outcome, by email, never with the reason or the reviewer's words.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mockEmail, mockSms, type MessagingPorts } from '../modules/integrations';
import { kycNoticeConsumer } from './consumers';
import { drain } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const T = randomUUID();
const outbox = mkdtempSync(join(tmpdir(), 'nexus-kyc-notify-it-'));
const messaging: MessagingPorts = { email: mockEmail(outbox), sms: mockSms(outbox) };
const tell = () =>
  drain(platform, { consumers: [kycNoticeConsumer({ messaging: () => messaging })] });

let admin: Kysely<unknown>;
let platform: Kysely<unknown>;

const emails = (to: string) => {
  const file = join(outbox, 'email.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { to: string; subject: string; text: string; reference: string })
    .filter((m) => m.to === to);
};

/** An ACTIVE T1 customer with their login, and an upgrade to T2 that a reviewer has just decided. */
async function decidedUpgrade(
  outcome: 'APPROVED' | 'REJECTED' | 'INFO_REQUESTED',
  kind: 'TIER_UPGRADE' | 'ONBOARDING' = 'TIER_UPGRADE',
) {
  const customer = randomUUID();
  const authUser = randomUUID();
  const account = randomUUID();
  const applicant = randomUUID();
  const email = `k-${account.slice(0, 8)}@mail.test`;
  await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, status)
            values (${account}, ${authUser}, 'CUSTOMER', ${T}, ${email}, 'ACTIVE')`.execute(admin);
  await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
            values (${customer}, ${T}, 'INDIVIDUAL', 'ACTIVE',
                    ${`CUS-${randomInt(10_000_000, 99_999_999)}`}, 'T1')`.execute(admin);
  await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
            values (${customer}, ${account}, ${T})`.execute(admin);
  await sql`insert into kyc.applicant (id, tenant_id, subject_type, subject_id, external_ref,
              provider, level, kind, target_tier)
            values (${applicant}, ${T}, 'CUSTOMER', ${customer},
              ${kind === 'TIER_UPGRADE' ? `upgrade-${applicant}` : customer},
              ${kind === 'TIER_UPGRADE' ? 'internal' : 'mock-kyc'},
              ${kind === 'TIER_UPGRADE' ? 'tier-upgrade' : 'basic'}, ${kind},
              ${kind === 'TIER_UPGRADE' ? 'T2' : null})`.execute(admin);
  for (const status of ['IN_PROGRESS', 'SUBMITTED', 'PENDING_REVIEW', outcome]) {
    await sql`update kyc.applicant set status = ${status}, version = version + 1
              where id = ${applicant}`.execute(admin);
  }
  await sql`insert into kyc.review_event (tenant_id, applicant_id, type, level, reason_code,
              template_key, tier, rationale, actor_type, actor_id)
            values (${T}, ${applicant}, ${outcome}, 'FIRST_LINE',
              ${outcome === 'REJECTED' ? 'SUSPECTED_FRAUD' : null},
              ${outcome === 'INFO_REQUESTED' ? 'kyc.info.proof_of_address' : null},
              ${outcome === 'APPROVED' ? 'T2' : null},
              'Payslip figures look edited, refer', 'TENANT_STAFF', ${randomUUID()})`.execute(
    admin,
  );
  // The move's outbox event, as moveApplicant writes it.
  await sql`insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
            values (${T}, 'kyc_applicant', ${applicant}, ${`kyc_applicant.${outcome.toLowerCase()}`},
              ${JSON.stringify({ applicantId: applicant, customerId: customer, from: 'PENDING_REVIEW', to: outcome })}::jsonb)`.execute(
    admin,
  );
  return { email, applicant };
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${T}, ${`it-kycn-${T.slice(0, 8)}`}, 'IT', 'Brand KYC', 'GB')`.execute(admin);
});

afterAll(async () => {
  await sql`delete from jobs.outbox_event where tenant_id = ${T}`.execute(admin);
  await Promise.all([admin?.destroy(), platform?.destroy()]);
  rmSync(outbox, { recursive: true, force: true });
});

describe('C3-02, C3-04 KYC notices', () => {
  it('C3-02 the customer is notified of the outcome without any reason', async () => {
    const approved = await decidedUpgrade('APPROVED');
    const rejected = await decidedUpgrade('REJECTED');
    const asked = await decidedUpgrade('INFO_REQUESTED');
    await tell();
    await tell(); // handled once: a second drain sends nothing more
    for (const { email } of [approved, rejected, asked]) {
      const sent = emails(email);
      expect(sent).toHaveLength(1);
      // Rule 12: no reason code, template or reviewer's words; no review or compliance language.
      // (The copy only: the message's own `reference` field is not copy.)
      const text = JSON.stringify(sent.map((m) => [m.subject, m.text]));
      expect(text).not.toMatch(/SUSPECTED_FRAUD|edited|refer|kyc\.info|review|compliance|MLRO/i);
      expect(text).toContain('Brand KYC');
    }
    expect(emails(approved.email)[0]?.subject).toMatch(/limit/i);
    expect(emails(rejected.email)[0]?.text).not.toBe(emails(approved.email)[0]?.text);
    const rows = await sql<{ event_key: string; status: string }>`
      select event_key, status from notify.message where tenant_id = ${T} order by event_key`.execute(
      admin,
    );
    expect(rows.rows).toEqual([
      { event_key: 'kyc.infoRequested', status: 'SENT' },
      { event_key: 'kyc.upgradeApproved', status: 'SENT' },
      { event_key: 'kyc.upgradeDeclined', status: 'SENT' },
    ]);
  });

  it('C3-04 an onboarding approval or rejection sends no email yet (OQ-225)', async () => {
    const approved = await decidedUpgrade('APPROVED', 'ONBOARDING');
    const rejected = await decidedUpgrade('REJECTED', 'ONBOARDING');
    await tell();
    expect(emails(approved.email)).toEqual([]);
    expect(emails(rejected.email)).toEqual([]);
    const rows = await sql<{ n: number }>`
      select count(*)::int as n from notify.message
      where source_event_id in (select id from jobs.outbox_event
                                where aggregate_id in (${approved.applicant}, ${rejected.applicant}))`.execute(
      admin,
    );
    expect(rows.rows[0]?.n).toBe(0);
  });
});
