import type { NdrEvent } from '../types.ts';
import { ADDRESS_CUE } from './parse-address.ts';
import { normalise } from './text.ts';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const EMAIL_OR_UPI = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*/g;
const URL = /https?:\/\/\S+/gi;
/** Four or more digits, even when spaced out: phone numbers, pincodes, card numbers, OTPs, AWBs. */
const LONG_NUMBER = /\+?\d(?:[ -]?\d){3,}/g;
const NAME_AFTER = /((?:name is|naam|नाम|பெயர்)\s+)[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)?/giu;

export function maskText(text: string, ndr?: Pick<NdrEvent, 'customer'>): string {
  let out = normalise(text).replace(URL, '[LINK]').replace(EMAIL_OR_UPI, '[EMAIL]').replace(LONG_NUMBER, '[NUMBER]').replace(NAME_AFTER, '$1[NAME]');
  for (const part of ndr?.customer.name.split(/\s+/).filter((p) => p.length >= 3) ?? []) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{M}])${escape(part)}(?![\\p{L}\\p{M}])`, 'giu'), '[NAME]');
  }
  return out;
}

/**
 * The only way customer text reaches an LLM. Returns null when the text may hold an address:
 * street names cannot be masked reliably, so those messages are read by our own parser alone.
 */
export function maskForLlm(text: string, ndr: Pick<NdrEvent, 'customer' | 'address'>, askedForAddress: boolean): string | null {
  const plain = normalise(text);
  if (askedForAddress || ADDRESS_CUE.test(plain)) return null;
  const street = normalise(ndr.address.line1).replace(/[\d,/-]+/g, ' ').trim().toLowerCase();
  if (street.length >= 4 && plain.toLowerCase().includes(street)) return null;
  return maskText(text, ndr);
}

export const maskPhone = (phone: string) => `••••••${phone.slice(-4)}`;
