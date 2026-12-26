import type { Lang } from '../types.ts';
import { stems, words } from './text.ts';

const HINGLISH = words(
  'hai|hain|hoon|hu|nahi|nahin|nhi|haan|han|haa|ji|kal|parso|aaj|subah|dopahar|dopahr|shaam|sham|raat|mujhe|mera|meri|mere|main|mein|ko|ka|ki|ke|kya|kyun|kab|kahan|kaun|karo|kar|karna|karta|karti|do|dena|bhej|bhejo|bhejna|aana|aao|jao|chahiye|chaiye|theek|thik|sahi|galat|paas|ghar|bhai|bhaiya|yaar|abhi|baad|pehle|liye|mat|tum|log|aap|wapas|le|lo|gaya|tha|thi|wala|batao|accha|acha|lekin|aur|bhi|toh|paisa|paise|nakad|baje|kitna|kaise',
);
const HINGLISH_ALL = new RegExp(HINGLISH.source, 'giu');
/** "do", "main", "le", "ki", "log" and "are" are also English, so one of these alone proves nothing. */
const ALSO_ENGLISH = words('do|main|le|log|ho|to|the|kar|mat|han|hu|ko|ka|ki');
const TANGLISH = stems('naalai|naalaikku|nalaikku|kaalai|maalai|madhiyam|vendam|vendaam|venum|vendum|illai|illa|aamaa?|seri|sari|anuppunga|vaanga|enna|eppo|mugavari|panam|pannunga|irukku|podhum');

/** The language of this message, or the current one if the message does not say ("ok", "400021", "STOP"). */
export function detectLanguage(text: string, current: Lang): Lang {
  const tamil = text.match(/[\u0B80-\u0BFF]/g)?.length ?? 0;
  const hindi = text.match(/[\u0900-\u097F]/g)?.length ?? 0;
  if (tamil > hindi) return 'ta';
  if (hindi > 0) return 'hi';

  const latin = text.match(/[a-z']+/gi) ?? [];
  if (latin.length === 0) return current;
  const hits = text.match(HINGLISH_ALL) ?? [];
  const strong = hits.filter((w) => !ALSO_ENGLISH.test(w)).length;
  if (TANGLISH.test(text) && strong === 0) return 'ta';
  if (strong >= 1 && hits.length / latin.length >= 0.15) return 'hinglish';
  // Short or address-like Latin text is typed by speakers of every language.
  const plainEnglish = words(
    "i|i'm|the|is|it|please|my|you|your|want|wants|deliver|delivery|send|come|not|don't|can|will|was|yes|sorry|tomorrow|today|this|what|when|where|have|need|order|address|give|correct|wrong|and|me",
  );
  const englishHits = latin.filter((w) => plainEnglish.test(w)).length;
  return englishHits >= 2 || (englishHits === 1 && latin.length <= 3 && current !== 'ta' && current !== 'hi') ? 'en' : current;
}
