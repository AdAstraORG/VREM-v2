/** Dedupe by (record id) → the record shape as last seen — docs/chat-bot.md §5.
 *
 * The pair key collapses to the record id holding its latest status: a
 * redelivery with the SAME status is a duplicate; a different status is a
 * revision or cancellation. The set is a bounded LRU (oldest record falls
 * off), so a very old id whose status changes again can re-announce —
 * correct, because at that age nothing else would surface the change.
 */

export interface SeenRecord {
  status: string;
  magnitude: number;
  depth_km: number;
}

export class DedupeSet {
  private map = new Map<string, SeenRecord>();

  constructor(readonly capacity: number = 1024) {}

  /** Previous shape for this id, or undefined on first sight. Marks the id
   * as freshly seen either way (LRU refresh). */
  see(recordId: string, record: SeenRecord): SeenRecord | undefined {
    const prior = this.map.get(recordId);
    this.map.delete(recordId);
    this.map.set(recordId, record);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    return prior;
  }

  /** Peek without marking seen — the engine must not let a `record` frame
   * claim an id the `alert` frame has not introduced yet. */
  peek(recordId: string): SeenRecord | undefined {
    return this.map.get(recordId);
  }

  get size(): number {
    return this.map.size;
  }
}