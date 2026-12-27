/**
 * Sliding-window limiter with priorities. The TMS allows 30 requests a minute per key,
 * and a customer's write-back must not wait behind a 40-page poll.
 */
export type Priority = 'write' | 'interactive' | 'desk' | 'outreach' | 'poll';
const ORDER: Priority[] = ['write', 'interactive', 'desk', 'outreach', 'poll'];
/**
 * How full the window may be for each kind of request to still go out. Going first is not enough:
 * once a poll has used up the minute, a waiting customer waits too. So background work stops early.
 */
const CEILING: Record<Priority, number> = { write: 1, interactive: 0.9, desk: 0.75, outreach: 0.6, poll: 0.6 };

export class RateLimiter {
  private sent: number[] = [];
  private pausedUntil = 0;
  private queues: Record<Priority, (() => void)[]> = { write: [], interactive: [], desk: [], outreach: [], poll: [] };
  private timer: NodeJS.Timeout | null = null;
  private limit: number;
  private windowMs: number;

  constructor(limit: number, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  acquire(priority: Priority): Promise<void> {
    return new Promise((resolve) => {
      this.queues[priority].push(resolve);
      // Someone may be waiting for a lower ceiling than this request needs.
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.drain();
    });
  }

  /** The server said 429: nobody sends until this has passed. */
  pause(ms: number) {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
  }

  private drain() {
    for (;;) {
      const priority = ORDER.find((p) => this.queues[p].length > 0);
      if (!priority) return;
      const allowed = Math.max(1, Math.floor(this.limit * CEILING[priority]));
      const now = Date.now();
      this.sent = this.sent.filter((t) => now - t < this.windowMs);
      const waitForWindow = this.sent.length < allowed ? 0 : this.sent[this.sent.length - allowed]! + this.windowMs - now;
      const wait = Math.max(waitForWindow, this.pausedUntil - now);
      if (wait > 0) {
        this.timer = setTimeout(() => {
          this.timer = null;
          this.drain();
        }, wait);
        return;
      }
      this.sent.push(now);
      this.queues[priority].shift()!();
    }
  }
}
