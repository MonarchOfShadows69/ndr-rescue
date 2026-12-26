import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import type { Action, NdrEvent, Shipment } from '../types.ts';
import { RateLimiter, type Priority } from './limiter.ts';

// Node gives each address 250 ms to connect, which is too little on a slow network.
setDefaultAutoSelectFamilyAttemptTimeout(2000);

/** The TMS understood the request and said no (4xx). Nothing was changed. */
export class TmsRejected extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** No clear answer after every retry. For a write, it may or may not have been applied. */
export class TmsUnavailable extends Error {}

export interface TmsOptions {
  baseUrl: string;
  apiKey: string;
  requestsPerMinute: number;
  attemptTimeoutMs?: number;
  backoffMs?: number;
  fetch?: typeof fetch;
}
interface RequestOptions {
  body?: unknown;
  idempotencyKey?: string;
  priority: Priority;
  deadlineMs: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PAGE_SIZE = 50;
const DEFAULT_RETRY_AFTER_S = 5;

const WRITE_PATH: Record<Action['type'], string> = {
  reattempt: 'reattempt',
  address: 'address',
  prepaid: 'payment-mode',
  rto: 'rto',
  opt_out: 'opt-out',
};

export class TmsClient {
  private limiter: RateLimiter;
  private opts: TmsOptions;

  constructor(opts: TmsOptions) {
    this.opts = opts;
    this.limiter = new RateLimiter(opts.requestsPerMinute);
  }

  /**
   * Retries 5xx, timeouts and dropped connections with backoff, and waits out 429s.
   * Writes are only safe to retry because every one carries an Idempotency-Key.
   */
  private async request<T>(method: 'GET' | 'POST', path: string, o: RequestOptions): Promise<T> {
    if (method === 'POST' && !o.idempotencyKey) throw new Error(`refusing to send ${path} without an idempotency key`);
    const doFetch = this.opts.fetch ?? fetch;
    const deadline = Date.now() + o.deadlineMs;
    let lastError = 'no attempt made';

    for (let attempt = 0; attempt === 0 || Date.now() < deadline; attempt++) {
      await this.limiter.acquire(o.priority);
      let delay = Math.min((this.opts.backoffMs ?? 300) * 2 ** attempt, 5_000) * (0.5 + Math.random() / 2);
      try {
        const res = await doFetch(this.opts.baseUrl + path, {
          method,
          headers: {
            authorization: `Bearer ${this.opts.apiKey}`,
            'content-type': 'application/json',
            ...(o.idempotencyKey ? { 'idempotency-key': o.idempotencyKey } : {}),
          },
          body: method === 'POST' ? JSON.stringify(o.body ?? {}) : undefined,
          signal: AbortSignal.timeout(this.opts.attemptTimeoutMs ?? 10_000),
        });
        if (res.status === 429) {
          lastError = 'rate limited';
          this.limiter.pause((Number(res.headers.get('retry-after')) || DEFAULT_RETRY_AFTER_S) * 1000);
          delay = 0;
        } else if (res.status >= 500) {
          lastError = `HTTP ${res.status}`;
          await res.body?.cancel();
        } else {
          // Reading the body can fail too: that is a lost response, so it is retried like one.
          const json: any = await res.json();
          if (res.ok) return json as T;
          throw new TmsRejected(res.status, json?.error?.code ?? 'UNKNOWN', json?.error?.message ?? `HTTP ${res.status}`);
        }
      } catch (e) {
        if (e instanceof TmsRejected) throw e;
        lastError = e instanceof Error ? e.name : 'network error';
      }
      if (Date.now() + delay >= deadline) break;
      await sleep(delay);
    }
    throw new TmsUnavailable(`${method} ${path.replace(/(shipments|pincodes)\/[^/?]+|\?.*/g, '$1/…')}: ${lastError}`);
  }

  private get<T>(path: string, priority: Priority = 'interactive', deadlineMs = 40_000) {
    return this.request<T>('GET', path, { priority, deadlineMs });
  }

  async getNdr(awb: string): Promise<NdrEvent | null> {
    const page = await this.get<{ data: NdrEvent[] }>(`/v1/ndr?awb=${encodeURIComponent(awb)}`);
    // Latest event wins if a shipment has failed more than once.
    return page.data.sort((a, b) => b.attempted_at.localeCompare(a.attempted_at))[0] ?? null;
  }

  getShipment(awb: string, priority: Priority = 'interactive', deadlineMs?: number) {
    return this.get<Shipment>(`/v1/shipments/${encodeURIComponent(awb)}`, priority, deadlineMs);
  }

  getPincode(pincode: string) {
    return this.get<{ valid: boolean; serviceable: boolean }>(`/v1/pincodes/${encodeURIComponent(pincode)}`);
  }

  /**
   * Open NDRs, newest page first. The feed is oldest-first and shrinks as tickets close, so
   * walking forwards would skip rows. Walking backwards, rows only move onto pages still to come.
   * `maxPages` limits a quick poll to the newest pages.
   */
  async *openNdrs(maxPages = Infinity): AsyncGenerator<NdrEvent[]> {
    const page = (n: number) =>
      this.get<{ data: NdrEvent[]; total: number }>(`/v1/ndr?status=open&page=${n}&per_page=${PAGE_SIZE}`, 'poll', 120_000);
    const first = await page(1);
    const last = Math.max(1, Math.ceil(first.total / PAGE_SIZE));
    for (let n = last, seen = 0; n >= 1 && seen < maxPages; n--, seen++) {
      yield (n === 1 && last === 1 ? first : await page(n)).data;
    }
  }

  write(awb: string, action: Action, idempotencyKey: string, deadlineMs = 45_000): Promise<Shipment> {
    const { type, ...fields } = action;
    const body = type === 'prepaid' ? { mode: 'prepaid' } : type === 'reattempt' ? { ...fields, note: 'Confirmed by customer on chat' } : fields;
    return this.request<Shipment>('POST', `/v1/shipments/${encodeURIComponent(awb)}/${WRITE_PATH[type]}`, {
      body,
      idempotencyKey,
      priority: 'write',
      deadlineMs,
    });
  }

  registerWebhook(url: string) {
    return this.request('POST', '/v1/webhooks', { body: { url }, idempotencyKey: `webhook:${url}`, priority: 'poll', deadlineMs: 60_000 });
  }

  /** Sandbox only: a fresh NDR to play with. */
  createSandboxNdr(input: { reason_code: string; language: string; customer_name: string }, idempotencyKey: string) {
    return this.request<NdrEvent>('POST', '/v1/sandbox/ndr', { body: input, idempotencyKey, priority: 'interactive', deadlineMs: 30_000 });
  }
}
