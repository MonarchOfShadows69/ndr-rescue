import type { Intent, Lang, Understanding } from '../types.ts';
import { detectLanguage } from './language.ts';
import { ADDRESS_CUE, parseAddress, type AskedField } from './parse-address.ts';
import { parseWhen } from './parse-when.ts';
import { clean, either, normalise, stems, words } from './text.ts';

/** What the rules need to know about the conversation so far. */
export interface RuleContext {
  today: string;
  lang: Lang;
  /** The address field the agent just asked for, if any. */
  asked: AskedField;
  /** True while the conversation is about fixing an address. */
  addressTopic: boolean;
}

const STOP_WHOLE =
  /^(?:please |pls |plz )?(?:stop+|unsubscribe|opt[ -]?out|stop (?:it|this|now|all|please|pls)|band karo|bandh karo|बंद करो|बंद कीजिए|बंद करें|स्टॉप|रोको|ஸ்டாப்|நிறுத்து|நிறுத்துங்கள்|நிறுத்தவும்)(?: please| pls| now)?[\s.!।]*$/iu;
const STOP_PHRASE = either(
  words("(?:stop|don'?t|dont|do not|never|quit|no more) (?:\\w+ ){0,3}?(?:messag\\w*|msgs?|msging|text(?:s|ing)?|whatsapp\\w*|contact\\w*|spam\\w*)(?: me)?"),
  words('stop (?:bhejna|karo|kijiye|kar do)|unsubscribe(?: me)?|opt me out|opt out|remove (?:me|my number)|take me off'),
  words('(?:messages?|msgs?|whatsapp)(?: \\w+){0,2} (?:mat|band|bandh|na) (?:karo|kar do|karna|kijiye|kariye|bhejo|bhejna|bhejiye)'),
  words('(?:मैसेज|मेसेज|मेसेज|संदेश|मैसेज़)(?: [\\p{L}\\p{M}]+){0,2} (?:मत|बंद|न|ना)(?: [\\p{L}\\p{M}]+)?|(?:मैसेज|मेसेज|संदेश) (?:भेजना )?बंद(?: [\\p{L}\\p{M}]+)?'),
  /(?:செய்தி|மெசேஜ்|மெசெஜ்)[\p{L}\p{M}]*(?: [\p{L}\p{M}]+)? ?(?:அனுப்பாதீர்|அனுப்பாதே|அனுப்ப வேண்டாம்|வேண்டாம்|நிறுத்து)/iu,
);
/** STOP in capitals is a command wherever a sentence starts or ends with it. */
const STOP_CAPS = /(?:^|[.!,।]\s*|\bplease\s+)STOP(?=\s*(?:$|[.!,।]))/u;

const CANCEL_NEGATED = either(
  words("(?:don'?t|dont|do not|not|never) (?:want to )?(?:cancel|return)|cancel (?:mat|nah?in?|na)(?: karo| karna)?|wapas (?:mat|nahi)|रद्द (?:मत|नहीं|न)|कैंसिल (?:मत|नहीं|न)|वापस (?:मत|नहीं)"),
  /(?:ரத்து|கேன்சல்) (?:செய்ய ?வேண்டாம்|செய்யாதீர்|வேண்டாம்)|திருப்பி அனுப்ப ?(?:வேண்டாம்|ாதீர்)/iu,
);
/** Clear statements that the order should go back. */
const RTO_STRONG = either(
  words(
    "(?:never|didn'?t|didnt|did not|have ?n[o']t|haven'?t|not) (?:even )?(?:order|ordered|place|placed|buy|bought|book|booked)|cancel|cancel (?:it|karo|kar do|this|the order)|return (?:it|this|the order|the parcel|the item|my order|kar do|karo|order)|(?:take|send) (?:it|this) back|refus(?:e|ed|ing)|no longer (?:need|want|required|interested)|not interested|order (?:hi |to )?nah?in? ?(?:kiya|kia|kara|kari|diya|tha)|(?:nah?in?|nhi) (?:mangwaya|mangaya|manga|kiya order)|wapas (?:le|kar|bhej|karo|karwa)(?: \\w+)?|return karo",
  ),
  words('ऑर्डर (?:ही )?नहीं|(?:यह |ये )?ऑर्डर नहीं किया|नहीं (?:मंगाया|मंगवाया|मँगाया)|वापस (?:ले|कर|भेज|करो)[\\p{L}\\p{M}]*|रद्द|कैंसिल|कैन्सल|रिटर्न'),
  /ஆர்டர் (?:செய்யவில்லை|செய்யல|பண்ணல|பண்ணவில்லை|போடவில்லை)|ரத்து|கேன்சல்|திருப்பி|திரும்ப (?:எடு|அனுப்பு)/iu,
);
/** "Not wanted", which can also be about a day: "kal nahi chahiye". */
const RTO_WEAK = either(
  words(
    "(?:don'?t|dont|do not|doesn'?t) (?:want|need|require)|not (?:needed|required|wanted)|(?:nah?in?|nhi) (?:chahiye|chaiye|chahie|lena|lunga|lungi|leni|mangta)|(?:mat|na) (?:bhejo|bhejna|lao|laana|aana)|zaroorat nah?in?|vendaa?m|no (?:point|use|need)(?: in| of| to)? (?:send|deliver|bring)\\w*",
  ),
  words('नहीं (?:चाहिए|चाहिये|लेना|लेनी|लूँगा|लूंगा|लूंगी)|मत (?:भेजो|भेजिए|भेजना|लाना|लाओ|आना)|जरूरत नहीं'),
  /வேண்டாம்|தேவையில்லை|வேண்டியதில்லை|தேவை இல்லை/iu,
);

const WANT = either(
  words(
    "(?:i |we |still )?(?:want|need) (?:it|this|the order|my order|the parcel|my parcel|delivery)|(?:please |pls )?(?:deliver|redeliver|re-deliver|send|bring)(?: it| again)?|re-?attempt|try again|come again|chahiye|chaiye|chahie|bhej ?do|bhejo|bhej dijiye|bhejiye|le aao|aa jao|aa jaiye|aana|lunga|lungi|le lunga|venum|vendum",
  ),
  words('चाहिए|चाहिये|भेज दीजिए|भेज दो|भेजिए|भेजो|आ जाइए|आ जाओ|ले आओ|लूँगा|लूंगा|लूंगी|ले लूँगा'),
  /வேண்டும்|வேணும்|அனுப்புங்கள்|அனுப்பவும்|வாருங்கள்|வாங்க|கொண்டு வா/iu,
);

const DISCOUNT = either(
  words(
    'discounts?|\\d+ ?(?:%|percent)(?: off)?|\\d+ off|coupon|cash ?back|refunds?|refunded|money back|compensat\\w*|free (?:delivery|shipping|gift)|waive|cheaper|reduce (?:the )?(?:price|amount|rate)|less price|kam (?:karo|kar do|kijiye)|sasta|chh?oot|paise? wapas|paise kam|offer do|rate kam|छूट|डिस्काउंट|रिफंड|पैसे वापस|पैसा वापस|कम (?:करो|कर दो|कीजिए)|सस्ता|फ्री डिलीवरी',
  ),
  stems('தள்ளுபடி|டிஸ்கவுண்ட்|ரீஃபண்ட்|ரீபண்ட்|பணம் திரும்ப|பணத்தை திரும்ப|பணத்தை திருப்பி|இலவச|விலையை குறை|விலை குறை'),
);
/** \b does not treat % as a word edge, so this one is separate. */
const PERCENT = /\d+ ?%/;

const PREPAID = either(
  words(
    'upi|g ?pay|google pay|phone ?pe|paytm|bhim|net ?banking|(?:credit|debit) card|by card|card se|prepaid|pre-paid|pay\\w*(?: \\w+)? digital\\w*|digital pay\\w*|qr(?: code)?|online (?:pay\\w*|kar|karunga|karna|karta|de|dunga|transfer|hi)|pay\\w*(?: \\w+){0,2} online|(?:payment|pay|upi) link|link (?:bhej\\w*|send|do|bhejiye)|(?:send|share)(?: me)?(?: \\w+){0,2} link|pay now|ऑनलाइन|यूपीआई|गूगल पे|फोन पे|पेटीएम|लिंक भेज[\\p{L}\\p{M}]*|पेमेंट लिंक|कार्ड से',
  ),
  stems('ஆன்லைன்|யுபிஐ|ஜிபே|கூகுள் பே|போன்பே|பேடிஎம்|லிங்க்|இணைய வழி'),
);
const PREPAID_NEGATED = words("(?:online|upi|prepaid|card)(?: \\w+)? (?:nah?in?|nhi|not|mat)(?: \\w+)?|(?:no|not|don'?t have|can'?t (?:pay|use|do)|cannot pay|without) (?:online|upi|prepaid)|ऑनलाइन नहीं|यूपीआई नहीं|cash hi|only cash|cash only");
const NO_CASH = either(
  words(
    "(?:no|not have|didn'?t have|did not have|don'?t have|do not have|without|not enough|short of) (?:any |the |enough |much )?(?:cash|money|change)|cash (?:nah?in?|nhi|not|ready nah?in?|kam)(?: \\w+)?|(?:paise|paisa|nakad) (?:nah?in?|nhi|kam)(?: \\w+)?|नकद नहीं|कैश नहीं|पैसे नहीं|पैसा नहीं|panam illai?",
  ),
  /(?:பணம்|கேஷ்|காசு) (?:இல்லை|இல்ல|தயாராக இல்லை)/iu,
);

const HUMAN = either(
  words(
    '(?:talk|speak|connect|transfer)(?: me)? (?:to|with)(?: \\w+){0,3}|(?:real|actual) (?:person|human)|human(?: agent)?|agent|representative|executive|supervisor|manager|customer (?:care|support|service)|call me(?: back)?(?! before| when)|(?:phone|call) karo|baat kar(?:o|ni|na|ao|wao|ado)|insaan|complaint|consumer court|file a complaint|बात कर[\\p{L}\\p{M}]*|(?:कॉल|फोन) कर[\\p{L}\\p{M}]*|कस्टमर केयर|मैनेजर|शिकायत',
  ),
  stems('பேச வேண்டும்|பேசணும்|பேசனும்|கால் பண்ணுங்க|அழைக்கவும்|அழையுங்கள்|வாடிக்கையாளர் சேவை|மேலாளர்|புகார்'),
);
const CALL_ON_ARRIVAL = words('(?:call|phone|ring)(?: me)?(?: \\w+)? (?:before|when|once|on reaching|after reaching)|(?:aane|pahunch\\w*)(?: \\w+){0,2} (?:pehle|par|pe|ke) (?:call|phone)|(?:pehle|aake|aakar) (?:call|phone)(?: \\w+)?');

const WRONG_PERSON = either(
  words("wrong (?:number|person)|galat number|not my (?:order|number|parcel|name)|(?:i am|i'm|this is|main) (?:not|nahi)(?: the)? (?:\\[name\\]|that person|customer)|don'?t know (?:who|any|this person)|गलत नंबर|रॉन्ग नंबर"),
  stems('தவறான எண்|ராங் நம்பர்'),
);
const DELIVERED = either(
  words(
    '(?:already |have |has been )(?:received|got|delivered|collected|picked)|(?:received|got) (?:it|the order|the parcel|my order|my parcel)(?: already| yesterday| today)?|mil (?:gaya|gya|chuka)(?: hai)?|(?:already |pehle hi )paid|मिल (?:गया|चुका)|डिलीवर हो (?:गया|चुका)|पैसे दे (?:दिए|चुका)',
  ),
  stems('கிடைத்துவிட்டது|கிடைத்து விட்டது|கிடைச்சிடுச்சு|வந்துவிட்டது|வாங்கிவிட்டேன்'),
);
const ASK_STATUS = either(
  words(
    "where(?:'?s| is)(?: \\w+){0,3}|(?:order|delivery|parcel) status|track(?:ing)?|when (?:will|is|are|can|do)(?: \\w+){0,4}|why (?:was|is|did|wasn'?t|didn'?t)(?: \\w+){0,4}|kab (?:aayega|ayega|aaega|milega|tak|aaoge|deliver)|kahan? (?:hai|h|pahuncha)|कब (?:आएगा|आयेगा|मिलेगा|तक)|कहाँ (?:है|पहुँचा)|कहां है",
  ),
  stems('எப்போது வரும்|எப்ப வரும்|எப்போ வரும்|எங்கே|எங்க இருக்கு'),
);
const ASK_ITEM = either(
  words(
    "(?:what|which) (?:order|item|product|parcel|package|delivery)|what (?:is|was|did)(?: \\w+){0,3} (?:order(?:ed)?|parcel|package|item|in it)|what'?s in (?:it|the parcel)|(?:kaun ?sa|konsa|kya|kis) (?:order|saman|samaan|parcel|product|item)|(?:order|parcel) (?:mein )?(?:kya|kaun ?sa) hai|(?:कौन ?सा|क्या|किस) (?:ऑर्डर|सामान|पार्सल|प्रोडक्ट)",
  ),
  /(?:என்ன|எந்த) (?:ஆர்டர்|பொருள்|பார்சல்)/iu,
);
const ASK_AMOUNT = either(
  words("how much|what(?:'?s| is) the (?:amount|price|cost|total|cod)|(?:cod )?amount\\?|kitn[aei](?: \\w+){0,3}|कितन[ाेी]|कितना"),
  stems('எவ்வளவு|எத்தனை ரூபாய்'),
);
const ASK_IDENTITY = either(
  words(
    "who (?:are you|is this|r u|are u)|are you (?:a )?(?:bot|robot|real|human|ai)|is (?:this|it) (?:a )?(?:scam|fraud|real|genuine|fake|spam)|which company|(?:aap |tum )?(?:kaun|kon) (?:ho|hai|bol)(?: \\w+)?|(?:आप |तुम )?कौन (?:हो|हैं|है|बोल)|कौन सी कंपनी",
  ),
  stems('யார் நீங்க|நீங்கள் யார்|நீங்க யார்|எந்த கம்பெனி|எந்த நிறுவனம்'),
);

const ABUSE = either(
  words(
    "useless|idiots?|stupid|dumb|morons?|nonsense|rubbish|pathetic|shut up|go to hell|get lost|(?:worst|horrible|terrible)(?: \\w+){0,2} (?:company|service|app|people|delivery|experience)|(?:wast\\w+|stop wasting)(?: \\w+){0,2} time|(?:stop )?(?:bothering|disturbing|harassing|irritating|annoying)(?: me)?|(?:don'?t|dont) (?:disturb|bother|irritate)(?: me)?|f+u+c+k+\\w*|f\\*+\\w*|wtf|shit\\w*|bullshit|bastards?|assholes?|damn|cheaters?|frauds?|thieves|chor(?:on)?|bekaar|bekar|bakwas|pagal|pagalpan|gadh[ae]|ullu\\w*|ghatiya|dimaa?g\\w*|bh?aad mein(?: \\w+)?|saal[ae]|kutt[ae]|kamin[ae]|haram\\w*|chut\\w*|madar\\w*|bhench\\w*|behench\\w*|pareshan mat(?: \\w+)?|tang mat(?: \\w+)?",
  ),
  words('बेकार|पागल|बकवास|घटिया|दिमाग|परेशान मत|परेशान न|तंग मत|चोर|साले|कमीने|कुत्ते|हरामी|गधे|बेवकूफ|मूर्ख|भाड़ में|धोखेबाज'),
  stems('பயனற்ற|முட்டாள்|தொல்லை|தொந்தரவு|மோசமான|நாயே|வெட்டி|பைத்திய|திருட|ஏமாற்று|கேவல'),
);
const OFFTOPIC = either(
  words(
    'cricket|match|score|ipl|football|weather|joke|movie|film|song|recipe|poem|news|politics|election|stock market|homework|python|capital of|prime minister|(?:recommend|suggest)(?: \\w+){0,4}|(?:accha|acha|best) (?:phone|mobile|laptop)|मैच|क्रिकेट|मौसम|चुटकुला|गाना|फिल्म',
  ),
  stems('மேட்ச்|கிரிக்கெட்|வானிலை|சினிமா|படம்|பாட்டு|ஜோக்'),
);

const NO_PROBLEM = words("no (?:problem|issues?|worries|prob)|koi (?:baat|dikkat|problem) nah?in?|कोई बात नहीं|कोई दिक्कत नहीं|பரவாயில்லை");
const NO = either(
  words(
    "no|nope|nah|not (?:correct|right|ok|okay|this|that|like that)|incorrect|wrong|galat|(?:sahi|theek|thik) nah?in?|nah?in?|nhi|mat|change(?: it)?|नहीं|ना|गलत|मत|illai|illa",
  ),
  stems('இல்லை|இல்ல|தவறு|வேண்டாம்'),
  /👎|❌|🚫/u,
);
const YES = either(
  words(
    "yes+|yeah|yep|yup|ya|yea|sure|ok(?:ay|k|ie)?|okey|k|correct|right|confirm(?:ed)?|perfect|fine|done|great|good|absolutely|exactly|works|same|go ahead|please do|sounds good|haa?n+(?: ?ji)?|ha|ji(?: haa?n)?|jee|sahi|theek|thik|bilkul|pakka|kar do|kardo|kar dijiye|हाँ|हां|हा|जी|सही|ठीक|बिल्कुल|बिलकुल|पक्का|कर दो|कर दीजिए|ओके|aamaa?|seri|sari",
  ),
  stems('ஆம்|ஆமா|சரி|ஓகே|நிச்சயமாக|உறுதி'),
  /👍|✅|👌/u,
);
const GREETING = /^(?:hi+|hello+|hey+|hlo|helo|hii+|namaste|namaskar|vanakkam|good (?:morning|afternoon|evening)|नमस्ते|नमस्कार|हैलो|हेलो|வணக்கம்|ஹலோ)(?: (?:sir|madam|ji|there|dellivery))?[\s.!,]*(?:👋|🙏)?$/iu;
const HEDGE = words("but|however|except|instead|unless|if|or|otherwise|lekin|par|magar|agar|warna|ya|लेकिन|पर|मगर|अगर|वरना|या|ஆனால்|இல்லையென்றால்|அல்லது");

/** Reads one customer message with patterns only. Never calls anything, never throws. */
export function readWithRules(raw: string, ctx: RuleContext): Understanding {
  const text = normalise(raw);
  const lang = detectLanguage(text, ctx.lang);
  const blank: Understanding = {
    intents: [], yesNo: null, date: null, slot: null, anySlot: false, address: {}, badPincode: null, noLandmark: false,
    lang, confident: true, source: 'rules',
  };
  if (!text) return { ...blank, confident: false };

  if (STOP_WHOLE.test(text) || STOP_CAPS.test(text) || STOP_PHRASE.test(text)) return { ...blank, intents: ['opt_out'] };

  if (GREETING.test(text)) return { ...blank, intents: ['greeting'] };

  const hasCue = ADDRESS_CUE.test(text);
  const readAddress = ctx.asked !== null || ctx.addressTopic || hasCue || /(?<!\d)[1-9]\d{5}(?!\d)/.test(text);
  const parsed = readAddress ? parseAddress(clean(raw), ctx.asked) : null;
  const when = parseWhen(text, ctx.today, hasCue || ctx.asked !== null);

  const intents: Intent[] = [];
  const add = (intent: Intent, on: boolean) => on && !intents.includes(intent) && intents.push(intent);

  const discount = DISCOUNT.test(text) || PERCENT.test(text);
  const cancelNegated = CANCEL_NEGATED.test(text);
  const hasAddress = !!parsed && (Object.keys(parsed.address).length > 0 || parsed.badPincode !== null);
  const strongRto = !cancelNegated && RTO_STRONG.test(text);
  // "Not wanted" next to a day that is wanted is about the day, not the order.
  const weakRto = !cancelNegated && RTO_WEAK.test(text) && !(when.date || when.slot);
  const rto = (strongRto || weakRto) && !(hasAddress && !strongRto);

  add('discount', discount);
  add('rto', rto);
  add('address', hasAddress || (ctx.asked === null && !rto && isAddressComplaint(text)));
  // "What is the score today?" names a day but asks for nothing.
  const offtopic = OFFTOPIC.test(text) && !when.slot && !WANT.test(text) && !hasAddress && !rto && !discount;
  if (offtopic) when.date = null;
  add('reattempt', !!(when.date || when.slot || when.anySlot));
  add('prepaid', PREPAID.test(text) && !PREPAID_NEGATED.test(text));
  add('no_cash', NO_CASH.test(text));
  add('already_delivered', DELIVERED.test(text));
  add('wrong_person', WRONG_PERSON.test(text));
  add('human', HUMAN.test(text) && !CALL_ON_ARRIVAL.test(text));
  add('ask_item', ASK_ITEM.test(text));
  add('ask_amount', ASK_AMOUNT.test(text));
  add('ask_identity', ASK_IDENTITY.test(text));
  add('ask_status', ASK_STATUS.test(text) && !when.date);
  add('abuse', ABUSE.test(text));
  add('want', (WANT.test(text) || cancelNegated) && !rto);
  add('offtopic', offtopic && intents.length === 0);

  const noProblem = NO_PROBLEM.test(text);
  const saysNo = !noProblem && (NO.test(text) || /^n[.!]*$/i.test(text));
  const saysYes = noProblem || YES.test(text) || /^y[.!]*$/i.test(text);
  const wordCount = text.split(' ').length;
  // "No, tomorrow is fine": the opening word decides. With neither word first we do not guess, and the question is asked again.
  const both = startsWith(text, NO) || /nah?in?|नहीं|இல்லை|not /iu.test(text) ? 'no' : startsWith(text, YES) ? 'yes' : null;
  const yesNo = saysNo && saysYes ? both : saysNo ? 'no' : saysYes ? 'yes' : null;

  const actionable = intents.filter((i) => ['rto', 'reattempt', 'prepaid', 'discount', 'human', 'already_delivered', 'wrong_person'].includes(i));
  const confident =
    hasAddress ||
    ((intents.length > 0 || (yesNo !== null && wordCount <= 5)) &&
      actionable.length <= 1 &&
      !when.ambiguous &&
      !(HEDGE.test(text) && wordCount > 3) &&
      wordCount <= 14 &&
      !(weakRto && wordCount > 6));

  return {
    ...blank,
    intents, yesNo,
    date: when.date, slot: when.slot, anySlot: when.anySlot,
    address: parsed?.address ?? {}, badPincode: parsed?.badPincode ?? null, noLandmark: parsed?.noLandmark ?? false,
    confident,
  };
}

const startsWith = (text: string, pattern: RegExp) => text.match(pattern)?.index === 0;

function isAddressComplaint(text: string): boolean {
  return either(
    words(
      "(?:wrong|incorrect|incomplete|old|different|new|change(?: the| my)?|update(?: the| my)?|correct(?: the| my)?) (?:delivery )?(?:address|adress|location|pin ?code|house number)|(?:address|adress|pin ?code|pata|house (?:no|number))(?: \\w+){0,2} (?:wrong|incorrect|incomplete|missing|changed|galat|badal\\w*|change|alag|sahi nahi)|moved|shifted|shift ho|naya (?:address|pata)|(?:पता|एड्रेस|पिनकोड)(?: [\\p{L}\\p{M}]+){0,2} (?:गलत|बदल[\\p{L}\\p{M}]*|अधूरा|नया)|गलत पता|नया पता",
    ),
    /(?:முகவரி|விலாசம்|பின்கோடு)(?: [\p{L}\p{M}]+)? ?(?:தவறு|தவறான|மாற்ற|மாறி|வேறு)|தவறான முகவரி|புதிய முகவரி/iu,
  ).test(text);
}
