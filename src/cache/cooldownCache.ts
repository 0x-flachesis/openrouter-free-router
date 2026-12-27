/**
 * Tracks models that recently failed with a retryable error, so routing can
 * skip them for a configurable silence window (cooldown). State is in-memory
 * and resets on restart. Expired entries are cleaned lazily on read; no timer
 * is needed. A cooldownMs of 0 disables the whole mechanism.
 */
export class CooldownCache {
  private readonly until = new Map<string, number>();

  constructor(
    private readonly cooldownMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Milliseconds left in this model's cooldown; 0 when not cooling. */
  remainingMs(id: string): number {
    const t = this.until.get(id);
    if (t === undefined) return 0;
    const remaining = t - this.now();
    if (remaining <= 0) {
      this.until.delete(id);
      return 0;
    }
    return remaining;
  }

  isCooling(id: string): boolean {
    return this.remainingMs(id) > 0;
  }

  /** Mark a model as failed; enters (or re-enters) the cooldown window. */
  markFailed(id: string): void {
    if (this.cooldownMs <= 0) return;
    this.until.set(id, this.now() + this.cooldownMs);
  }

  /** Clear cooldown on success so the model is immediately routable again. */
  markSuccess(id: string): void {
    this.until.delete(id);
  }

  /**
   * Filter out cooling models. If every model is cooling, return just the one
   * with the least remaining cooldown (the first to unblock) so routing can
   * still attempt something instead of failing outright.
   */
  filterFree<T extends { id: string }>(models: T[]): T[] {
    if (this.cooldownMs <= 0) return models;
    const active = models.filter((m) => !this.isCooling(m.id));
    if (active.length > 0 || models.length === 0) return active;
    const [pick] = [...models].sort((a, b) => this.remainingMs(a.id) - this.remainingMs(b.id));
    return [pick];
  }

  /** Number of models currently cooling down (also prunes expired entries). */
  get size(): number {
    for (const id of this.until.keys()) this.remainingMs(id);
    return this.until.size;
  }

  clear(): void {
    this.until.clear();
  }
}
