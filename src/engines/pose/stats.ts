/** Rolling latency window (last N samples) with median / p95. */
export class LatencyWindow {
  private readonly samples: Float64Array;
  private size = 0;
  private next = 0;
  private seen = 0;

  constructor(readonly capacity = 120) {
    this.samples = new Float64Array(Math.max(1, Math.floor(capacity)));
  }

  add(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.samples[this.next] = ms;
    this.next = (this.next + 1) % this.samples.length;
    if (this.size < this.samples.length) this.size += 1;
    this.seen += 1;
  }

  /** Samples currently in the window. */
  get count(): number {
    return this.size;
  }

  /** Samples ever added. */
  get total(): number {
    return this.seen;
  }

  /** Nearest-rank percentile (p in 0..100) of the window, or null when empty. */
  percentile(p: number): number | null {
    if (this.size === 0) return null;
    const sorted = Array.from(this.samples.subarray(0, this.size)).sort((a, b) => a - b);
    const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
    return sorted[rank - 1]!;
  }

  median(): number | null {
    if (this.size === 0) return null;
    const sorted = Array.from(this.samples.subarray(0, this.size)).sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  }

  mean(): number | null {
    if (this.size === 0) return null;
    let sum = 0;
    for (let i = 0; i < this.size; i += 1) sum += this.samples[i]!;
    return sum / this.size;
  }

  clear(): void {
    this.size = 0;
    this.next = 0;
  }
}

/** Events per second over a sliding time window (default 1 s), from event timestamps in ms. */
export class RateMeter {
  private readonly stamps: number[] = [];

  constructor(private readonly windowMs = 1000) {}

  tick(nowMs: number): void {
    this.stamps.push(nowMs);
    this.trim(nowMs);
  }

  /** (n − 1) intervals over the span of the n events still in the window; 0 with fewer than two. */
  rate(nowMs: number): number {
    this.trim(nowMs);
    const n = this.stamps.length;
    if (n < 2) return 0;
    const span = this.stamps[n - 1]! - this.stamps[0]!;
    return span > 0 ? ((n - 1) * 1000) / span : 0;
  }

  clear(): void {
    this.stamps.length = 0;
  }

  private trim(nowMs: number): void {
    while (this.stamps.length > 0 && nowMs - this.stamps[0]! > this.windowMs) this.stamps.shift();
  }
}
