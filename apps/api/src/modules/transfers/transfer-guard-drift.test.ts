// story: P4-01 · rule 3 · The database guard on transfer.transfer lists the 07 §1.2 moves as
// 'event:FROM>TO'; this test fails if it and packages/core/src/state-machines/transfer.ts drift apart.
import { TRANSFER_EVENTS, TRANSFER_STATUSES, canTransitionTransfer } from '@nexus/core';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = fileURLToPath(new URL('../../../../../supabase/migrations/', import.meta.url));

/** The newest migration that defines the guard (a later one may replace the function). */
const MIGRATION = `${MIGRATIONS}${readdirSync(MIGRATIONS)
  .filter((f) =>
    /function transfer\.transfer_guard\(\)/.test(readFileSync(`${MIGRATIONS}${f}`, 'utf8')),
  )
  .sort()
  .at(-1)}`;

describe('transfer guard (rule 3)', () => {
  it('allows in the database exactly the moves the state machine allows', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const inDatabase = new Set(
      sql.match(/'[a-zA-Z]+:[A-Z_]+>[A-Z_]+'/g)?.map((s) => s.slice(1, -1)),
    );
    const inCode = new Set<string>();
    for (const event of TRANSFER_EVENTS)
      for (const from of TRANSFER_STATUSES)
        for (const to of TRANSFER_STATUSES)
          if (canTransitionTransfer(from, event, to)) inCode.add(`${event}:${from}>${to}`);
    expect([...inDatabase].sort()).toEqual([...inCode].sort());
  });
});
