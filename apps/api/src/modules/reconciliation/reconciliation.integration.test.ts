// story: P13-01, P13-02 · 10 §7, §3 P-12 · 09 §12 · OQ-96 · rules 1, 2, 3, 4
// Reconciliation v1 against the local stack: a mock safeguarding bank feed is imported and matched
// to SAFEGUARD_BANK journals. Journals are immutable and the account is shared, so every test uses
// its own value dates (in 2024-25, in USD, which nothing else posts to) and its own statement source.
// v1 allows one source per ledger account, so each test's source is removed after it (as admin).
import { AppError } from '@nexus/core';
import { createDatabase, sql, type Kysely, type Transaction } from '@nexus/db';
import { withPlatform, type PlatformContext } from '@nexus/db/platform';
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockAccounts, type AccountTransaction, type MockAccounts } from '../integrations';
import { LedgerService } from '../ledger';
import {
  fetchStatement,
  findSource,
  importStatement,
  listBreaks,
  postBreakToSuspense,
  type ReconActor,
  type StatementSource,
} from './index';
import { unexplainedDifference } from './matching';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

let admin: Kysely<unknown>;
let platform: Kysely<unknown>;
const logged = vi.spyOn(console, 'error');
const staff: PlatformContext = { actorType: 'PLATFORM_STAFF', actorId: randomUUID() };
const actor: ReconActor = {
  ctx: staff,
  meta: { requestId: 'it-recon-0001', ip: null, userAgent: null },
};

const WHY = 'Payer unknown; reference is not ours';

// A fresh ten-day window per test, somewhere in 2024.
let day = randomInt(0, 200);
const iso = (offset: number) =>
  new Date(Date.UTC(2024, 0, 1) + (day + offset) * 86_400_000).toISOString().slice(0, 10);

let bank: MockAccounts;
let source: StatementSource;

const run = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => withPlatform(platform, staff, fn);

/** A pay-in swept from the mock open-banking provider into the safeguarding bank. */
async function sweep(
  minor: bigint,
  valueDate: string,
  ref: string = randomUUID(),
): Promise<string> {
  return run(async (trx) => {
    const bankAcct = await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', {
      currency: 'USD',
    });
    const clearing = await LedgerService.resolvePlatformAccount(trx, 'PAYIN_CLEARING', {
      currency: 'USD',
      provider: 'MOCK_OB',
    });
    return LedgerService.postPlatform(trx, {
      idempotencyKey: `PAYIN_SWEPT:${ref}`,
      eventType: 'PAYIN_SWEPT',
      tenantId: null,
      reference: { type: 'payment_intent', id: ref },
      valueDate,
      lines: [
        { account: bankAcct, side: 'DEBIT', amountMinor: minor, currency: 'USD' },
        { account: clearing, side: 'CREDIT', amountMinor: minor, currency: 'USD' },
      ],
    });
  });
}

const line = (over: Partial<AccountTransaction> = {}): AccountTransaction => ({
  id: `L-${randomUUID()}`,
  valueDate: iso(1),
  bookingDate: null,
  amountMinor: BigInt(randomInt(10_000, 99_999)),
  currency: 'USD',
  direction: 'CREDIT',
  counterparty: null,
  reference: null,
  ...over,
});

const importRange = async (from = iso(0), to = iso(3), now?: Date) => {
  const statement = await fetchStatement(bank, source, from, to, now);
  return run((trx) => importStatement(trx, source, statement, actor));
};

/** The SAFEGUARD_BANK:USD ledger position at the end of a day (shared account, so read it fresh). */
const positionAt = (date: string) =>
  run((trx) => LedgerService.platformAccountPosition(trx, 'SAFEGUARD_BANK:USD', date));

const balanceBreaks = async () => {
  const { rows } = await sql<{ status: string; amount: string; resolution: string | null }>`
    select status, amount_minor::text as amount, resolution from recon.break
    where source_id = ${source.id} and type = 'BALANCE_DIFFERENCE' order by ref`.execute(admin);
  return rows;
};

const openBreaks = () =>
  run((trx) => listBreaks(trx, { status: 'OPEN', limit: 200, canPost: true })).then((page) =>
    page.data.filter((b) => b.source.code === source.code),
  );

const counts = async () => {
  const { rows } = await sql<{ lines: number; matches: number; breaks: number; journals: number }>`
    select (select count(*)::int from recon.statement_line where source_id = ${source.id}) as lines,
           (select count(*)::int from recon.match m join recon.statement_line l on l.id = m.statement_line_id
             where l.source_id = ${source.id}) as matches,
           (select count(*)::int from recon.break where source_id = ${source.id}) as breaks,
           (select count(*)::int from ledger.journal
             where value_date between ${iso(-1)}::date and ${iso(9)}::date) as journals`.execute(
    admin,
  );
  return rows[0];
};

/** The account's posted balance, read as the test's admin (app_platform has no read on ledger.balance). */
const postedMinor = async (accountId: string) => {
  const { rows } = await sql<{ posted: string }>`
    select posted_minor::text as posted from ledger.balance where account_id = ${accountId}::uuid`.execute(
    admin,
  );
  return BigInt(rows[0]?.posted ?? '0');
};

const alerts = () =>
  logged.mock.calls
    .map(([text]) => {
      try {
        return JSON.parse(String(text)) as {
          alert?: string;
          type?: string;
          amountMinor?: string;
          unexplainedMinor?: string;
        };
      } catch {
        return {};
      }
    })
    .filter((l) => l.alert === 'recon.difference');

/** Removes a source and everything stored for it (as admin: nothing else may delete). */
async function removeSources(where: 'one' | 'stray', id = ''): Promise<void> {
  const ids =
    where === 'one'
      ? sql`select ${id}::uuid`
      : sql`select id from recon.statement_source where code like 'IT\_%'`;
  await sql`delete from recon.match where statement_line_id in
              (select id from recon.statement_line where source_id in (${ids}))`.execute(admin);
  await sql`delete from recon.break where source_id in (${ids})`.execute(admin);
  await sql`delete from recon.statement_line where source_id in (${ids})`.execute(admin);
  await sql`delete from recon.statement where source_id in (${ids})`.execute(admin);
  await sql`delete from recon.statement_source where id in (${ids})`.execute(admin);
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 3 });
  // A run that stopped half-way leaves its source, and v1 allows one source per ledger account.
  await removeSources('stray');
});

afterAll(async () => {
  logged.mockRestore();
  await admin.destroy();
  await platform.destroy();
});

afterEach(async () => {
  if (source) await removeSources('one', source.id);
});

beforeEach(async () => {
  logged.mockClear();
  logged.mockImplementation(() => {});
  day += 20;
  bank = mockAccounts();
  const code = `IT_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
  await sql`insert into recon.statement_source (code, provider, account_ref, currency, format)
            values (${code}, 'mock-bank', ${`ACC-${code}`}, 'USD', 'API')`.execute(admin);
  const found = await run((trx) => findSource(trx, code));
  if (!found) throw new Error('source not stored');
  source = found;
});

describe('P13-01, P13-02 reconciliation v1', () => {
  it('a statement line with our reference matches its journal', async () => {
    const ref = randomUUID();
    const byRef = await sweep(50_300n, iso(1), ref);
    const byFuzzy = await sweep(12_345n, iso(1));
    bank.add(source.accountRef, line({ amountMinor: 50_300n, reference: ref }));
    // No reference, a day later, the provider as counterparty: amount + date ± 1 + counterparty.
    bank.add(
      source.accountRef,
      line({ amountMinor: 12_345n, valueDate: iso(2), counterparty: 'Mock OB' }),
    );

    const result = await importRange();

    expect(result).toMatchObject({ linesAdded: 2, matchedByReference: 1, matchedFuzzy: 1 });
    const { rows } = await sql<{ journal_id: string; method: string }>`
      select m.journal_id, m.method from recon.match m
      join recon.statement_line l on l.id = m.statement_line_id
      where l.source_id = ${source.id} order by m.method`.execute(admin);
    expect(rows).toEqual([
      { journal_id: byFuzzy, method: 'AUTO_FUZZY' },
      { journal_id: byRef, method: 'AUTO_REF' },
    ]);
    expect(await openBreaks()).toEqual([]);
  });

  it('a line with no match appears as unmatched and as suspense if posted', async () => {
    const unknown = line({ amountMinor: 7_700n, reference: 'NOT-OURS-1' });
    bank.add(source.accountRef, unknown);
    bank.add(source.accountRef, line({ amountMinor: 900n, direction: 'DEBIT' }));

    const result = await importRange();
    expect(result.breaksOpened.map((b) => b.type).sort()).toEqual([
      'UNMATCHED_LINE',
      'UNMATCHED_LINE',
    ]);
    const [credit, debit] = (await openBreaks()).sort((a, b) =>
      Number(BigInt(b.amount.amountMinor) - BigInt(a.amount.amountMinor)),
    );
    expect(credit).toMatchObject({
      type: 'UNMATCHED_LINE',
      status: 'OPEN',
      amount: { amountMinor: '7700', currency: 'USD' },
      line: { reference: 'NOT-OURS-1', direction: 'CREDIT', valueDate: unknown.valueDate },
      suspense: null,
      actions: ['POST_TO_SUSPENSE'],
    });
    expect(credit?.ref).toMatch(/^BRK-\d+$/);
    // Money out that we cannot explain is never "suspense": a person looks at it.
    expect(debit).toMatchObject({ amount: { amountMinor: '-900' }, actions: [] });

    const suspense = await run((trx) =>
      LedgerService.resolvePlatformAccount(trx, 'SUSPENSE_UNMATCHED', { currency: 'USD' }),
    );
    const before = await postedMinor(suspense.id);
    const posted = await run((trx) => postBreakToSuspense(trx, actor, credit?.id ?? '', WHY));
    expect(posted).toMatchObject({ status: 'OPEN', actions: [] });
    expect(posted.suspense?.journalId).toMatch(/^[0-9a-f-]{36}$/);
    const after = await postedMinor(suspense.id);
    expect(after - before).toBe(7_700n);

    // P-12 into SAFEGUARD_BANK, so the line is now matched to it (a person did it).
    const { rows } = await sql<{
      method: string;
      matched_by: string;
      event_type: string;
      idempotency_key: string;
      reference_id: string;
    }>`
      select m.method, m.matched_by, j.event_type, j.idempotency_key, m.reference_id
      from recon.match m
      join ledger.journal j on j.id = m.journal_id
      where m.journal_id = ${posted.suspense?.journalId ?? ''}::uuid`.execute(admin);
    expect(rows).toEqual([
      {
        method: 'MANUAL',
        matched_by: staff.actorId,
        event_type: 'UNMATCHED_FUNDS',
        // M6: the key names what it is keyed on (a ':' is not allowed in a reference id, 10 §1.3).
        idempotency_key: `UNMATCHED_FUNDS:LINE-${credit?.line?.id ?? ''}`,
        // The match names the journal's reference, as for every other match.
        reference_id: `LINE-${credit?.line?.id ?? ''}`,
      },
    ]);

    // Again: the same journal, nothing new (ledger key UNMATCHED_FUNDS:LINE-{line}).
    const journals = (await counts())?.journals;
    const again = await run((trx) => postBreakToSuspense(trx, actor, credit?.id ?? '', WHY));
    expect(again.suspense?.journalId).toBe(posted.suspense?.journalId);
    expect((await counts())?.journals).toBe(journals);
    await expect(
      run((trx) => postBreakToSuspense(trx, actor, debit?.id ?? '', WHY)),
    ).rejects.toThrow(expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }));
  });

  it('a difference between ledger and statement raises an alert', async () => {
    const matched = line({ amountMinor: 20_000n, reference: randomUUID() });
    await sweep(20_000n, matched.valueDate, matched.reference ?? '');
    // In the ledger, not on the statement (on its first day: the last business day waits, M3).
    const missing = await sweep(4_400n, iso(0));
    const to = iso(3);
    const position = await run((trx) =>
      LedgerService.platformAccountPosition(trx, 'SAFEGUARD_BANK:USD', to),
    );
    bank.add(source.accountRef, matched);
    bank.setBalance(source.accountRef, 'USD', to, position + 1n);

    const result = await importRange(iso(0), to);

    expect(result.balanceDifferenceMinor).toBe(1n);
    expect(result.breaksOpened.map((b) => b.type).sort()).toEqual([
      'BALANCE_DIFFERENCE',
      'UNMATCHED_LEDGER',
    ]);
    expect(
      alerts()
        .map((a) => a.type)
        .sort(),
    ).toEqual(['BALANCE_DIFFERENCE', 'UNMATCHED_LEDGER']);
    // Unexplained: 1 more than the ledger, and the bank lacks the 4,400 the ledger holds (I2).
    expect(alerts().find((a) => a.type === 'BALANCE_DIFFERENCE')).toMatchObject({
      amountMinor: '1',
      unexplainedMinor: '4401',
    });
    expect(result.unexplainedDifferenceMinor).toBe(4_401n);
    const breaks = await openBreaks();
    expect(breaks.find((b) => b.type === 'UNMATCHED_LEDGER')).toMatchObject({
      journal: { id: missing, eventType: 'PAYIN_SWEPT' },
      amount: { amountMinor: '4400', currency: 'USD' },
    });
    expect(breaks.find((b) => b.type === 'BALANCE_DIFFERENCE')).toMatchObject({
      amount: { amountMinor: '1' },
      valueDate: to,
    });
  });

  it('a balance that agrees raises no alert', async () => {
    const matched = line({ amountMinor: 3_000n, reference: randomUUID() });
    await sweep(3_000n, matched.valueDate, matched.reference ?? '');
    const to = iso(3);
    bank.add(source.accountRef, matched);
    bank.setBalance(
      source.accountRef,
      'USD',
      to,
      await run((trx) => LedgerService.platformAccountPosition(trx, 'SAFEGUARD_BANK:USD', to)),
    );
    const result = await importRange(iso(0), to);
    expect(result).toMatchObject({ balanceDifferenceMinor: 0n, breaksOpened: [] });
    expect(alerts()).toEqual([]);
  });

  it('importing the same statement twice changes nothing', async () => {
    const ref = randomUUID();
    await sweep(6_000n, iso(1), ref);
    await sweep(1_111n, iso(0));
    bank.add(source.accountRef, line({ amountMinor: 6_000n, reference: ref }));
    bank.add(source.accountRef, line({ amountMinor: 8_800n, reference: 'NOT-OURS-2' }));
    bank.setBalance(source.accountRef, 'USD', iso(3), 1n);

    const first = await importRange();
    expect(first.linesAdded).toBe(2);
    expect(first.breaksOpened).toHaveLength(3);
    const snapshot = await counts();
    const breaks = await openBreaks();
    const alerted = alerts().length;

    const second = await importRange();
    expect(second.statementId).toBe(first.statementId);
    expect(second).toMatchObject({
      linesAdded: 0,
      linesKnown: 2,
      matchedByReference: 0,
      matchedFuzzy: 0,
      breaksOpened: [],
    });
    expect(await counts()).toEqual(snapshot);
    expect(await openBreaks()).toEqual(breaks);
    expect(alerts()).toHaveLength(alerted);
  });

  it('a line that matches later closes its break (state machine, outbox, audit)', async () => {
    const ref = randomUUID();
    bank.add(source.accountRef, line({ amountMinor: 5_150n, reference: ref }));
    const first = await importRange();
    const [opened] = first.breaksOpened;
    expect(opened?.type).toBe('UNMATCHED_LINE');

    await sweep(5_150n, iso(1), ref);
    const second = await importRange();
    expect(second).toMatchObject({ matchedByReference: 1, breaksOpened: [], breaksResolved: 1 });
    expect(await openBreaks()).toEqual([]);
    const { rows } = await sql<{
      status: string;
      resolution: string;
      resolved_by: string | null;
      events: number;
      audits: number;
    }>`
      select b.status, b.resolution, b.resolved_by,
        (select count(*)::int from jobs.outbox_event
          where aggregate_type = 'recon_break' and aggregate_id = b.id::text
            and event_type = 'recon_break.resolved') as events,
        (select count(*)::int from audit.audit_event
          where target_type = 'recon_break' and target_id = b.id::text
            and action = 'recon.break.resolved') as audits
      from recon.break b where b.id = ${opened?.id ?? ''}::uuid`.execute(admin);
    expect(rows).toEqual([
      // M5: staff who ran the import are recorded as the resolver.
      {
        status: 'RESOLVED',
        resolution: 'MATCHED',
        resolved_by: staff.actorId,
        events: 1,
        audits: 1,
      },
    ]);
  });

  it('a stored line the bank later changes is refused, and nothing is stored', async () => {
    const original = line({ amountMinor: 1_000n });
    bank.add(source.accountRef, original);
    await importRange();
    const snapshot = await counts();
    bank.add(source.accountRef, { ...original, amountMinor: 1_001n });
    bank.add(source.accountRef, line({ amountMinor: 2_000n }));
    await expect(importRange()).rejects.toThrow(AppError);
    expect(await counts()).toEqual(snapshot);
  });

  // I1: the bank's day is not over until it is over (Europe/London); OQ-96 (h).
  it('intraday then end-of-day import of the same day', async () => {
    const theDay = iso(1);
    bank.add(source.accountRef, line({ amountMinor: 2_500n, valueDate: theDay }));
    const intraday = new Date(`${theDay}T13:00:00Z`);
    await expect(importRange(theDay, theDay, intraday)).rejects.toThrow(
      expect.objectContaining({
        code: 'VALIDATION_FAILED',
        fields: [{ path: 'to', code: 'DAY_NOT_CLOSED' }],
      }),
    );
    expect((await counts())?.lines).toBe(0);

    // A late line before close; the next morning the day is closed and imports.
    bank.add(source.accountRef, line({ amountMinor: 3_500n, valueDate: theDay }));
    const nextMorning = new Date(`${iso(2)}T07:00:00Z`);
    const result = await importRange(theDay, theDay, nextMorning);
    expect(result).toMatchObject({ linesAdded: 2 });
  });

  it('a late line on a closed day', async () => {
    const theDay = iso(1);
    const known = line({ amountMinor: 8_000n, valueDate: theDay, reference: randomUUID() });
    await sweep(8_000n, theDay, known.reference ?? '');
    bank.add(source.accountRef, known);
    const before = await positionAt(theDay);
    bank.setBalance(source.accountRef, 'USD', theDay, before);
    const first = await importRange(theDay, theDay);
    expect(first).toMatchObject({ linesAdded: 1, balanceDifferenceMinor: 0n, breaksOpened: [] });

    // The bank back-values a credit onto the closed day; its balance for the day moves with it.
    const late = line({ amountMinor: 650n, valueDate: theDay, reference: 'NOT-OURS-LATE' });
    bank.add(source.accountRef, late);
    bank.setBalance(source.accountRef, 'USD', theDay, before + 650n);
    const second = await importRange(theDay, theDay);
    expect(second.statementId).not.toBe(first.statementId);
    expect(second).toMatchObject({ linesAdded: 1, linesKnown: 1, balanceDifferenceMinor: 650n });
    expect(second.breaksOpened.map((b) => b.type).sort()).toEqual([
      'BALANCE_DIFFERENCE',
      'UNMATCHED_LINE',
    ]);
    // Explained by the unmatched line: only the line alerts (I2).
    expect(second.unexplainedDifferenceMinor).toBe(0n);
    expect(alerts().map((a) => a.type)).toEqual(['UNMATCHED_LINE']);
  });

  it('a balance difference that changes is replaced with the current amount, and clears', async () => {
    const matched = line({ amountMinor: 20_000n, reference: randomUUID() });
    await sweep(20_000n, matched.valueDate, matched.reference ?? '');
    const to = iso(3);
    bank.add(source.accountRef, matched);
    bank.setBalance(source.accountRef, 'USD', to, (await positionAt(to)) + 1n);
    const first = await importRange(iso(0), to);
    expect(first.balanceDifferenceMinor).toBe(1n);
    expect(await balanceBreaks()).toEqual([{ status: 'OPEN', amount: '1', resolution: null }]);

    // The ledger moves by 300 the bank does not show: the difference is now -299.
    await sweep(300n, iso(0));
    const second = await importRange(iso(0), to);
    expect(second.statementId).toBe(first.statementId);
    expect(second.balanceDifferenceMinor).toBe(-299n);
    expect(await balanceBreaks()).toEqual([
      { status: 'RESOLVED', amount: '1', resolution: 'SUPERSEDED' },
      { status: 'OPEN', amount: '-299', resolution: null },
    ]);
    // Still 1 unexplained once the unmatched 300 is counted.
    expect(second.unexplainedDifferenceMinor).toBe(1n);

    // The bank's corrected end-of-day balance agrees: the break clears.
    bank.setBalance(source.accountRef, 'USD', to, await positionAt(to));
    const third = await importRange(iso(0), to);
    expect(third.balanceDifferenceMinor).toBe(0n);
    expect((await balanceBreaks()).map((b) => b.status)).toEqual(['RESOLVED', 'RESOLVED']);
    expect((await balanceBreaks())[1]?.resolution).toBe('BALANCED');
  });

  // I3: suspense is for money nobody can explain, not for money waiting for its journal.
  it('post to suspense is refused while a journal for the same money is unmatched', async () => {
    const credit = line({ amountMinor: 7_070n, reference: 'NOT-OURS-3' });
    bank.add(source.accountRef, credit);
    await sweep(7_070n, credit.valueDate);
    await importRange();
    const lineBreak = (await openBreaks()).find((b) => b.type === 'UNMATCHED_LINE');
    // I-B: only the reasoned override is offered.
    expect(lineBreak).toMatchObject({
      amount: { amountMinor: '7070' },
      actions: ['POST_TO_SUSPENSE_OVERRIDE'],
    });
    await expect(
      run((trx) => postBreakToSuspense(trx, actor, lineBreak?.id ?? '', WHY)),
    ).rejects.toThrow(expect.objectContaining({ code: 'CANDIDATE_EXISTS' }));
    expect((await openBreaks()).find((b) => b.id === lineBreak?.id)?.suspense).toBeNull();
  });

  // I-B: a person who has checked the candidate can still post, with a reason, audited and alerted.
  it('post to suspense with an override: refused without a reason, allowed with one', async () => {
    const credit = line({ amountMinor: 6_060n, reference: 'NOT-OURS-4' });
    bank.add(source.accountRef, credit);
    const candidate = await sweep(6_060n, credit.valueDate);
    await importRange();
    const lineBreak = (await openBreaks()).find((b) => b.type === 'UNMATCHED_LINE');
    const id = lineBreak?.id ?? '';
    await expect(
      run((trx) => postBreakToSuspense(trx, actor, id, '  ', { override: true })),
    ).rejects.toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));

    const why = 'Checked: the 6,060 sweep is another payer';
    const posted = await run((trx) => postBreakToSuspense(trx, actor, id, why, { override: true }));
    expect(posted.suspense?.journalId).toMatch(/^[0-9a-f-]{36}$/);
    expect(posted.actions).toEqual([]);
    const { rows } = await sql<{ reason: string; after: { candidateJournalIds?: string[] } }>`
      select reason, after from audit.audit_event
      where target_type = 'recon_break' and target_id = ${id} and action = 'recon.break.suspense_override'`.execute(
      admin,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe(why);
    expect(rows[0]?.after.candidateJournalIds).toEqual([candidate]);
    const overrides = logged.mock.calls
      .map(([text]) => {
        try {
          return JSON.parse(String(text)) as { alert?: string; breakRef?: string };
        } catch {
          return {};
        }
      })
      .filter((l) => l.alert === 'recon.suspense_override');
    expect(overrides).toEqual([expect.objectContaining({ breakRef: lineBreak?.ref })]);
  });

  // Minor: matched pairs on either side of the day come from the matches, not a date window.
  it('a reference pair far apart across the statement end raises no false alert', async () => {
    const ref = randomUUID();
    // The bank line lands the day after the statement; the journal was booked a week earlier.
    const late = line({ amountMinor: 4_040n, valueDate: iso(8), reference: ref });
    bank.add(source.accountRef, late);
    await importRange(iso(8), iso(8));
    await sweep(4_040n, iso(0), ref);
    const to = iso(7);
    // The bank does not have the money by the end of iso(7); the ledger does.
    bank.setBalance(source.accountRef, 'USD', to, (await positionAt(to)) - 4_040n);
    logged.mockClear();
    const result = await importRange(iso(0), to);
    expect(result).toMatchObject({ matchedByReference: 1, balanceDifferenceMinor: -4_040n });
    expect(result.unexplainedDifferenceMinor).toBe(0n);
    expect(alerts().filter((a) => a.type === 'BALANCE_DIFFERENCE')).toEqual([]);
  });

  // M3: a journal on the statement's last business day may be on the next day's statement.
  it('a journal on the last business day waits for the next statement', async () => {
    await sweep(999n, iso(3));
    const first = await importRange(iso(0), iso(3));
    expect(first.breaksOpened).toEqual([]);
    const second = await importRange(iso(4), iso(6));
    expect(second.breaksOpened.map((b) => b.type)).toEqual(['UNMATCHED_LEDGER']);
  });

  // I-4: card pay-ins and T6 suspense debit PAYIN_CLEARING, and nothing sweeps it to SAFEGUARD_BANK
  // yet (OQ-96 i). An acquirer's settlement credit is that money: suspense would count it twice.
  it('I-4 an acquirer settlement line is refused without an override', async () => {
    await run((trx) =>
      LedgerService.resolvePlatformAccount(trx, 'PAYIN_CLEARING', {
        currency: 'USD',
        provider: 'MOCK_CARD',
      }),
    );
    bank.add(source.accountRef, line({ amountMinor: 8_181n, counterparty: 'Mock Card' }));
    await importRange();
    const lineBreak = (await openBreaks()).find((b) => b.type === 'UNMATCHED_LINE');
    expect(lineBreak).toMatchObject({
      amount: { amountMinor: '8181' },
      actions: ['POST_TO_SUSPENSE_OVERRIDE'],
      overrideReasons: ['PAYIN_PROVIDER'],
    });
    await expect(
      run((trx) => postBreakToSuspense(trx, actor, lineBreak?.id ?? '', WHY)),
    ).rejects.toThrow(expect.objectContaining({ code: 'PAYIN_SETTLEMENT_POSSIBLE' }));
    expect((await openBreaks()).find((b) => b.id === lineBreak?.id)?.suspense).toBeNull();
  });

  it('I-4 an acquirer settlement line is allowed with an override, audited and alerted', async () => {
    await run((trx) =>
      LedgerService.resolvePlatformAccount(trx, 'PAYIN_CLEARING', {
        currency: 'USD',
        provider: 'MOCK_CARD',
      }),
    );
    bank.add(source.accountRef, line({ amountMinor: 8_282n, counterparty: 'MOCK-CARD' }));
    await importRange();
    const lineBreak = (await openBreaks()).find((b) => b.type === 'UNMATCHED_LINE');
    const id = lineBreak?.id ?? '';
    const why = 'Checked: not a card settlement, a payer used the acquirer name';
    const posted = await run((trx) => postBreakToSuspense(trx, actor, id, why, { override: true }));
    expect(posted.suspense?.journalId).toMatch(/^[0-9a-f-]{36}$/);
    expect(posted.actions).toEqual([]);
    const { rows } = await sql<{ reason: string; after: { payInProvider?: string } }>`
      select reason, after from audit.audit_event
      where target_type = 'recon_break' and target_id = ${id} and action = 'recon.break.suspense_override'`.execute(
      admin,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe(why);
    expect(rows[0]?.after.payInProvider).toBe('MOCK_CARD');
  });

  it('I-4 a line from anyone else posts to suspense as before', async () => {
    bank.add(source.accountRef, line({ amountMinor: 8_383n, counterparty: 'A N Other Ltd' }));
    await importRange();
    const lineBreak = (await openBreaks()).find((b) => b.type === 'UNMATCHED_LINE');
    expect(lineBreak).toMatchObject({ actions: ['POST_TO_SUSPENSE'], overrideReasons: [] });
    const posted = await run((trx) => postBreakToSuspense(trx, actor, lineBreak?.id ?? '', WHY));
    expect(posted.suspense?.journalId).toMatch(/^[0-9a-f-]{36}$/);
  });

  // Minor: a journal on the previous cut-off day was that statement's to break, not one waiting.
  it('only journals after the previous cut-off count as waiting for their line', async () => {
    let wed = 2;
    while (new Date(`${iso(wed)}T00:00:00Z`).getUTCDay() !== 3) wed += 1;
    // N = 1: the cut-off before Wednesday is Monday, whose journals were Tuesday's statement's.
    await sweep(5_050n, iso(wed - 2));
    await sweep(70n, iso(wed - 1));
    const left = await run((trx) =>
      unexplainedDifference(
        trx,
        { sourceId: source.id, sourceCode: source.code, currency: 'USD' },
        iso(wed),
        0n,
        { businessDays: 1, holidays: new Set() },
      ),
    );
    expect(left).toBe(70n);
    day += 10;
  });

  // I-A: with business-day statements only, Friday's journals are Monday's statement's.
  it('a Friday journal with no bank line becomes a break with Thu, Fri and Mon statements', async () => {
    let thu = 0;
    while (new Date(`${iso(thu)}T00:00:00Z`).getUTCDay() !== 4) thu += 1;
    const [thursday, friday, monday] = [iso(thu), iso(thu + 1), iso(thu + 4)];
    const journal = await sweep(3_030n, friday);
    const opened: string[] = [];
    for (const d of [thursday, friday, monday]) {
      const r = await importRange(d, d);
      opened.push(...r.breaksOpened.map((b) => b.type));
    }
    expect(opened).toEqual(['UNMATCHED_LEDGER']);
    expect((await openBreaks()).map((b) => b.journal?.id)).toEqual([journal]);
    day += 10;
  });
});
