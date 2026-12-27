/**
 * Stops asking an LLM that is not answering. Without this, every unclear message would make its
 * customer wait for the full timeout during an outage, only to get the rules' reading anyway.
 */
const FAILURES_IN_A_ROW = 3;
const PAUSE_MS = { account: 10 * 60_000, busy: 30_000, failing: 60_000 };

export class Breaker {
  private failures = 0;
  private pausedUntil = 0;
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }
  get closed(): boolean {
    return this.now() >= this.pausedUntil;
  }
  succeeded() {
    this.failures = 0;
  }
  failed(error: unknown) {
    const status = (error as { status?: unknown } | null)?.status;
    // A bad key or an empty account will not fix itself in a minute.
    if (status === 401 || status === 402 || status === 403) return this.pause(PAUSE_MS.account);
    if (status === 429) return this.pause(PAUSE_MS.busy);
    if (++this.failures >= FAILURES_IN_A_ROW) this.pause(PAUSE_MS.failing);
  }
  private pause(ms: number) {
    this.failures = 0;
    this.pausedUntil = this.now() + ms;
  }
}
