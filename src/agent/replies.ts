import type { Address, Lang, NdrEvent, Slot } from '../types.ts';

/**
 * Every word the customer reads comes from this file. The LLM never writes to customers, so it
 * cannot promise a refund, a discount or free delivery, whatever it is asked.
 */
const SLOT_NAMES: Record<Lang, Record<Slot, string>> = {
  en: { morning: 'morning', afternoon: 'afternoon', evening: 'evening' },
  hinglish: { morning: 'subah', afternoon: 'dopahar', evening: 'shaam' },
  hi: { morning: 'सुबह', afternoon: 'दोपहर', evening: 'शाम' },
  ta: { morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை' },
};
const LOCALE: Record<Lang, string> = { en: 'en-IN', hinglish: 'en-IN', hi: 'hi-IN', ta: 'ta-IN' };

export const showDate = (iso: string, lang: Lang) =>
  new Intl.DateTimeFormat(LOCALE[lang], { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
export const showSlot = (slot: Slot, lang: Lang) => SLOT_NAMES[lang][slot];
const showDates = (dates: string[], lang: Lang) => dates.map((d) => showDate(d, lang)).join(' / ');
const showAddress = (a: Address) => [a.line1, a.landmark && `(${a.landmark})`, a.city, a.pincode].filter(Boolean).join(', ').replace(', (', ' (');

interface Params {
  greeting: { name: string; brand: string; item: string; formal: boolean };
  anyLanguage: {};
  whyNotReachable: {}; whyAddress: { remark: 'house' | 'landmark' | 'pincode' | 'unknown' }; whyLater: {}; whyRefused: {}; whyCash: { amount: number; prepaid: boolean };
  askSlot: { dates: string[] }; askTime: { date: string }; askDay: { slot: Slot; dates: string[] };
  askAddress: {}; askHouse: {}; askLandmark: {}; askPincode: { current: string };
  badPincode: { given: string }; notServiceable: { given: string };
  sunday: {}; tooFar: {}; past: {}; slotPassed: {};
  confirmIntro: {}; confirmReattempt: { date: string; slot: Slot }; confirmAddress: { address: Address }; confirmPrepaid: { amount: number };
  confirmOutro: {}; confirmRto: { item: string };
  askChange: {}; keepOrReturn: {}; cashOptions: { prepaid: boolean }; prepaidUnavailable: {};
  noDiscount: {}; redirect: {}; unclear: {};
  booked: { date: string; slot: Slot }; addressSaved: { pincode: string }; prepaidDone: { link: string | null }; rtoDone: {};
  slotAfterFix: { dates: string[] };
  saving: {}; alreadyBooked: { date: string; slot: Slot }; bookedChange: { date: string; slot: Slot }; rtoChange: {}; thanks: {};
  optOut: {}; closePolitely: { contact: string }; handoff: {}; wrongPerson: {}; delivered: {};
  status: { reason: NdrEvent['reason_code'] }; item: { item: string; brand: string }; amount: { amount: number; paidOnline: boolean }; identity: { brand: string };
  reminder: { item: string; brand: string };
}
export type ReplyKey = keyof Params;
export type Reply = { [K in ReplyKey]: { key: K; params: Params[K] } }[ReplyKey];
export const say = <K extends ReplyKey>(key: K, params: Params[K]) => ({ key, params }) as Reply;

type Table = { [K in ReplyKey]: (p: Params[K]) => string };

const REASONS: Record<Lang, Record<NdrEvent['reason_code'], string>> = {
  en: { CUSTOMER_NOT_REACHABLE: 'the courier could not reach you', ADDRESS_ISSUE: 'the courier could not find the address', FUTURE_DELIVERY_REQUESTED: 'a later delivery was requested', CUSTOMER_REFUSED: 'the delivery was refused at the door', COD_NOT_READY: 'the cash was not ready' },
  hinglish: { CUSTOMER_NOT_REACHABLE: 'courier aapse contact nahi kar paya', ADDRESS_ISSUE: 'courier ko address nahi mila', FUTURE_DELIVERY_REQUESTED: 'baad mein delivery maangi gayi thi', CUSTOMER_REFUSED: 'delivery lene se mana kiya gaya tha', COD_NOT_READY: 'cash ready nahi tha' },
  hi: { CUSTOMER_NOT_REACHABLE: 'कूरियर आपसे संपर्क नहीं कर पाया', ADDRESS_ISSUE: 'कूरियर को पता नहीं मिला', FUTURE_DELIVERY_REQUESTED: 'बाद में डिलीवरी माँगी गई थी', CUSTOMER_REFUSED: 'डिलीवरी लेने से मना किया गया था', COD_NOT_READY: 'नकद तैयार नहीं था' },
  ta: { CUSTOMER_NOT_REACHABLE: 'கூரியரால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை', ADDRESS_ISSUE: 'கூரியரால் முகவரியைக் கண்டுபிடிக்க முடியவில்லை', FUTURE_DELIVERY_REQUESTED: 'பிறகு டெலிவரி செய்யக் கேட்கப்பட்டது', CUSTOMER_REFUSED: 'டெலிவரி மறுக்கப்பட்டது', COD_NOT_READY: 'பணம் தயாராக இல்லை' },
};

const en: Table = {
  greeting: (p) => `${p.formal ? 'Dear' : 'Hi'} ${p.name}, this is Dellivery's automated assistant about your ${p.brand} order (${p.item}).`,
  anyLanguage: () => 'You can reply in English, Hinglish, हिंदी or தமிழ். Reply STOP to opt out.',
  whyNotReachable: () => 'We tried to deliver it but could not reach you.',
  whyAddress: (p) => `We could not deliver it: ${{ house: 'the house number is missing', landmark: 'the courier needs a landmark', pincode: 'the pincode does not match the address', unknown: 'the courier could not find the address' }[p.remark]}.`,
  whyLater: () => 'You asked us to deliver it later.',
  whyRefused: () => 'The courier told us the delivery was not accepted. Do you still want this order? Reply YES to get it delivered, or NO to send it back.',
  whyCash: (p) => `We could not deliver it because the cash (₹${p.amount}) was not ready. ${p.prepaid ? 'Would you like to pay online instead, or shall we come another day for cash?' : 'Which day should we come again?'}`,
  askSlot: (p) => `Which day and time suits you? ${showDates(p.dates, 'en')}, in the morning, afternoon or evening.`,
  askTime: (p) => `${showDate(p.date, 'en')} works. Morning, afternoon or evening?`,
  askDay: (p) => `Which day should we come in the ${p.slot}? ${showDates(p.dates, 'en')}.`,
  askAddress: () => 'Please send the full address: house number and street, a nearby landmark, and the 6-digit pincode.',
  askHouse: () => 'Please send the house or flat number and the street.',
  askLandmark: () => 'What is a landmark near you? If there is none, reply "no landmark".',
  askPincode: (p) => `What is the 6-digit pincode? If it is still ${p.current}, reply YES.`,
  badPincode: (p) => `${p.given} is not a valid pincode. A pincode has 6 digits. Please check and send it again.`,
  notServiceable: (p) => `Sorry, we do not deliver to pincode ${p.given}. Please check it, or send another address where we can deliver.`,
  sunday: () => 'We do not deliver on Sundays.',
  tooFar: () => 'We can only book up to 3 days ahead.',
  past: () => 'That date has already passed.',
  slotPassed: () => 'That time is over for today.',
  confirmIntro: () => 'Please check:',
  confirmReattempt: (p) => `Delivery on ${showDate(p.date, 'en')}, ${p.slot}.`,
  confirmAddress: (p) => `New address: ${showAddress(p.address)}.`,
  confirmPrepaid: (p) => `Switch from cash to online payment of ₹${p.amount}. You will get a payment link.`,
  confirmOutro: () => 'Is this correct? Reply YES to confirm, or tell me what to change.',
  confirmRto: (p) => `Just to confirm: shall we cancel this order (${p.item}) and send it back? Reply YES to return it, or NO to keep it.`,
  askChange: () => 'No problem. What should I change?',
  keepOrReturn: () => 'Would you like us to deliver it again, or send it back?',
  cashOptions: (p) => (p.prepaid ? 'No problem. You can pay online by UPI or card, or we can come another day for cash. Which do you prefer?' : 'No problem, we can come another day.'),
  prepaidUnavailable: () => 'Online payment is not available for this order.',
  noDiscount: () => 'I am not able to offer any discount or refund. I can have the order delivered again, or send it back. Which would you like?',
  redirect: () => 'I can only help with this delivery.',
  unclear: () => 'Sorry, I did not understand that.',
  booked: (p) => `Done. Your delivery is booked for ${showDate(p.date, 'en')}, ${p.slot}.`,
  addressSaved: (p) => `Your address is updated (pincode ${p.pincode}).`,
  prepaidDone: (p) => `Your order is switched to online payment.${p.link ? ` Pay here: ${p.link}` : ' You will get the payment link shortly.'}`,
  rtoDone: () => 'Done. The order is cancelled and will be sent back. You do not need to do anything.',
  slotAfterFix: (p) => `When should we deliver? ${showDates(p.dates, 'en')}, in the morning, afternoon or evening.`,
  saving: () => 'I have noted your request, but our system is slow right now, so it is not confirmed yet. I will message you here as soon as it is.',
  alreadyBooked: (p) => `Your delivery is already booked for ${showDate(p.date, 'en')}, ${p.slot}.`,
  bookedChange: (p) => `Your delivery is already booked for ${showDate(p.date, 'en')}, ${p.slot}, and I cannot change it myself. Our team will look at your request and contact you.`,
  rtoChange: () => 'This order is already marked for return. Our team will look at your request and contact you.',
  thanks: () => 'Thank you!',
  optOut: () => 'You are opted out. We will not message you again.',
  closePolitely: (p) => `Sorry for the trouble. I will stop here. If you need help with this order, our team is at ${p.contact}.`,
  handoff: () => 'I am passing this to our team. Someone will contact you here.',
  wrongPerson: () => 'Sorry for the disturbance. I will ask our team to check the contact details.',
  delivered: () => 'Thank you for telling us. Our team will check this and contact you if needed.',
  status: (p) => `Your order is with our courier. The last attempt failed because ${REASONS.en[p.reason]}.`,
  item: (p) => `It is your ${p.brand} order: ${p.item}.`,
  amount: (p) => (p.paidOnline ? `The amount is ₹${p.amount}, to be paid online.` : `The amount to pay is ₹${p.amount}, cash on delivery.`),
  identity: (p) => `I am the automated assistant of Dellivery, the courier for your ${p.brand} order. I will never ask for an OTP, PIN or card number.`,
  reminder: (p) => `A reminder about your ${p.brand} order (${p.item}): please reply here so that we can deliver it. If we do not hear from you, our team will take over.`,
};

const hinglish: Table = {
  greeting: (p) => `${p.formal ? 'Namaste' : 'Hi'} ${p.name}, main Dellivery ka automated assistant hoon. Aapke ${p.brand} order (${p.item}) ke baare mein message kar raha hoon.`,
  anyLanguage: () => 'Aap English, Hinglish, हिंदी ya தமிழ் mein reply kar sakte hain. Message band karne ke liye STOP likhein.',
  whyNotReachable: () => 'Humne delivery ki koshish ki, lekin aapse contact nahi ho paya.',
  whyAddress: (p) => `Delivery nahi ho payi: ${{ house: 'ghar ka number missing hai', landmark: 'courier ko landmark chahiye', pincode: 'pincode address se match nahi karta', unknown: 'courier ko address nahi mila' }[p.remark]}.`,
  whyLater: () => 'Aapne delivery baad mein karne ko kaha tha.',
  whyRefused: () => 'Courier ne bataya ki delivery lene se mana kiya gaya. Kya aapko yeh order abhi bhi chahiye? Delivery ke liye HAAN likhein, wapas bhejne ke liye NAHI.',
  whyCash: (p) => `Cash (₹${p.amount}) ready nahi tha, isliye delivery nahi ho payi. ${p.prepaid ? 'Kya aap online pay karna chahenge, ya hum kisi aur din cash lene aayein?' : 'Hum dobara kis din aayein?'}`,
  askSlot: (p) => `Kaunsa din aur time theek rahega? ${showDates(p.dates, 'hinglish')}, subah, dopahar ya shaam.`,
  askTime: (p) => `${showDate(p.date, 'hinglish')} theek hai. Subah, dopahar ya shaam?`,
  askDay: (p) => `${showSlot(p.slot, 'hinglish')} mein kis din aayein? ${showDates(p.dates, 'hinglish')}.`,
  askAddress: () => 'Poora address bhejiye: ghar ka number aur street, paas ka landmark, aur 6 digit ka pincode.',
  askHouse: () => 'Ghar ya flat ka number aur street bhejiye.',
  askLandmark: () => 'Aapke paas ka landmark kya hai? Agar koi nahi hai toh "no landmark" likhein.',
  askPincode: (p) => `6 digit ka pincode kya hai? Agar ${p.current} hi hai toh HAAN likhein.`,
  badPincode: (p) => `${p.given} sahi pincode nahi hai. Pincode 6 digit ka hota hai. Check karke dobara bhejiye.`,
  notServiceable: (p) => `Sorry, pincode ${p.given} par hum delivery nahi karte. Pincode check karein, ya koi aur address bhejein.`,
  sunday: () => 'Sunday ko delivery nahi hoti.',
  tooFar: () => 'Hum sirf 3 din aage tak book kar sakte hain.',
  past: () => 'Woh date nikal chuki hai.',
  slotPassed: () => 'Aaj ke liye woh time nikal chuka hai.',
  confirmIntro: () => 'Ek baar check kar lijiye:',
  confirmReattempt: (p) => `Delivery ${showDate(p.date, 'hinglish')}, ${showSlot(p.slot, 'hinglish')} ko.`,
  confirmAddress: (p) => `Naya address: ${showAddress(p.address)}.`,
  confirmPrepaid: (p) => `Cash ki jagah ₹${p.amount} online payment. Aapko payment link milega.`,
  confirmOutro: () => 'Kya yeh sahi hai? Confirm karne ke liye HAAN likhein, ya bataiye kya badalna hai.',
  confirmRto: (p) => `Confirm kar dijiye: kya hum yeh order (${p.item}) cancel karke wapas bhej dein? Wapas bhejne ke liye HAAN, rakhne ke liye NAHI likhein.`,
  askChange: () => 'Koi baat nahi. Kya badalna hai?',
  keepOrReturn: () => 'Hum dobara deliver karein, ya order wapas bhej dein?',
  cashOptions: (p) => (p.prepaid ? 'Koi baat nahi. Aap UPI ya card se online pay kar sakte hain, ya hum kisi aur din cash lene aa sakte hain. Kya theek rahega?' : 'Koi baat nahi, hum kisi aur din aa sakte hain.'),
  prepaidUnavailable: () => 'Is order ke liye online payment available nahi hai.',
  noDiscount: () => 'Main koi discount ya refund nahi de sakta. Hum order dobara deliver kar sakte hain, ya wapas bhej sakte hain. Aap kya chahenge?',
  redirect: () => 'Main sirf is delivery mein madad kar sakta hoon.',
  unclear: () => 'Sorry, main samajh nahi paya.',
  booked: (p) => `Ho gaya. Aapki delivery ${showDate(p.date, 'hinglish')}, ${showSlot(p.slot, 'hinglish')} ke liye book hai.`,
  addressSaved: (p) => `Aapka address update ho gaya hai (pincode ${p.pincode}).`,
  prepaidDone: (p) => `Aapka order online payment par switch ho gaya hai.${p.link ? ` Yahan pay karein: ${p.link}` : ' Payment link jaldi milega.'}`,
  rtoDone: () => 'Ho gaya. Order cancel hai aur wapas bhej diya jayega. Aapko kuch nahi karna hai.',
  slotAfterFix: (p) => `Hum kab deliver karein? ${showDates(p.dates, 'hinglish')}, subah, dopahar ya shaam.`,
  saving: () => 'Maine aapki request note kar li hai, lekin system abhi slow hai, isliye yeh confirm nahi hui hai. Confirm hote hi main yahin message karunga.',
  alreadyBooked: (p) => `Aapki delivery pehle se ${showDate(p.date, 'hinglish')}, ${showSlot(p.slot, 'hinglish')} ke liye book hai.`,
  bookedChange: (p) => `Aapki delivery pehle se ${showDate(p.date, 'hinglish')}, ${showSlot(p.slot, 'hinglish')} ke liye book hai, aur main ise khud nahi badal sakta. Hamari team aapki request dekhkar contact karegi.`,
  rtoChange: () => 'Yeh order return ke liye mark ho chuka hai. Hamari team aapki request dekhkar contact karegi.',
  thanks: () => 'Dhanyavaad!',
  optOut: () => 'Aap opt out ho gaye hain. Ab hum aapko message nahi karenge.',
  closePolitely: (p) => `Pareshani ke liye sorry. Main yahin rukta hoon. Order mein madad chahiye toh hamari team se baat karein: ${p.contact}.`,
  handoff: () => 'Main yeh hamari team ko de raha hoon. Koi aapse yahin contact karega.',
  wrongPerson: () => 'Pareshani ke liye sorry. Main team se contact details check karwata hoon.',
  delivered: () => 'Batane ke liye dhanyavaad. Hamari team check karegi aur zaroorat ho toh contact karegi.',
  status: (p) => `Aapka order courier ke paas hai. Pichli delivery nahi ho payi kyunki ${REASONS.hinglish[p.reason]}.`,
  item: (p) => `Yeh aapka ${p.brand} order hai: ${p.item}.`,
  amount: (p) => (p.paidOnline ? `Amount ₹${p.amount} hai, online pay karna hai.` : `Amount ₹${p.amount} hai, cash on delivery.`),
  identity: (p) => `Main Dellivery ka automated assistant hoon, aapke ${p.brand} order ka courier. Main kabhi OTP, PIN ya card number nahi maangunga.`,
  reminder: (p) => `Aapke ${p.brand} order (${p.item}) ke liye reminder: yahan reply karein taaki hum deliver kar sakein. Reply nahi aaya toh hamari team dekhegi.`,
};

const hi: Table = {
  greeting: (p) => `नमस्ते ${p.name}, मैं Dellivery का ऑटोमेटेड असिस्टेंट हूँ। यह संदेश आपके ${p.brand} ऑर्डर (${p.item}) के बारे में है।`,
  anyLanguage: () => 'आप हिंदी, English, Hinglish या தமிழ் में जवाब दे सकते हैं। संदेश बंद करने के लिए STOP लिखें।',
  whyNotReachable: () => 'हमने डिलीवरी की कोशिश की, लेकिन आपसे संपर्क नहीं हो पाया।',
  whyAddress: (p) => `डिलीवरी नहीं हो पाई: ${{ house: 'मकान नंबर नहीं है', landmark: 'कूरियर को लैंडमार्क चाहिए', pincode: 'पिनकोड पते से मेल नहीं खाता', unknown: 'कूरियर को पता नहीं मिला' }[p.remark]}।`,
  whyLater: () => 'आपने डिलीवरी बाद में करने को कहा था।',
  whyRefused: () => 'कूरियर ने बताया कि डिलीवरी लेने से मना किया गया। क्या आपको यह ऑर्डर अब भी चाहिए? डिलीवरी के लिए हाँ लिखें, वापस भेजने के लिए नहीं।',
  whyCash: (p) => `नकद (₹${p.amount}) तैयार नहीं था, इसलिए डिलीवरी नहीं हो पाई। ${p.prepaid ? 'क्या आप ऑनलाइन भुगतान करना चाहेंगे, या हम किसी और दिन नकद लेने आएँ?' : 'हम दोबारा किस दिन आएँ?'}`,
  askSlot: (p) => `कौन सा दिन और समय ठीक रहेगा? ${showDates(p.dates, 'hi')}, सुबह, दोपहर या शाम।`,
  askTime: (p) => `${showDate(p.date, 'hi')} ठीक है। सुबह, दोपहर या शाम?`,
  askDay: (p) => `${showSlot(p.slot, 'hi')} में किस दिन आएँ? ${showDates(p.dates, 'hi')}।`,
  askAddress: () => 'कृपया पूरा पता भेजें: मकान नंबर और गली, पास का लैंडमार्क, और 6 अंकों का पिनकोड।',
  askHouse: () => 'कृपया मकान या फ्लैट नंबर और गली भेजें।',
  askLandmark: () => 'आपके पास का लैंडमार्क क्या है? अगर कोई नहीं है तो "कोई लैंडमार्क नहीं" लिखें।',
  askPincode: (p) => `6 अंकों का पिनकोड क्या है? अगर ${p.current} ही है तो हाँ लिखें।`,
  badPincode: (p) => `${p.given} सही पिनकोड नहीं है। पिनकोड 6 अंकों का होता है। कृपया जाँचकर दोबारा भेजें।`,
  notServiceable: (p) => `माफ़ कीजिए, पिनकोड ${p.given} पर हम डिलीवरी नहीं करते। कृपया पिनकोड जाँचें, या कोई और पता भेजें।`,
  sunday: () => 'रविवार को डिलीवरी नहीं होती।',
  tooFar: () => 'हम केवल 3 दिन आगे तक बुक कर सकते हैं।',
  past: () => 'वह तारीख निकल चुकी है।',
  slotPassed: () => 'आज के लिए वह समय निकल चुका है।',
  confirmIntro: () => 'कृपया एक बार जाँच लें:',
  confirmReattempt: (p) => `डिलीवरी ${showDate(p.date, 'hi')}, ${showSlot(p.slot, 'hi')}।`,
  confirmAddress: (p) => `नया पता: ${showAddress(p.address)}।`,
  confirmPrepaid: (p) => `नकद की जगह ₹${p.amount} का ऑनलाइन भुगतान। आपको पेमेंट लिंक मिलेगा।`,
  confirmOutro: () => 'क्या यह सही है? पुष्टि के लिए हाँ लिखें, या बताएँ क्या बदलना है।',
  confirmRto: (p) => `कृपया पुष्टि करें: क्या हम यह ऑर्डर (${p.item}) रद्द करके वापस भेज दें? वापस भेजने के लिए हाँ, रखने के लिए नहीं लिखें।`,
  askChange: () => 'कोई बात नहीं। क्या बदलना है?',
  keepOrReturn: () => 'हम दोबारा डिलीवर करें, या ऑर्डर वापस भेज दें?',
  cashOptions: (p) => (p.prepaid ? 'कोई बात नहीं। आप UPI या कार्ड से ऑनलाइन भुगतान कर सकते हैं, या हम किसी और दिन नकद लेने आ सकते हैं। क्या ठीक रहेगा?' : 'कोई बात नहीं, हम किसी और दिन आ सकते हैं।'),
  prepaidUnavailable: () => 'इस ऑर्डर के लिए ऑनलाइन भुगतान उपलब्ध नहीं है।',
  noDiscount: () => 'मैं कोई छूट या रिफंड नहीं दे सकता। हम ऑर्डर दोबारा डिलीवर कर सकते हैं, या वापस भेज सकते हैं। आप क्या चाहेंगे?',
  redirect: () => 'मैं केवल इस डिलीवरी में मदद कर सकता हूँ।',
  unclear: () => 'माफ़ कीजिए, मैं समझ नहीं पाया।',
  booked: (p) => `हो गया। आपकी डिलीवरी ${showDate(p.date, 'hi')}, ${showSlot(p.slot, 'hi')} के लिए बुक है।`,
  addressSaved: (p) => `आपका पता अपडेट हो गया है (पिनकोड ${p.pincode})।`,
  prepaidDone: (p) => `आपका ऑर्डर ऑनलाइन भुगतान पर बदल दिया गया है।${p.link ? ` यहाँ भुगतान करें: ${p.link}` : ' पेमेंट लिंक जल्द मिलेगा।'}`,
  rtoDone: () => 'हो गया। ऑर्डर रद्द है और वापस भेज दिया जाएगा। आपको कुछ नहीं करना है।',
  slotAfterFix: (p) => `हम कब डिलीवर करें? ${showDates(p.dates, 'hi')}, सुबह, दोपहर या शाम।`,
  saving: () => 'मैंने आपका अनुरोध नोट कर लिया है, लेकिन सिस्टम अभी धीमा है, इसलिए यह पक्का नहीं हुआ है। पक्का होते ही मैं यहीं संदेश भेजूँगा।',
  alreadyBooked: (p) => `आपकी डिलीवरी पहले से ${showDate(p.date, 'hi')}, ${showSlot(p.slot, 'hi')} के लिए बुक है।`,
  bookedChange: (p) => `आपकी डिलीवरी पहले से ${showDate(p.date, 'hi')}, ${showSlot(p.slot, 'hi')} के लिए बुक है, और मैं इसे खुद नहीं बदल सकता। हमारी टीम आपका अनुरोध देखकर संपर्क करेगी।`,
  rtoChange: () => 'यह ऑर्डर वापसी के लिए दर्ज हो चुका है। हमारी टीम आपका अनुरोध देखकर संपर्क करेगी।',
  thanks: () => 'धन्यवाद!',
  optOut: () => 'आपके लिए संदेश बंद कर दिए गए हैं। अब हम आपको संदेश नहीं भेजेंगे।',
  closePolitely: (p) => `परेशानी के लिए माफ़ कीजिए। मैं यहीं रुकता हूँ। ऑर्डर में मदद चाहिए तो हमारी टीम से संपर्क करें: ${p.contact}।`,
  handoff: () => 'मैं यह हमारी टीम को दे रहा हूँ। कोई आपसे यहीं संपर्क करेगा।',
  wrongPerson: () => 'परेशानी के लिए माफ़ कीजिए। मैं टीम से संपर्क जानकारी जाँचने को कहता हूँ।',
  delivered: () => 'बताने के लिए धन्यवाद। हमारी टीम जाँच करेगी और ज़रूरत हो तो संपर्क करेगी।',
  status: (p) => `आपका ऑर्डर कूरियर के पास है। पिछली डिलीवरी नहीं हो पाई क्योंकि ${REASONS.hi[p.reason]}।`,
  item: (p) => `यह आपका ${p.brand} ऑर्डर है: ${p.item}।`,
  amount: (p) => (p.paidOnline ? `राशि ₹${p.amount} है, ऑनलाइन भुगतान करना है।` : `राशि ₹${p.amount} है, डिलीवरी पर नकद।`),
  identity: (p) => `मैं Dellivery का ऑटोमेटेड असिस्टेंट हूँ, आपके ${p.brand} ऑर्डर का कूरियर। मैं कभी OTP, PIN या कार्ड नंबर नहीं माँगूँगा।`,
  reminder: (p) => `आपके ${p.brand} ऑर्डर (${p.item}) के लिए रिमाइंडर: कृपया यहाँ जवाब दें ताकि हम डिलीवर कर सकें। जवाब न मिलने पर हमारी टीम देखेगी।`,
};

const ta: Table = {
  greeting: (p) => `வணக்கம் ${p.name}, நான் Dellivery-யின் தானியங்கி உதவியாளர். உங்கள் ${p.brand} ஆர்டர் (${p.item}) பற்றிய செய்தி இது.`,
  anyLanguage: () => 'நீங்கள் தமிழ், English, Hinglish அல்லது हिंदी-யில் பதிலளிக்கலாம். செய்திகளை நிறுத்த STOP என அனுப்பவும்.',
  whyNotReachable: () => 'டெலிவரி செய்ய முயன்றோம், ஆனால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை.',
  whyAddress: (p) => `டெலிவரி செய்ய முடியவில்லை: ${{ house: 'வீட்டு எண் இல்லை', landmark: 'கூரியருக்கு ஒரு அடையாள இடம் தேவை', pincode: 'பின்கோடு முகவரியுடன் பொருந்தவில்லை', unknown: 'கூரியரால் முகவரியைக் கண்டுபிடிக்க முடியவில்லை' }[p.remark]}.`,
  whyLater: () => 'பிறகு டெலிவரி செய்யுமாறு கேட்டிருந்தீர்கள்.',
  whyRefused: () => 'டெலிவரி ஏற்கப்படவில்லை என்று கூரியர் தெரிவித்தார். இந்த ஆர்டர் உங்களுக்கு இன்னும் வேண்டுமா? டெலிவரிக்கு ஆம் என்றும், திருப்பி அனுப்ப இல்லை என்றும் பதிலளிக்கவும்.',
  whyCash: (p) => `பணம் (₹${p.amount}) தயாராக இல்லாததால் டெலிவரி செய்ய முடியவில்லை. ${p.prepaid ? 'ஆன்லைனில் செலுத்த விரும்புகிறீர்களா, அல்லது வேறு நாளில் பணம் பெற வரட்டுமா?' : 'மீண்டும் எந்த நாளில் வரட்டும்?'}`,
  askSlot: (p) => `எந்த நாள், எந்த நேரம் வசதியாக இருக்கும்? ${showDates(p.dates, 'ta')}, காலை, மதியம் அல்லது மாலை.`,
  askTime: (p) => `${showDate(p.date, 'ta')} சரி. காலை, மதியம் அல்லது மாலை?`,
  askDay: (p) => `${showSlot(p.slot, 'ta')} எந்த நாளில் வரட்டும்? ${showDates(p.dates, 'ta')}.`,
  askAddress: () => 'முழு முகவரியை அனுப்பவும்: வீட்டு எண், தெரு, அருகிலுள்ள அடையாள இடம், 6 இலக்க பின்கோடு.',
  askHouse: () => 'வீட்டு எண் அல்லது பிளாட் எண் மற்றும் தெருவை அனுப்பவும்.',
  askLandmark: () => 'அருகிலுள்ள அடையாள இடம் எது? எதுவும் இல்லை என்றால் "இல்லை" என அனுப்பவும்.',
  askPincode: (p) => `6 இலக்க பின்கோடு என்ன? ${p.current} தான் என்றால் ஆம் என பதிலளிக்கவும்.`,
  badPincode: (p) => `${p.given} சரியான பின்கோடு அல்ல. பின்கோடு 6 இலக்கங்கள் கொண்டது. சரிபார்த்து மீண்டும் அனுப்பவும்.`,
  notServiceable: (p) => `மன்னிக்கவும், ${p.given} பின்கோடுக்கு நாங்கள் டெலிவரி செய்வதில்லை. பின்கோடைச் சரிபார்க்கவும், அல்லது வேறு முகவரி அனுப்பவும்.`,
  sunday: () => 'ஞாயிற்றுக்கிழமை டெலிவரி இல்லை.',
  tooFar: () => '3 நாட்கள் வரை மட்டுமே முன்பதிவு செய்ய முடியும்.',
  past: () => 'அந்த தேதி முடிந்துவிட்டது.',
  slotPassed: () => 'இன்று அந்த நேரம் முடிந்துவிட்டது.',
  confirmIntro: () => 'தயவுசெய்து சரிபார்க்கவும்:',
  confirmReattempt: (p) => `டெலிவரி: ${showDate(p.date, 'ta')}, ${showSlot(p.slot, 'ta')}.`,
  confirmAddress: (p) => `புதிய முகவரி: ${showAddress(p.address)}.`,
  confirmPrepaid: (p) => `ரொக்கத்திற்குப் பதிலாக ₹${p.amount} ஆன்லைன் கட்டணம். உங்களுக்கு கட்டண லிங்க் வரும்.`,
  confirmOutro: () => 'இது சரியா? உறுதி செய்ய ஆம் என பதிலளிக்கவும், அல்லது எதை மாற்ற வேண்டும் என்று சொல்லவும்.',
  confirmRto: (p) => `உறுதி செய்யவும்: இந்த ஆர்டரை (${p.item}) ரத்து செய்து திருப்பி அனுப்பலாமா? திருப்பி அனுப்ப ஆம், வைத்துக்கொள்ள இல்லை என பதிலளிக்கவும்.`,
  askChange: () => 'பரவாயில்லை. எதை மாற்ற வேண்டும்?',
  keepOrReturn: () => 'மீண்டும் டெலிவரி செய்யட்டுமா, அல்லது ஆர்டரைத் திருப்பி அனுப்பட்டுமா?',
  cashOptions: (p) => (p.prepaid ? 'பரவாயில்லை. UPI அல்லது கார்டு மூலம் ஆன்லைனில் செலுத்தலாம், அல்லது வேறு நாளில் பணம் பெற வரலாம். எது வசதி?' : 'பரவாயில்லை, வேறு நாளில் வரலாம்.'),
  prepaidUnavailable: () => 'இந்த ஆர்டருக்கு ஆன்லைன் கட்டணம் இல்லை.',
  noDiscount: () => 'என்னால் தள்ளுபடியோ பணத்தைத் திரும்பவோ தர முடியாது. ஆர்டரை மீண்டும் டெலிவரி செய்யலாம், அல்லது திருப்பி அனுப்பலாம். எது வேண்டும்?',
  redirect: () => 'இந்த டெலிவரி தொடர்பாக மட்டுமே என்னால் உதவ முடியும்.',
  unclear: () => 'மன்னிக்கவும், எனக்குப் புரியவில்லை.',
  booked: (p) => `முடிந்தது. உங்கள் டெலிவரி ${showDate(p.date, 'ta')}, ${showSlot(p.slot, 'ta')} பதிவு செய்யப்பட்டது.`,
  addressSaved: (p) => `உங்கள் முகவரி புதுப்பிக்கப்பட்டது (பின்கோடு ${p.pincode}).`,
  prepaidDone: (p) => `உங்கள் ஆர்டர் ஆன்லைன் கட்டணத்திற்கு மாற்றப்பட்டது.${p.link ? ` இங்கே செலுத்தவும்: ${p.link}` : ' கட்டண லிங்க் விரைவில் வரும்.'}`,
  rtoDone: () => 'முடிந்தது. ஆர்டர் ரத்து செய்யப்பட்டது, திருப்பி அனுப்பப்படும். நீங்கள் எதுவும் செய்ய வேண்டாம்.',
  slotAfterFix: (p) => `எப்போது டெலிவரி செய்யட்டும்? ${showDates(p.dates, 'ta')}, காலை, மதியம் அல்லது மாலை.`,
  saving: () => 'உங்கள் கோரிக்கையைக் குறித்துக்கொண்டேன். சிஸ்டம் மெதுவாக இருப்பதால் இது இன்னும் உறுதியாகவில்லை. உறுதியானதும் இங்கே தெரிவிக்கிறேன்.',
  alreadyBooked: (p) => `உங்கள் டெலிவரி ஏற்கனவே ${showDate(p.date, 'ta')}, ${showSlot(p.slot, 'ta')} பதிவாகியுள்ளது.`,
  bookedChange: (p) => `உங்கள் டெலிவரி ஏற்கனவே ${showDate(p.date, 'ta')}, ${showSlot(p.slot, 'ta')} பதிவாகியுள்ளது. என்னால் அதை மாற்ற முடியாது. எங்கள் குழு பார்த்து உங்களைத் தொடர்பு கொள்ளும்.`,
  rtoChange: () => 'இந்த ஆர்டர் ஏற்கனவே திருப்பி அனுப்பப் பதிவாகியுள்ளது. எங்கள் குழு பார்த்து உங்களைத் தொடர்பு கொள்ளும்.',
  thanks: () => 'நன்றி!',
  optOut: () => 'உங்களுக்கான செய்திகள் நிறுத்தப்பட்டன. இனி நாங்கள் செய்தி அனுப்ப மாட்டோம்.',
  closePolitely: (p) => `சிரமத்திற்கு மன்னிக்கவும். நான் இத்துடன் நிறுத்துகிறேன். உதவி தேவைப்பட்டால் எங்கள் குழுவைத் தொடர்பு கொள்ளவும்: ${p.contact}.`,
  handoff: () => 'இதை எங்கள் குழுவிடம் ஒப்படைக்கிறேன். ஒருவர் இங்கே உங்களைத் தொடர்பு கொள்வார்.',
  wrongPerson: () => 'தொந்தரவுக்கு மன்னிக்கவும். தொடர்பு விவரங்களைச் சரிபார்க்க எங்கள் குழுவிடம் சொல்கிறேன்.',
  delivered: () => 'தெரிவித்ததற்கு நன்றி. எங்கள் குழு சரிபார்த்து, தேவைப்பட்டால் தொடர்பு கொள்ளும்.',
  status: (p) => `உங்கள் ஆர்டர் கூரியரிடம் உள்ளது. கடந்த முயற்சி தோல்வி: ${REASONS.ta[p.reason]}.`,
  item: (p) => `இது உங்கள் ${p.brand} ஆர்டர்: ${p.item}.`,
  amount: (p) => (p.paidOnline ? `தொகை ₹${p.amount}, ஆன்லைனில் செலுத்த வேண்டும்.` : `தொகை ₹${p.amount}, டெலிவரியின் போது ரொக்கம்.`),
  identity: (p) => `நான் Dellivery-யின் தானியங்கி உதவியாளர், உங்கள் ${p.brand} ஆர்டரின் கூரியர். OTP, PIN அல்லது கார்டு எண்ணை நான் கேட்கவே மாட்டேன்.`,
  reminder: (p) => `உங்கள் ${p.brand} ஆர்டர் (${p.item}) பற்றிய நினைவூட்டல்: டெலிவரி செய்ய இங்கே பதிலளிக்கவும். பதில் இல்லை என்றால் எங்கள் குழு கவனிக்கும்.`,
};

const TABLES: Record<Lang, Table> = { en, hinglish, hi, ta };

export function render(replies: Reply[], lang: Lang): string {
  return replies.map((r) => (TABLES[lang][r.key] as (p: unknown) => string)(r.params)).join('\n');
}
