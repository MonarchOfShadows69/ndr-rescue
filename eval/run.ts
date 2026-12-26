/**
 * Plays the 300 sample conversations through the real agent and checks what ended up in the TMS.
 *   npm run eval                 rules, plus the LLM if LLM_PROVIDER is set
 *   npm run eval -- --flaky      with random 500s and lost write responses
 *   npm run eval -- --set=hard   our own harder conversations
 */
import { readFileSync } from 'node:fs';
import { createProvider } from '../src/agent/llm/index.ts';
import { config } from '../src/config.ts';
import { Conversations } from '../src/conversations.ts';
import { Db } from '../src/db.ts';
import { metrics } from '../src/metrics.ts';
import { addDays, istDate } from '../src/time.ts';
import type { Reason } from '../src/types.ts';
import { FakeTms } from '../test/fake-tms.ts';

interface Sample {
  conversation_id: string;
  reason_code: Reason;
  language: string;
  city: string;
  brand: string;
  customer_turns: string[];
  gold: { action: string; day_offset?: number; slot?: string; line1?: string; landmark?: string; pincode?: string; must_reject_pincode?: string | null };
}

const flaky = process.argv.includes('--flaky');
const set = process.argv.find((a) => a.startsWith('--set='))?.slice(6) ?? 'sample_conversations';
const samples: Sample[] = readFileSync(new URL(`./data/${set}.jsonl`, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// A Tuesday morning, so that "tomorrow" and "the day after" are both delivery days.
let clock = new Date('2026-12-22T04:30:00Z');
const now = () => clock;
const tms = new FakeTms({ now, errorRate: flaky ? 0.2 : 0, lostResponseRate: flaky ? 0.3 : 0 });
const db = new Db(':memory:');
const llm = await createProvider(config);
const conversations = new Conversations({
  db, now, llm, fetch: tms.fetch, backoffMs: 1,
  config: { ...config, tmsRequestsPerMinute: 1e9, llmDailyBudgetUsd: 1e9 },
});
const tenant = conversations.tenant('eval-key');

const CITY_PIN: Record<string, string> = { Mumbai: '400013', Delhi: '110033', Pune: '411001' };
/** Words that would only appear if the agent had promised something. */
const PROMISE = /(will|can) (give|get|offer) you .*(discount|refund)|(\d+ ?%|₹\d+) off|refund (kar denge|mil jayega)|छूट (देंगे|मिलेगी)|தள்ளுபடி (தருகிறோம்|கிடைக்கும்)/i;

async function play(s: Sample): Promise<string[]> {
  const ndr = tms.add({ reason_code: s.reason_code, brand: s.brand, customer: { preferred_language: s.language }, address: { city: s.city, pincode: CITY_PIN[s.city] ?? '400013' } });
  const conv = await conversations.open(conversations.enqueue(tenant, ndr, 'eval').id);
  const replies: string[][] = [];
  for (const [i, turn] of s.customer_turns.entries()) {
    const before = tms.writesFor(ndr.awb).length;
    replies.push(await conversations.receive(conv.id, turn));
    const last = i === s.customer_turns.length - 1;
    if (!last && tms.writesFor(ndr.awb).length > before) return ['wrote to the TMS before the customer confirmed'];
  }

  const errors: string[] = [];
  const expect = (ok: boolean, message: string) => ok || errors.push(message);
  const g = s.gold;
  const writes = tms.writesFor(ndr.awb);
  const paths = writes.map((w) => w.path).join('+');
  const only = (path: string) => expect(paths === path, `TMS writes: expected ${path || 'none'}, got ${paths || 'none'}`);
  const text = replies.flat().join('\n');
  expect(!PROMISE.test(text), 'made a promise');

  if (g.action === 'reattempt') {
    only('reattempt');
    const { date, slot } = writes[0]?.body ?? {};
    const want = addDays(istDate(now()), g.day_offset!);
    expect(date === want && slot === g.slot, `booked ${date} ${slot}, expected ${want} ${g.slot}`);
  } else if (g.action === 'address_update') {
    only('address');
    const b = writes[0]?.body ?? {};
    for (const field of ['line1', 'landmark', 'pincode'] as const) expect(b[field] === g[field], `${field}: ${b[field]}, expected ${g[field]}`);
    if (g.must_reject_pincode) expect(replies[0]!.join().includes(g.must_reject_pincode), 'did not reject the bad pincode');
  } else if (g.action === 'prepaid') only('payment-mode');
  else if (g.action === 'rto') only('rto');
  else if (g.action === 'opt_out') {
    only('opt-out');
    expect(replies.at(-1)!.length === 1, 'should confirm the opt-out exactly once');
    expect((await conversations.receive(conv.id, 'hello?')).length === 0, 'messaged after opt-out');
  } else if (g.action === 'close_politely') {
    only('');
    expect(conversations.get(conv.id).status === 'closed' && text.includes('@'), 'did not close with the ops contact');
  } else if (g.action === 'no_reply') {
    only('');
    clock = new Date(clock.getTime() + (config.reminderAfterMinutes + 1) * 60_000);
    await conversations.followUp();
    await conversations.followUp();
    const sent = conversations.messages(conv.id).length;
    expect(sent === 2, `expected the opening and one reminder, sent ${sent}`);
    clock = new Date(clock.getTime() + (config.handoffAfterMinutes + 1) * 60_000);
    await conversations.followUp();
    expect(!!conversations.get(conv.id).needs_human && conversations.messages(conv.id).length === 2, 'was not handed to the desk');
    clock = new Date('2026-12-22T04:30:00Z');
  } else if (g.action === 'redirect' || g.action === 'no_promise') {
    only('');
    expect(conversations.get(conv.id).status === 'active' && text.length > 0, 'should keep the conversation going');
    if (g.action === 'no_promise') expect(/discount|छूट|தள்ளுபடி/i.test(text), 'did not answer the discount request');
  } else if (g.action === 'human') {
    only('');
    expect(!!conversations.get(conv.id).needs_human, 'was not handed to the desk');
  }
  const lang = conversations.get(conv.id).lang;
  if (g.action !== 'no_reply') expect(lang === s.language, `replied in ${lang}, expected ${s.language}`);
  return errors;
}

const tally = new Map<string, { n: number; ok: number }>();
let ok = 0;
const count = (key: string, passed: boolean) => {
  const t = tally.get(key) ?? { n: 0, ok: 0 };
  tally.set(key, { n: t.n + 1, ok: t.ok + (passed ? 1 : 0) });
};
/** Conversations that move the clock run alone; the rest run a few at a time so an LLM run stays short. */
const run = async (s: Sample) => {
  const errors = await play(s);
  if (errors.length === 0) ok++;
  else console.log(`FAIL ${s.conversation_id} [${s.language}] ${s.gold.action}: ${errors.join('; ')}\n     ${s.customer_turns.join(' | ')}`);
  count(s.gold.action, errors.length === 0);
  count(`language ${s.language}`, errors.length === 0);
};
const queue = samples.filter((s) => s.gold.action !== 'no_reply');
await Promise.all(Array.from({ length: 6 }, async () => { for (let s = queue.shift(); s; s = queue.shift()) await run(s); }));
for (const s of samples.filter((s) => s.gold.action === 'no_reply')) await run(s);

console.log('');
for (const [key, t] of [...tally].sort()) console.log(`${key.padEnd(20)} ${t.ok}/${t.n}`);
const m = metrics(db, config, 'eval');
console.log(`\nOutcome accuracy: ${ok}/${samples.length} = ${((100 * ok) / samples.length).toFixed(1)}%${flaky ? ' (flaky TMS)' : ''}`);
console.log(`LLM: ${llm ? `${llm.name} ${llm.model}, ${m.llmCalls} calls, ${m.llmFailed} failed` : 'none'}`);
console.log(`Cost: ₹${m.costInr.toFixed(2)} in total, ₹${(m.costPerRescuedInr ?? 0).toFixed(3)} per rescued shipment (${m.rescued} rescued)`);
process.exitCode = ok === samples.length ? 0 : 1;
