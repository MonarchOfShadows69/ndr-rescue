import { config, type Config } from '../src/config.ts';
import { Conversations } from '../src/conversations.ts';
import { Db } from '../src/db.ts';
import type { LlmProvider } from '../src/agent/llm/types.ts';
import { FakeTms } from './fake-tms.ts';

/** Tuesday 22 December 2026, 10:00 IST. */
export const TUESDAY = new Date('2026-12-22T04:30:00Z');

export function setup(o: { llm?: LlmProvider; config?: Partial<Config>; db?: Db; tms?: FakeTms } = {}) {
  const clock = { now: TUESDAY };
  const now = () => clock.now;
  const tms = o.tms ?? new FakeTms({ now });
  const db = o.db ?? new Db(':memory:');
  const conversations = new Conversations({
    db, now, llm: o.llm ?? null, fetch: tms.fetch, backoffMs: 1, deadlines: { writeMs: 40, readMs: 20 },
    config: { ...config, tmsRequestsPerMinute: 1e9, reminderAfterMinutes: 30, handoffAfterMinutes: 60, llmDailyBudgetUsd: 2, llmTimeoutMs: 1000, ...o.config },
  });
  const tenant = conversations.tenant('key');
  const start = async (over: Parameters<FakeTms['add']>[0] = {}, source: 'pilot' | 'demo' | 'eval' = 'pilot') => {
    const ndr = tms.add(over);
    const conv = await conversations.open(conversations.enqueue(tenant, ndr, source).id);
    return { ndr, id: conv.id, say: (text: string) => conversations.receive(conv.id, text) };
  };
  const later = (minutes: number) => (clock.now = new Date(clock.now.getTime() + minutes * 60_000));
  return { tms, db, conversations, tenant, start, later, clock };
}
