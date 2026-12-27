import { expect, test } from 'vitest';
import { Breaker } from '../src/agent/llm/breaker.ts';
import type { LlmProvider } from '../src/agent/llm/types.ts';
import { TooMany } from '../src/conversations.ts';
import { setup } from './helpers.ts';

const UNCLEAR = 'well the thing about it is that my cousin has been saying something or other about this';

test('a message the browser sends twice is kept and answered once', async () => {
  const s = setup();
  const { id, ndr } = await s.start();
  const send = (text: string, clientId: string) => s.conversations.receive(id, text, clientId);
  await send('tomorrow morning', 'client-0001');
  await Promise.all([send('yes', 'client-0002'), send('yes', 'client-0002')]);
  await send('yes', 'client-0002');
  expect(s.conversations.messages(id).filter((m) => m.author === 'customer').map((m) => m.text)).toEqual(['tomorrow morning', 'yes']);
  expect(s.tms.writesFor(ndr.awb)).toHaveLength(1);
});

test('messages show at once, typing shows until all are answered, and a flood is refused', async () => {
  const s = setup();
  const { id } = await s.start();
  const chat = () => s.conversations.chatState(s.conversations.get(id));
  const sent = Array.from({ length: 8 }, (_, i) => s.conversations.receive(id, `what is the order ${i}`));
  expect(s.conversations.messages(id).filter((m) => m.author === 'customer')).toHaveLength(8);
  expect(chat()).toEqual({ typing: true, quickReplies: [] });
  expect(() => s.conversations.receive(id, 'one more')).toThrow(TooMany);
  const answers = await Promise.all(sent);
  expect(answers.every((a) => a.length === 1)).toBe(true);
  expect(chat().typing).toBe(false);
});

test('hello is answered, not misunderstood; thumbs down is a no; folded hands confirm nothing', async () => {
  const s = setup();
  const { ndr, say } = await s.start();
  expect((await say('Hi')).join()).toContain('Dellivery');
  await say('tomorrow morning');
  await say('🙏');
  await say('👎');
  expect(s.tms.writesFor(ndr.awb)).toHaveLength(0);
  await say('tomorrow evening');
  await say('👍');
  expect(s.tms.writesFor(ndr.awb)).toHaveLength(1);
});

test('an LLM account without credit is asked once, not by every customer', async () => {
  let calls = 0;
  const llm: LlmProvider = { name: 'fake', model: 'fake', read: async () => { calls++; throw Object.assign(new Error('no credit'), { status: 402 }); } };
  const s = setup({ llm });
  const [a, b] = [await s.start(), await s.start()];
  expect(await a.say(UNCLEAR)).toHaveLength(1);
  await a.say(UNCLEAR);
  await b.say(UNCLEAR);
  expect(calls).toBe(1);
  s.later(11);
  await b.say(UNCLEAR);
  expect(calls).toBe(2);
});

test('one chat cannot use up the LLM budget', async () => {
  let calls = 0;
  const llm: LlmProvider = {
    name: 'fake', model: 'fake',
    read: async () => (calls++, { output: { intents: ['offtopic'], yes_no: 'none', day: 'none', slot: 'none', language: 'en' }, inputTokens: 1, outputTokens: 1, costUsd: 0 }),
  };
  const s = setup({ llm });
  const { say } = await s.start();
  for (let i = 0; i < 20; i++) await say(UNCLEAR);
  expect(calls).toBe(15);
});

test('the breaker pauses after three timeouts in a row and then tries again', () => {
  let now = 0;
  const breaker = new Breaker(() => now);
  breaker.failed(new Error('timeout'));
  breaker.failed(new Error('timeout'));
  breaker.succeeded();
  breaker.failed(new Error('timeout'));
  breaker.failed(new Error('timeout'));
  expect(breaker.closed).toBe(true);
  breaker.failed(new Error('timeout'));
  expect(breaker.closed).toBe(false);
  now = 60_000;
  expect(breaker.closed).toBe(true);
});
