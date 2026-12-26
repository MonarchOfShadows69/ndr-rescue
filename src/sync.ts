import type { Conversations } from './conversations.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';

const FULL_SYNC_EVERY_MS = 60 * 60_000;
/** New NDRs arrive on the last page of the feed. Two pages cover a minute of arrivals many times over. */
const QUICK_POLL_PAGES = 2;

/**
 * Keeps the queue filled and works through it. The webhook only makes this faster:
 * Karan says it drops events, so polling is what we rely on.
 */
export class Sync {
  private lastFullSync = 0;
  private timers: NodeJS.Timeout[] = [];
  private running = new Set<string>();
  private conversations: Conversations;
  private db: Db;
  private config: Config;
  private log: (message: string) => void;

  constructor(conversations: Conversations, db: Db, config: Config, log: (message: string) => void) {
    this.conversations = conversations;
    this.db = db;
    this.config = config;
    this.log = log;
  }

  start() {
    const every = (seconds: number, name: string, job: () => Promise<unknown>) => {
      const run = async () => {
        if (this.running.has(name)) return;
        this.running.add(name);
        try {
          await job();
        } catch (e) {
          this.log(`${name} failed: ${e instanceof Error ? e.message : 'unknown error'}`);
        } finally {
          this.running.delete(name);
        }
      };
      void run();
      this.timers.push(setInterval(run, seconds * 1000));
    };
    every(15, 'follow-up', () => this.conversations.followUp());
    every(15, 'write retry', () => this.conversations.retryWrites());
    if (this.config.tmsApiKey) {
      every(this.config.pollSeconds, 'poll', () => this.poll());
      every(60 / Math.max(this.config.outreachPerMinute, 1), 'outreach', () => this.openNext());
    }
  }
  stop() {
    this.timers.forEach(clearInterval);
  }

  async poll() {
    const tenantId = this.conversations.tenant(this.config.tmsApiKey);
    const full = Date.now() - this.lastFullSync > FULL_SYNC_EVERY_MS;
    for await (const page of this.conversations.tms(tenantId).openNdrs(full ? Infinity : QUICK_POLL_PAGES)) {
      for (const ndr of page) this.conversations.enqueue(tenantId, ndr, 'pilot');
    }
    if (full) this.lastFullSync = Date.now();
  }

  /** Opens one queued conversation, newest failure first, so today's customers hear from us within 30 minutes. */
  async openNext() {
    if (this.config.outreachPerMinute <= 0) return;
    if (this.config.outreachLimit > 0) {
      const { n } = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM conversations WHERE source = 'pilot' AND contacted_at IS NOT NULL`)!;
      if (n >= this.config.outreachLimit) return;
    }
    const next = this.db.get<{ id: string }>(`SELECT id FROM conversations WHERE source = 'pilot' AND status = 'queued' ORDER BY attempted_at DESC LIMIT 1`);
    if (next) await this.conversations.open(next.id);
  }

  /** The webhook is not signed, so its content is not trusted: it only tells us which shipment to read. */
  async onWebhook(awb: string) {
    const tenantId = this.conversations.tenant(this.config.tmsApiKey);
    const ndr = await this.conversations.tms(tenantId).getNdr(awb);
    if (ndr && ndr.status !== 'closed') this.conversations.enqueue(tenantId, ndr, 'pilot');
  }
}
