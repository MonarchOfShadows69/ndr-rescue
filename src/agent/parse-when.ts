import type { Slot } from '../types.ts';
import { addDays, weekday } from '../time.ts';
import { either, stems, words } from './text.ts';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|जनवरी|दिसंबर|दिसम्बर|டிசம்பர்|ஜனவரி)[a-z]*\\.?';
const WEEKDAYS: [RegExp, number][] = [
  [either(words('sunday|sun|itwaar|itvaar|itwar|ravivar|raviwar|रविवार|इतवार|संडे'), stems('ஞாயிறு|ஞாயிற்று')), 0],
  [either(words('monday|mon|somvar|somwar|somvaar|somwaar|सोमवार|मंडे'), stems('திங்கள்|திங்கட்')), 1],
  [either(words('tuesday|tue|tues|mangalvar|mangalwar|mangalwaar|मंगलवार|मंगल'), stems('செவ்வாய்')), 2],
  [either(words('wednesday|wed|budhvar|budhwar|budhwaar|बुधवार|बुध'), stems('புதன்')), 3],
  [either(words('thursday|thu|thur|thurs|guruvar|guruwar|guruwaar|brihaspativar|गुरुवार|गुरूवार|बृहस्पतिवार'), stems('வியாழன்|வியாழக்')), 4],
  [either(words('friday|fri|shukravar|shukrawar|shukrawaar|शुक्रवार'), stems('வெள்ளி')), 5],
  [either(words('saturday|sat|shanivar|shaniwar|shaniwaar|शनिवार|शनि|weekend'), stems('சனி')), 6],
];

const NOT_AFTER = /^\s*(?:ko|को|ku)?\s*(?:nah?in?|nhi|mat|not|नहीं|मत|வேண்டாம்|இல்லை|vendaa?m|illai)(?![\p{L}\p{M}])/iu;
const NOT_BEFORE = /(?:\bnot|\bexcept|\binstead of|\bbut not|\bcan'?t(?: do)?|\bcannot(?: do)?|\bno)\s+(?:on |in |the |in the )?$/i;
const UNAVAILABLE =
  /not (?:be )?(?:available|home|at home|free|there|in town)|won'?t be|(?:am|i'm|will be) (?:busy|out|away|travelling|traveling)|nah?in? (?:hoon|hu|rahunga|rahungi|honga|milunga)|bahar (?:hoon|hu|rahunga)|नहीं (?:हूँ|हूं|रहूँगा|रहूंगा|रहूँगी|रहूंगी|मिलूँगा)|बाहर (?:हूँ|हूं|रहूँगा|रहूंगा)|இருக்க மாட்டேன்|இல்லை/iu;
/** Hindi "kal" and "parso" mean both yesterday and tomorrow. A past verb after them means yesterday. */
const PAST_AFTER = /^[^,.;!?।]*(?<![\p{L}\p{M}])(?:tha|thi|gaya|gayi|aaya|था|थी|थे|गया|आया)(?![\p{L}\p{M}])/iu;

interface Found<T> { value: T; index: number; length: number }

/** Splits a message where one thought ends, so "not home tomorrow, come Monday" keeps the two apart. */
function clauseAround(text: string, index: number): string {
  const breaks = /[,.;!?।]|\s(?:but|lekin|par|so|toh|लेकिन|तो|ஆனால்)\s/giu;
  let start = 0;
  for (const m of text.matchAll(breaks)) {
    if (m.index >= index) return text.slice(start, m.index);
    start = m.index + m[0].length;
  }
  return text.slice(start);
}

function isNegated(text: string, f: Found<unknown>): boolean {
  return NOT_AFTER.test(text.slice(f.index + f.length)) || NOT_BEFORE.test(text.slice(0, f.index)) || UNAVAILABLE.test(clauseAround(text, f.index));
}

/** Finds every match, blanking each one so "day after tomorrow" is not also read as "tomorrow". */
function scan<T>(text: string, rules: [RegExp, (m: RegExpMatchArray) => T | null][]): Found<T>[] {
  const found: Found<T>[] = [];
  let rest = text;
  for (const [pattern, toValue] of rules) {
    rest = rest.replace(new RegExp(pattern.source, 'giu'), (...args) => {
      const groupsEnd = args.findIndex((a, i) => i > 0 && typeof a === 'number');
      const match = args.slice(0, groupsEnd) as unknown as RegExpMatchArray;
      const value = toValue(match);
      if (value === null) return match[0];
      found.push({ value, index: args[groupsEnd] as number, length: match[0].length });
      return ' '.repeat(match[0].length);
    });
  }
  return found.sort((a, b) => a.index - b.index);
}

function explicitDate(day: number, month: number | null, today: string): string | null {
  if (day < 1 || day > 31) return null;
  let [y, m] = today.split('-').map(Number) as [number, number];
  if (month !== null) {
    if (month < m - 6) y += 1;
    m = month;
  } else if (day < Number(today.slice(8))) {
    m += 1;
    if (m > 12) [y, m] = [y + 1, 1];
  }
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.getUTCDate() !== day ? null : iso;
}
function monthNumber(name: string): number {
  const n = name.toLowerCase();
  if (/^(दिस|டிச)/u.test(n)) return 12;
  if (/^(जन|ஜன)/u.test(n)) return 1;
  return MONTHS.indexOf(n.slice(0, 3)) + 1;
}

export interface When {
  date: string | null;
  slot: Slot | null;
  anySlot: boolean;
  /** More than one possible reading. */
  ambiguous: boolean;
  /** Where date and slot words were, so other parsers can tell "not tomorrow" from "not wanted". */
  mentioned: boolean;
}

/** `inAddress` turns off bare-number readings such as "28/12", which can be a house number. */
export function parseWhen(text: string, today: string, inAddress = false): When {
  const offset = (n: number) => () => addDays(today, n);
  const dateRules: [RegExp, (m: RegExpMatchArray) => string | null][] = [
    [either(words('day after tomorrow|day after tmrw|day after|overmorrow|parso|parson|parsoo|परसों|परसो|naalai ?marunaal'), stems('நாளை ?மறுநாள்|நாளை மறுதினம்|நாளன்னிக்கு|மறுநாள்')), offset(2)],
    [words('narso|tarso|नरसों|तरसों'), offset(3)],
    [words('next week|agle hafte|agle week|अगले हफ्ते|अगले सप्ताह|அடுத்த வாரம்'), offset(7)],
    [words('(?:in|after)?\\s*(\\d|two|three|do|teen|दो|तीन|இரண்டு|மூன்று) ?(?:days?|din|दिन|நாட்கள்|நாள்)(?: (?:later|after|baad|mein|बाद|में|கழித்து))?'), (m) => {
      const names: Record<string, number> = { two: 2, do: 2, दो: 2, இரண்டு: 2, three: 3, teen: 3, तीन: 3, மூன்று: 3 };
      return addDays(today, names[m[1]!.toLowerCase()] ?? Number(m[1]));
    }],
    [words(`(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH}`), (m) => explicitDate(Number(m[1]), monthNumber(m[2]!), today)],
    [words(`${MONTH} (\\d{1,2})(?:st|nd|rd|th)?`), (m) => explicitDate(Number(m[2]), monthNumber(m[1]!), today)],
    [either(words('tomorrow|tomorow|tommorow|tommorrow|tomorrows|tmrw|tmr|kal|कल|naalai|nalaikku|naalaikku'), stems('நாளை')), offset(1)],
    [either(words('today|tonight|aaj|आज|indru|innaikku'), stems('இன்று|இன்னைக்கு|இன்றே')), offset(0)],
    ...WEEKDAYS.map(([pattern, day]): [RegExp, () => string] => [pattern, () => addDays(today, (day - weekday(today) + 7) % 7)]),
  ];
  if (!inAddress) {
    dateRules.push(
      [words('(\\d{1,2})[/-](\\d{1,2})(?:[/-]\\d{2,4})?'), (m) => (Number(m[2]) <= 12 ? explicitDate(Number(m[1]), Number(m[2]), today) : null)],
      [words('(\\d{1,2}) ?(?:st|nd|rd|th|tareekh|tarikh|तारीख|ஆம் தேதி|தேதி)'), (m) => explicitDate(Number(m[1]), null, today)],
    );
  }

  const greetingless = text.replace(/good (?:morning|afternoon|evening|night)/gi, (g) => ' '.repeat(g.length));
  const slotRules: [RegExp, (m: RegExpMatchArray) => Slot | null][] = [
    [words('(\\d{1,2})(?:[:.]\\d{2})? ?(am|pm|a\\.m\\.?|p\\.m\\.?)'), (m) => hourToSlot(Number(m[1]), m[2]!.toLowerCase().startsWith('p') ? 'pm' : 'am')],
    [either(words('forenoon|morning|mrng|subah|subh|savere|सुबह|सवेरे|kaalai'), stems('காலை')), () => 'morning'],
    [either(words('afternoon|aftrnoon|noon|lunch|dopahar|dopahr|dopeher|duphar|dopehar|दोपहर|madhiyam'), stems('மதியம்|மதிய|பிற்பகல்')), () => 'afternoon'],
    [either(words('evening|evng|eve|shaam|sham|shyam|शाम|night|tonight|raat|रात|maalai'), stems('மாலை|இரவு')), () => 'evening'],
    [words('(\\d{1,2})(?:[:.]\\d{2})? ?(?:baje|bje|बजे|மணி|மணிக்கு|o\'?clock)'), (m) => hourToSlot(Number(m[1]), null)],
  ];
  if (!inAddress) slotRules.push([words('(?:after|before|by|around|at|post) (\\d{1,2})'), (m) => hourToSlot(Number(m[1]), null)]);

  const allDates = scan(text, dateRules);
  const allSlots = scan(greetingless, slotRules);
  const dates = allDates.filter((d) => {
    const word = text.slice(d.index, d.index + d.length);
    const hindiPast = /^(kal|parso|parson|कल|परसो)/iu.test(word) && PAST_AFTER.test(text.slice(d.index + d.length));
    return !hindiPast && !isNegated(text, d);
  });
  const slots = allSlots.filter((s) => !isNegated(greetingless, s));

  // "Cash ready till tomorrow, come the day after": a limit is not a delivery day, unless it is the only day named.
  const limits = dates.filter((d) => /^\s*(?:tak|तक|வரை)(?![\p{L}\p{M}])/iu.test(text.slice(d.index + d.length)) || /(?:\btill|\buntil)\s+$/i.test(text.slice(0, d.index)));
  const days = limits.length < dates.length ? dates.filter((d) => !limits.includes(d)) : dates;

  const distinctDates = [...new Set(days.map((d) => d.value))];
  const distinctSlots = [...new Set(slots.map((s) => s.value))];
  // "tomorrow or Monday": take the first. "tomorrow, no wait, Monday": take the last.
  const corrected = words('no wait|wait|actually|sorry|instead|rather|nahi|नहीं|balki|बल्कि|இல்லை').test(text);
  const pick = <T,>(xs: T[]): T | null => (corrected ? xs.at(-1) : xs[0]) ?? null;
  return {
    date: pick(distinctDates),
    slot: pick(distinctSlots),
    anySlot: either(words('any ?time|any slot|whenever|kabhi bhi|(?:koi|kisi) bhi (?:time|samay|slot)|कभी भी|किसी भी समय|eppo venalum'), stems('எப்போது வேண்டுமானாலும்|எப்ப வேணா')).test(text),
    ambiguous: distinctDates.length > 1 || distinctSlots.length > 1 || dates.length < allDates.length,
    mentioned: allDates.length + allSlots.length > 0,
  };
}

function hourToSlot(hour: number, half: 'am' | 'pm' | null): Slot | null {
  if (hour < 1 || hour > 23) return null;
  // Without am/pm, nobody expects a courier at 3 at night: 1-7 means pm, 8-12 is as written.
  const h = half === 'pm' ? (hour % 12) + 12 : half === 'am' ? hour % 12 : hour <= 7 ? hour + 12 : hour;
  return h < 12 ? 'morning' : h < 16 ? 'afternoon' : 'evening';
}
