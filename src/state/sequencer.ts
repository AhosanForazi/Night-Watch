// Per-session ordering, buffering, gap timeout and idempotency (Problem Statement §6, §8.4).
// Each HTTP request waits (as a Promise) until its own seq has been processed.
import { HttpResult } from "../types";

interface Pending<E> {
  seq: number;
  key: string; // canonical payload
  event: E;
  deadline: number; // arrival + gap timeout
  waiters: ((r: HttpResult) => void)[];
}

export class Sequencer<E = unknown> {
  nextSeq = 1;
  private pending = new Map<number, Pending<E>>();
  private givenUp = new Set<number>();
  private store = new Map<number, { key: string; result: HttpResult }>();
  private busy = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private gapTimeoutMs: () => number,
    private process: (event: E) => HttpResult | Promise<HttpResult>,
  ) {}

  submit(seq: number, key: string, event: E): Promise<HttpResult> | HttpResult {
    const stored = this.store.get(seq);
    if (stored) return stored.key === key ? stored.result : { status: 409, body: { error: "PAYLOAD_MISMATCH" } };
    if (this.givenUp.has(seq) || seq < this.nextSeq) return { status: 409, body: { error: "STALE_SEQ" } };
    const p = this.pending.get(seq);
    if (p) {
      if (p.key !== key) return { status: 409, body: { error: "PAYLOAD_MISMATCH" } };
      return new Promise((res) => p.waiters.push(res));
    }
    return new Promise((res) => {
      this.pending.set(seq, { seq, key, event, deadline: Date.now() + this.gapTimeoutMs(), waiters: [res] });
      void this.drain();
    });
  }

  private async drain() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        if (this.givenUp.has(this.nextSeq)) {
          this.nextSeq++;
          continue;
        }
        const p = this.pending.get(this.nextSeq);
        if (!p) break;
        let result: HttpResult;
        try {
          result = await this.process(p.event);
        } catch (e) {
          console.error("[sequencer] processing error", e);
          result = { status: 500, body: { error: "INTERNAL" } };
        }
        this.pending.delete(p.seq);
        this.store.set(p.seq, { key: p.key, result });
        this.nextSeq++;
        for (const w of p.waiters) w(result);
      }
    } finally {
      this.busy = false;
      this.arm();
    }
  }

  /** (Re)start the gap timer for the earliest buffered event. */
  private arm() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.pending.size === 0) return;
    let earliest = Infinity;
    for (const p of this.pending.values()) earliest = Math.min(earliest, p.deadline);
    this.timer = setTimeout(() => this.onTimeout(), Math.max(0, earliest - Date.now()));
  }

  private onTimeout() {
    this.timer = null;
    if (this.busy) {
      this.timer = setTimeout(() => this.onTimeout(), 20);
      return;
    }
    const now = Date.now();
    // the expired buffered event with the highest seq decides how far we give up
    let target = -1;
    for (const p of this.pending.values()) if (p.deadline <= now) target = Math.max(target, p.seq);
    if (target < 0) return this.arm();
    for (let s = this.nextSeq; s < target; s++) if (!this.pending.has(s)) this.givenUp.add(s);
    void this.drain();
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer);
  }
}

/** Canonical payload for duplicate detection: sorted keys, received_at ignored (ambiguity A3). */
export function canonicalKey(raw: Record<string, unknown>): string {
  const sort = (v: any): any =>
    Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v;
  const { received_at: _ignored, ...rest } = raw;
  return JSON.stringify(sort(rest));
}
