import type { Address } from '../types.ts';
import { either, stems, words } from './text.ts';

/** Words that mean "what follows is part of an address". Text with these never goes to an LLM. */
export const ADDRESS_CUE = either(
  words(
    'flat|house|plot|door no|door number|floor|apartments?|apts?|building|bldg|tower|block|wing|society|colony|nagar|sector|street|st|road|rd|lane|gali|galli|cross|marg|layout|phase|village|gaon|landmark|near|opposite|opp|behind|beside|next to|in front of|pin ?code|pin|pincode|makan|ghar ka number|house no|ke paas|ke pass|ke samne|ke saamne|ke pichhe|ke piche|मकान|फ्लैट|प्लॉट|गली|रोड|सड़क|सडक|कॉलोनी|नगर|सेक्टर|मंजिल|के पास|के सामने|के पीछे|पिन|पिनकोड|पिन कोड|लैंडमार्क|गाँव|गांव',
  ),
  stems('தெரு|சாலை|வீட்டு எண்|வீடு எண்|கதவு எண்|பிளாட்|அருகில்|எதிரில்|பக்கத்தில்|நகர்|பின்கோடு|பின் ?கோட்|லேண்ட்மார்க்|கிராமம்|மாடி'),
);

const PIN_CUE = '(?:pin ?code|pin|postal code|zip(?: ?code)?|पिन ?कोड|पिन|பின் ?கோடு|பின் ?கோட்|பின்)';

const CITIES = 'mumbai|delhi|new delhi|pune|bengaluru|bangalore|hyderabad|chennai|coimbatore|lucknow|patna|jaipur';
/** First three pincode digits of the pilot cities, so a corrected pincode is not saved under the old city. */
const CITY_BY_PIN: Record<string, string> = {
  '110': 'Delhi', '400': 'Mumbai', '411': 'Pune', '560': 'Bengaluru', '500': 'Hyderabad',
  '600': 'Chennai', '641': 'Coimbatore', '226': 'Lucknow', '800': 'Patna', '302': 'Jaipur',
};
export const cityForPincode = (pincode: string): string | null => CITY_BY_PIN[pincode.slice(0, 3)] ?? null;

export interface ParsedAddress {
  address: Partial<Address>;
  badPincode: string | null;
  noLandmark: boolean;
  /** The message with everything recognised removed. */
  rest: string;
}

const tidy = (s: string) =>
  s.replace(/\s+/g, ' ').replace(/(?:\s*,\s*)+/g, ', ').replace(/^[\s,.:;।-]+|[\s,.:;।-]+$/g, '').trim();

/** What the agent just asked for. The whole reply can then be the answer. */
export type AskedField = 'line1' | 'landmark' | 'pincode' | null;

const PHONE = /(?:(?:call|phone|ph|contact|mobile|mob|number|no)\.?\s*(?:me|is|on|at|:|-)*\s*)*(?:\+?91[ -]?)?(?<!\d)[6-9]\d{4}[ -]?\d{5}(?!\d)/giu;

function takePincode(raw: string, asked: AskedField): { pincode?: string; bad: string | null; rest: string } {
  let text = raw.replace(PHONE, ' ');
  // "400021, not 400013": the second one is only there to be ruled out.
  text = text.replace(/(?:not|nahi|नहीं)\s+\d{6}(?!\d)|(?<!\d)\d{6}\s+(?:nahi|nahin|nhi|not|galat|wrong|नहीं|गलत|இல்லை|தவறு)(?![\p{L}\p{M}])/giu, ' ');
  const candidates: { digits: string; index: number; length: number; cued: boolean }[] = [];
  for (const m of text.matchAll(/(?<![\d-])(?:\d{3} \d{3}|\d{2,9})(?![\d]|(?:st|nd|rd|th)\b)/gi)) {
    const before = text.slice(0, m.index);
    const cued = new RegExp(`${PIN_CUE}(?:\\s*(?:is|no\\.?|number|hai|है|:|-|=))*\\s*$`, 'iu').test(before);
    candidates.push({ digits: m[0].replace(' ', ''), index: m.index, length: m[0].length, cued });
  }
  const good = candidates.filter((c) => /^[1-9]\d{5}$/.test(c.digits));
  const chosen = good.find((c) => c.cued) ?? good.at(-1);
  // A wrong-length number counts as a bad pincode only if it was called one, was asked for, or ends the address.
  const bad = chosen
    ? undefined
    : (candidates.find((c) => c.cued) ??
      candidates.findLast((c) => c.digits.length >= 4 && (asked === 'pincode' || /^[\s.।!]*$/.test(text.slice(c.index + c.length)))));
  const taken = chosen ?? bad;
  if (!taken) return { bad: null, rest: text };
  const before = text.slice(0, taken.index).replace(new RegExp(`${PIN_CUE}(?:\\s*(?:is|no\\.?|number|hai|है|:|-|=))*\\s*$`, 'iu'), '');
  return { pincode: chosen?.digits, bad: bad?.digits ?? null, rest: `${before} , ${text.slice(taken.index + taken.length)}` };
}

const STOP_AT = "[^,.;।\\n]";
const LANDMARK_RULES: [RegExp, (m: RegExpMatchArray) => string][] = [
  [new RegExp(`(?:landmark|लैंडमार्क|लैंडमार्क|லேண்ட்மார்க்)(?:\\s*(?:is|hai|है|:|-|=))*\\s+(?:is )?(?:near |opposite )?(${STOP_AT}+)`, 'iu'), (m) => m[1]!],
  [new RegExp(`(?<![\\p{L}])(?:near(?: to| by)?|close to|next to|beside)\\s+(?:the )?(${STOP_AT}+)`, 'iu'), (m) => m[1]!],
  [new RegExp(`(?<![\\p{L}])(opposite|opp\\.?|behind|in front of)\\s+(?:to )?(?:the )?(${STOP_AT}+)`, 'iu'), (m) => `${/^opp/i.test(m[1]!) ? 'Opposite' : m[1]![0]!.toUpperCase() + m[1]!.slice(1)} ${m[2]}`],
  [new RegExp(`(${STOP_AT}+?)\\s+(?:ke (?:paas|pass|bagal|samne|saamne|pichhe|piche|peeche)|के (?:पास|सामने|पीछे|बगल))(?: (?:mein|me|में|hai|है|wala|wali))*`, 'iu'), (m) => m[1]!],
  [new RegExp(`(${STOP_AT}+?)\\s*(?:அருகில்|அருகே|பக்கத்தில்|எதிரில்|பின்னால்)`, 'iu'), (m) => m[1]!],
];
const NO_LANDMARK = /(?:no|without|koi) (?:any )?landmark|landmark (?:nah?in?|nhi|nothing|none|koi nahi|not|na)|(?:कोई )?लैंडमार्क नहीं|(?:லேண்ட்மார்க்|அடையாளம்) (?:எதுவும் )?இல்லை/iu;
const NOTHING = /^(?:no|none|nothing|nahi|nahin|nhi|koi nahi|na|nope|नहीं|कोई नहीं|இல்லை|எதுவும் இல்லை|skip|no idea|pata nahi|पता नहीं)[.! ]*$/iu;

/** Openers people type before the address itself. Removed repeatedly from the front. */
const LEAD_IN =
  /^(?:yes|yeah|ok|okay|haan|han|ji|sorry|actually|please|pls|hi|hello|no|nahi|हाँ|जी|नहीं|ஆம்|மன்னிக்கவும்|it'?s|it is|its|this is|that is|yeh|ye|yeh hai|यह|इது|my|mera|meri|mere|the|मेरा|என்|en|here is|updated?|change to|change it to|deliver(?: it)? (?:to|at)|send(?: it)? to|bhejo|use|new|naya|नया|புதிய|full|complete|poora|pura|पूरा|முழு|correct|right|sahi|सही|சரியான|delivery|(?:address|adress|addres|addr|pata|pataa|पता|एड्रेस|முகவரி)|(?:house|flat|ghar|door|makan)(?: ka)?(?: (?:no|number|num)\.?)? (?:is|hai)|(?:घर|मकान)(?: का)? नंबर है|ghar ka number|is|hai|है|to|:|-|,|\.|।)(?=[\s,.:।-]|$)[\s,.:।-]*/iu;
const TAIL = /[\s,]*(?:(?:pe|par|पर) (?:bhejo|bhej do|aana|भेजो|भेज दो)|hai|है|please|pls|bhej do|bhejo|deliver karo|thanks|thank you|only|ok|भेज दीजिए|அனுப்புங்கள்|தான்|ஆகும்)[\s,.!।]*$/iu;
const COMPLAINT = /wrong|missing|incorrect|incomplete|galat|nah?in? (?:tha|hai|mila)|missing tha|adhura|गलत|अधूरा|नहीं (?:था|है)|தவறு|தவறான|இல்லை|missed/iu;

export function parseAddress(text: string, asked: AskedField): ParsedAddress {
  const address: Partial<Address> = {};
  const pin = takePincode(text, asked);
  if (pin.pincode) address.pincode = pin.pincode;
  let rest = pin.rest;

  const noLandmark = NO_LANDMARK.test(rest) || (asked === 'landmark' && NOTHING.test(text));
  if (noLandmark) rest = rest.replace(NO_LANDMARK, ' ');
  else {
    for (const [pattern, toLandmark] of LANDMARK_RULES) {
      const m = rest.match(pattern);
      if (!m) continue;
      const landmark = tidy(stripEnds(toLandmark(m)));
      if (landmark.length < 2) continue;
      address.landmark = landmark;
      rest = `${rest.slice(0, m.index)} , ${rest.slice(m.index! + m[0].length)}`;
      break;
    }
  }

  const city = rest.match(new RegExp(`(?:^|,)\\s*(${CITIES})\\s*(?=,|\\.|$)`, 'i'));
  if (city) {
    const name = city[1]!.toLowerCase();
    address.city = name === 'bangalore' ? 'Bengaluru' : name === 'new delhi' ? 'Delhi' : name[0]!.toUpperCase() + name.slice(1);
    rest = rest.replace(city[0], ' , ');
  }

  // Keep the sentence that holds the address; drop "the address is wrong." and similar.
  const sentences = rest.split(/(?<!\b(?:no|st|dr|apt|opp|flat|mr|mrs|rd))[.।!?](?=\s|$)|:\s|\n/iu).map((s) => tidy(stripEnds(s)));
  const usable = sentences.filter((s) => s.length >= 2 && !(COMPLAINT.test(s) && !/\d/.test(s)));
  if (asked === 'line1' || !asked) {
    const candidate =
      usable.find((s) => looksLikeLine1(s)) ??
      houseNumberOnly(text) ??
      // Beside a landmark or pincode, leftover text with a number is the street. Never drop it silently.
      (address.landmark || address.pincode ? usable.find((s) => /\d/.test(s) && /\p{L}/u.test(s)) : undefined) ?? (asked === 'line1' ? usable.find((s) => s.split(' ').length >= 2) : undefined);
    if (candidate) address.line1 = candidate;
  }
  if (asked === 'landmark' && !address.landmark && !noLandmark && !address.pincode && !pin.bad) {
    const whole = usable.join(', ');
    if (whole.length >= 3) address.landmark = whole;
  }
  return { address, badPincode: pin.bad, noLandmark, rest };
}

function stripEnds(s: string): string {
  let out = tidy(s);
  for (let i = 0; i < 12; i++) {
    const next = out.replace(LEAD_IN, '').replace(TAIL, '');
    if (next === out) break;
    out = next;
  }
  return out;
}

/** A street line needs a number next to at least one word, or an explicit address word with a name. */
function looksLikeLine1(s: string): boolean {
  if (s.length < 4 || !/\p{L}/u.test(s)) return false;
  if (/\d/.test(s)) return ADDRESS_CUE.test(s) || s.includes(',') || /^[A-Z]{0,2}[-/ ]?\d[\w/-]*\s+\p{L}/iu.test(s);
  return ADDRESS_CUE.test(s) && s.split(' ').length >= 3 && s.includes(',');
}

/** "The flat is B-71": just the number, named as one. */
const houseNumberOnly = (text: string) =>
  tidy(text).match(/(?:flat|house|plot|door|makan|ghar|फ्लैट|मकान|प्लॉट)(?: ka)?(?: (?:no|number|num|नंबर)\.?)? (?:is |hai |should be )?([A-Za-z]{0,2}[-/]?\d[\w/-]*)(?: hai| है)?$/iu)?.[1];

/** "House 14" on its own replaces only the number in front of the street we already have. */
export function mergeLine1(given: string, existing: string): string {
  const onlyNumber = /^(?:\p{L}[\p{L}\p{M}]*\.? ){0,2}[A-Za-z]{0,2}[-/ ]?\d[\w/-]*$/u.test(given);
  if (!onlyNumber || !existing) return given;
  return `${given}, ${existing.replace(/^(?:\p{L}[\p{L}\p{M}]*\.? ){0,2}[\w-]*\d[\w/-]*,\s*/u, '')}`;
}
