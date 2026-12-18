// story: T3-03 · OQ-81
import { describe, expect, it } from 'vitest';
import { RecentReads } from './recent-reads';

describe('RecentReads', () => {
  it('is recent for the ttl after a record, and not before or after', () => {
    let now = 1_000;
    const reads = new RecentReads(60_000, () => now);
    expect(reads.isRecent('a')).toBe(false);
    reads.record('a');
    now += 59_999;
    expect(reads.isRecent('a')).toBe(true);
    now += 1;
    expect(reads.isRecent('a')).toBe(false);
    expect(reads.isRecent('b')).toBe(false);
  });

  it('a new record restarts the window', () => {
    let now = 0;
    const reads = new RecentReads(10, () => now);
    reads.record('a');
    now = 9;
    reads.record('a');
    now = 15;
    expect(reads.isRecent('a')).toBe(true);
  });

  it('stays bounded', () => {
    const reads = new RecentReads(60_000, () => 0, 3);
    for (const k of ['a', 'b', 'c', 'd']) reads.record(k);
    expect(reads.isRecent('a')).toBe(false);
    expect(reads.isRecent('d')).toBe(true);
  });
});
