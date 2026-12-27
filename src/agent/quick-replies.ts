import { dateProblem, openDates, SLOTS } from '../time.ts';
import type { Lang } from '../types.ts';
import type { AgentState, EngineContext } from './engine.ts';
import { showSlot, type Reply } from './replies.ts';

/**
 * Buttons under the agent's last question. A tap sends the button's text as a normal message, so
 * there is one path through the agent, and typing the same words does the same thing.
 * test/quick-replies.test.ts presses every button in every language.
 */
const TEXT: Record<Lang, Record<'yes' | 'change' | 'yesReturn' | 'keep' | 'cancel' | 'noLandmark' | 'addressRight' | 'payOnline' | 'payCash', string>> = {
  en: {
    yes: 'Yes, confirm', change: 'No, change it', yesReturn: 'Yes, cancel the order', keep: 'I want the order', cancel: 'Cancel the order',
    noLandmark: 'No landmark', addressRight: 'The address is correct', payOnline: 'Pay online', payCash: 'I want it, will pay cash',
  },
  hinglish: {
    yes: 'Haan, sahi hai', change: 'Nahi, badalna hai', yesReturn: 'Haan, cancel karo', keep: 'Mujhe order chahiye', cancel: 'Order cancel karo',
    noLandmark: 'Koi landmark nahi', addressRight: 'Address sahi hai', payOnline: 'Online pay karunga', payCash: 'Order chahiye, cash dunga',
  },
  hi: {
    yes: 'हाँ, सही है', change: 'नहीं, बदलना है', yesReturn: 'हाँ, कैंसिल करो', keep: 'मुझे ऑर्डर चाहिए', cancel: 'ऑर्डर कैंसिल करो',
    noLandmark: 'कोई लैंडमार्क नहीं', addressRight: 'पता सही है', payOnline: 'ऑनलाइन पेमेंट करूँगा', payCash: 'ऑर्डर चाहिए, कैश दूँगा',
  },
  ta: {
    yes: 'ஆம், சரி', change: 'இல்லை, தவறு', yesReturn: 'ஆம், ரத்து செய்யுங்கள்', keep: 'ஆர்டர் வேண்டும்', cancel: 'ஆர்டரை ரத்து செய்யுங்கள்',
    noLandmark: 'லேண்ட்மார்க் இல்லை', addressRight: 'முகவரி சரி', payOnline: 'ஆன்லைனில் கட்டுகிறேன்', payCash: 'ஆர்டர் வேண்டும், பணமாக தருகிறேன்',
  },
};
const LOCALE: Record<Lang, string> = { en: 'en-IN', hinglish: 'en-IN', hi: 'hi-IN', ta: 'ta-IN' };
const dateLabel = (iso: string, lang: Lang) =>
  new Intl.DateTimeFormat(LOCALE[lang], { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

type Question = Reply['key'];
const QUESTIONS: Question[] = [
  'askSlot', 'askDay', 'slotAfterFix', 'askTime', 'askLandmark', 'whyAddress', 'whyRefused', 'keepOrReturn', 'noDiscount', 'whyCash', 'cashOptions', 'confirmOutro', 'confirmRto',
];
/** The question the customer is looking at: the last one in the message. */
export const questionIn = (replies: Reply[]): Question | null => replies.findLast((r) => QUESTIONS.includes(r.key))?.key ?? null;

export function quickReplies(state: AgentState, { ndr, brand, now }: Pick<EngineContext, 'ndr' | 'brand' | 'now'>): string[] {
  const t = TEXT[state.lang];
  const { date } = state.draft;
  switch (state.question) {
    case 'askSlot':
    case 'askDay':
    case 'slotAfterFix':
      return openDates(now).map((d) => dateLabel(d, state.lang));
    case 'askTime':
      return SLOTS.filter((s) => date && !dateProblem(date, s, now)).map((s) => showSlot(s, state.lang)).map((s) => s.charAt(0).toUpperCase() + s.slice(1));
    case 'askLandmark':
      return [t.noLandmark];
    case 'whyAddress':
      // The courier said what is missing, so "correct as it is" would not help him.
      return /house|landmark|pincode/i.test(ndr.courier_remark) ? [] : [t.addressRight];
    case 'whyRefused':
    case 'keepOrReturn':
    case 'noDiscount':
      if (state.booked || state.done.includes('rto')) return [];
      return brand.allowedActions.includes('rto') ? [t.keep, t.cancel] : [t.keep];
    case 'whyCash':
    case 'cashOptions':
      return brand.allowedActions.includes('prepaid') ? [t.payOnline, t.payCash] : [t.payCash];
    case 'confirmOutro':
      return [t.yes, t.change];
    case 'confirmRto':
      return [t.yesReturn, t.keep];
    default:
      return [];
  }
}
