import { expect, test } from 'vitest';
import type { AgentState } from '../src/agent/engine.ts';
import type { Lang, Reason } from '../src/types.ts';
import { setup } from './helpers.ts';

/** An address cannot be tapped, so it is the one change that buttons do not reach. */

const REASONS: Reason[] = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY'];
const LANGS: Lang[] = ['en', 'hinglish', 'hi', 'ta'];

/** Presses every button that is offered, then every button after that, and so on until nothing is left to press. */
for (const lang of LANGS) {
  test(`every button in ${lang} is understood by the rules and leads to an outcome`, async () => {
    const outcomes = new Set<string>();
    for (const reason of REASONS) {
      const paths: string[][] = [[]];
      for (let path = paths.shift(); path; path = paths.shift()) {
        const s = setup();
        const { ndr, id, say } = await s.start({ reason_code: reason, customer: { preferred_language: lang } });
        for (const text of path) await say(text);

        const where = `${reason}: ${path.join(' > ')}`;
        const conv = s.conversations.get(id);
        const state = JSON.parse(conv.state) as AgentState;
        expect(state.misses, where).toBe(0);
        expect(conv.needs_human, where).toBeNull();
        expect(conv.lang, where).toBe(lang);
        for (const w of s.tms.writesFor(ndr.awb)) outcomes.add(w.path);
        if (path.length < 4) for (const button of s.conversations.chatState(conv).quickReplies) if (!path.includes(button)) paths.push([...path, button]);
      }
    }
    expect([...outcomes].sort()).toEqual(['payment-mode', 'reattempt', 'rto']);
  });
}

test('the return needs two taps, and "I want the order" stops it', async () => {
  const s = setup();
  const { ndr, id, say } = await s.start({ reason_code: 'CUSTOMER_REFUSED' });
  const buttons = () => s.conversations.chatState(s.conversations.get(id)).quickReplies;
  expect(buttons()).toEqual(['I want the order', 'Cancel the order']);
  await say('Cancel the order');
  expect(s.tms.writesFor(ndr.awb)).toHaveLength(0);
  await say(buttons()[1]!);
  expect(s.tms.writesFor(ndr.awb)).toHaveLength(0);
  expect(buttons()).toEqual(['Wed, 23 December', 'Thu, 24 December', 'Fri, 25 December']);
});

test('no buttons while a person has the chat, or after STOP', async () => {
  const s = setup();
  const { id, say } = await s.start();
  const buttons = () => s.conversations.chatState(s.conversations.get(id)).quickReplies;
  await s.conversations.takeOver(id, 'ops');
  expect(buttons()).toEqual([]);
  await s.conversations.release(id, 'ops');
  expect(buttons()).toHaveLength(3);
  await say('STOP');
  expect(buttons()).toEqual([]);
});
