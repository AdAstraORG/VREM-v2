/** The seen-set -- loop-prevention stop #2 (docs/p2p-relay.md section 4).
 *
 * Bounded by design: 8192 ids over a 24 h window, pruned on admit, oldest
 * evicted first (Map insertion order). Section 4 states the consequence
 * honestly: a hash evicted from here can in principle be admitted twice -- and
 * the store's restart freshness guard makes that harmless, because a
 * re-delivered old record re-enters as age-suppressed history that can never
 * re-alert. Exactly-once is a protocol guarantee with a stated horizon, not a
 * forever-promise. */

export class SeenSet {
  private readonly byHash = new Map<string, number>();
  admitted = 0;
  duplicates = 0;
  pruned = 0;
  evicted = 0;

  constructor(private readonly maxEntries: number, private readonly windowMs: number) {}

  /** True = first sight: admit and proceed. False = duplicate: drop. */
  admit(hash: string, now = Date.now()): boolean {
    this.prune(now);
    if (this.byHash.has(hash)) {
      this.duplicates += 1;
      return false;
    }
    this.byHash.set(hash, now);
    this.admitted += 1;
    while (this.byHash.size > this.maxEntries) {
      const oldest = this.byHash.keys().next();
      if (oldest.done) break;
      this.byHash.delete(oldest.value);
      this.evicted += 1;
    }
    return true;
  }

  has(hash: string): boolean {
    return this.byHash.has(hash);
  }

  get size(): number {
    return this.byHash.size;
  }

  /** Insertion order makes the first entry the oldest; stop at the first
   * in-window hash (now is monotonic in-process). */
  private prune(now: number): void {
    for (const [h, t] of this.byHash) {
      if (now - t <= this.windowMs) break;
      this.byHash.delete(h);
      this.pruned += 1;
    }
  }
}
