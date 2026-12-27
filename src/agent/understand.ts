import { istDate, weekday } from '../time.ts';
import type { NdrEvent, Understanding } from '../types.ts';
import type { AgentState } from './engine.ts';
import { readingSchema, SYSTEM_PROMPT, type LlmProvider, type LlmResult } from './llm/types.ts';
import { maskForLlm } from './pii.ts';
import { readWithRules } from './rules.ts';

export interface LlmGate {
  provider: LlmProvider | null;
  timeoutMs: number;
  /** False when the budget is spent or the provider keeps failing. */
  available: () => boolean;
  onCall: (call: { ok: boolean; ms: number; prompt: string; result?: LlmResult; error?: unknown }) => void;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Rules first: free, instant, and right on clear messages. The LLM is asked only when the rules are
 * unsure, only with masked text, and if it fails in any way the rules' reading stands.
 */
export async function understand(text: string, state: AgentState, ndr: NdrEvent, now: Date, llm: LlmGate): Promise<Understanding> {
  const today = istDate(now);
  const rules = readWithRules(text, { today, lang: state.lang, asked: state.asked, addressTopic: state.addressTopic });
  if (rules.confident || !llm.provider || !llm.available()) return rules;
  // Emoji and punctuation alone: nothing for an LLM to read.
  if (!/\p{L}/u.test(text)) return rules;

  const masked = maskForLlm(text, ndr, state.asked !== null || Object.keys(rules.address).length > 0);
  if (masked === null || masked.length > 1000) return rules;

  const waitingFor = state.pending.length
    ? `a yes or no to: ${state.pending.map((a) => (a.type === 'reattempt' ? `deliver on ${a.date} ${a.slot}` : a.type === 'rto' ? 'cancel the order and send it back' : a.type === 'prepaid' ? 'switch to online payment' : 'the corrected address')).join(' and ')}`
    : state.booked
      ? 'nothing, the delivery is booked'
      : `how to go on after the failed delivery (${ndr.reason_code})`;
  const prompt = `Today is ${DAYS[weekday(today)]} ${today}.\nThe agent is waiting for ${waitingFor}.\n<customer_message>\n${masked.replace(/<\/?customer_message>/gi, '')}\n</customer_message>`;

  const started = Date.now();
  try {
    const result = await llm.provider.read(SYSTEM_PROMPT, prompt, AbortSignal.timeout(llm.timeoutMs));
    const reading = readingSchema.parse(result.output);
    llm.onCall({ ok: true, ms: Date.now() - started, prompt, result });
    return {
      ...rules,
      intents: reading.intents,
      yesNo: reading.yes_no === 'none' ? null : reading.yes_no,
      date: /^\d{4}-\d{2}-\d{2}$/.test(reading.day) && !Number.isNaN(Date.parse(reading.day)) ? reading.day : null,
      slot: reading.slot === 'any' || reading.slot === 'none' ? null : reading.slot,
      anySlot: reading.slot === 'any',
      lang: reading.language,
      confident: true,
      source: 'llm',
    };
  } catch (e) {
    llm.onCall({ ok: false, ms: Date.now() - started, prompt, error: e });
    return rules;
  }
}
