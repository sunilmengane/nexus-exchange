// story: T3-03 · OQ-81 · Remembers, per API instance, which sensitive reads were just audited, so a
// background re-read of the same thing (the console panel polls every 3 s) does not write an audit
// event per tick. Memory only, on purpose: the API cannot read the audit table (no grant), and a lost
// or missing entry is safe, it just means one more audit event is written. Never used to skip the
// FIRST read: a caller asks `skipBackground` only after it has recorded one.
export class RecentReads {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxEntries = 5_000,
  ) {}

  /** True when this key was recorded less than `ttlMs` ago. */
  isRecent(key: string): boolean {
    const at = this.seen.get(key);
    return at !== undefined && this.now() - at < this.ttlMs;
  }

  /** Notes that an audit event was just written for `key`. */
  record(key: string): void {
    const now = this.now();
    if (this.seen.size >= this.maxEntries) {
      for (const [k, at] of this.seen) if (now - at >= this.ttlMs) this.seen.delete(k);
      // Still full of fresh entries: forget the oldest (insertion order), never grow without bound.
      while (this.seen.size >= this.maxEntries) {
        const oldest = this.seen.keys().next().value;
        if (oldest === undefined) break;
        this.seen.delete(oldest);
      }
    }
    this.seen.delete(key);
    this.seen.set(key, now);
  }
}
