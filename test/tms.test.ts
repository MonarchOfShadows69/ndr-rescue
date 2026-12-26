import { expect, test } from 'vitest';
import { TmsClient, TmsRejected, TmsUnavailable } from '../src/tms/client.ts';
import { RateLimiter, type Priority } from '../src/tms/limiter.ts';
import { FakeTms } from './fake-tms.ts';
import { TUESDAY } from './helpers.ts';

const make = () => {
  const tms = new FakeTms({ now: () => TUESDAY });
  return { tms, client: new TmsClient({ baseUrl: 'http://tms', apiKey: 'k', requestsPerMinute: 1e9, fetch: tms.fetch, backoffMs: 1 }) };
};
const booking = { type: 'reattempt', date: '2026-12-23', slot: 'evening' } as const;

test('a write whose response is lost is retried with the same key and applied once', async () => {
  const { tms, client } = make();
  const { awb } = tms.add();
  tms.script = ['lost', '500', 'lost', 'ok'];
  const result = await client.write(awb, booking, 'key-1');
  expect(result.next_attempt).toEqual({ date: '2026-12-23', slot: 'evening' });
  expect(tms.requests).toHaveLength(4);
  expect(new Set(tms.requests.map((r) => r.key))).toEqual(new Set(['key-1']));
  expect(tms.writesFor(awb)).toHaveLength(1);
});

test('429 is waited out, 4xx is not retried', async () => {
  const { tms, client } = make();
  const { awb } = tms.add();
  tms.script = ['429', 'ok'];
  await client.getShipment(awb);
  expect(tms.requests).toHaveLength(2);
  await expect(client.write(awb, { ...booking, date: '2026-12-27' }, 'k2')).rejects.toMatchObject({ code: 'SUNDAY' });
  await expect(client.getShipment('nope')).rejects.toBeInstanceOf(TmsRejected);
  expect(tms.requests).toHaveLength(4);
});

test('gives up at the deadline and does not leak the AWB in the error', async () => {
  const { tms, client } = make();
  const { awb } = tms.add();
  tms.down = true;
  const error = await client.write(awb, booking, 'k', 30).catch((e) => e);
  expect(error).toBeInstanceOf(TmsUnavailable);
  expect(error.message).not.toContain(awb);
});

test('pagination sees every NDR even when tickets close while paging', async () => {
  const { tms, client } = make();
  for (let i = 0; i < 230; i++) tms.add();
  const seen = new Set<string>();
  for await (const page of client.openNdrs()) {
    page.forEach((n) => seen.add(n.awb));
    // The desk closes ten tickets we have already read.
    page.slice(0, 10).forEach((n) => (tms.ndrs.get(n.awb)!.status = 'closed'));
  }
  expect(seen.size).toBe(230);
});

test('the limiter keeps to its window, and polling never uses up the room customers need', async () => {
  const limiter = new RateLimiter(10, 80);
  const sent: { name: string; at: number }[] = [];
  const go = (name: Priority) => limiter.acquire(name).then(() => void sent.push({ name, at: Date.now() }));
  const polls = Array.from({ length: 12 }, () => go('poll'));
  await new Promise((r) => setTimeout(r, 10));
  expect(sent).toHaveLength(6);
  // The poll is waiting, and a customer still gets through at once.
  await Promise.all([go('interactive'), go('write')]);
  expect(sent.map((s) => s.name).slice(6)).toEqual(expect.arrayContaining(['interactive', 'write']));
  expect(sent[7]!.at - sent[0]!.at).toBeLessThan(60);
  await Promise.all(polls);
  for (const s of sent) expect(sent.filter((o) => o.at >= s.at && o.at < s.at + 78).length).toBeLessThanOrEqual(10);
});
