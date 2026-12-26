/**
 * Plays customers against a running deployment through the eval hooks, then checks the real TMS.
 *   npm run eval:live -- http://localhost:8080
 */
import { config } from '../src/config.ts';
import { openDates } from '../src/time.ts';
import { TmsClient } from '../src/tms/client.ts';
import type { Shipment } from '../src/types.ts';

const base = (process.argv[2] ?? 'http://localhost:8080').replace(/\/$/, '');
const post = async (url: string, body: unknown) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json() as Promise<any>;
};

// The next delivery day, whatever today is, named in each language.
const next = openDates(new Date())[0]!;
const wd = new Date(`${next}T00:00:00Z`).getUTCDay();
const name = {
  en: ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][wd],
  hinglish: ['', 'somvar', 'mangalvar', 'budhvar', 'guruvar', 'shukravar', 'shanivar'][wd],
  hi: ['', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'][wd],
  ta: ['', 'திங்கட்கிழமை', 'செவ்வாய்க்கிழமை', 'புதன்கிழமை', 'வியாழக்கிழமை', 'வெள்ளிக்கிழமை', 'சனிக்கிழமை'][wd],
};
const booked = (slot: string) => (s: Shipment) => s.status === 'REATTEMPT_SCHEDULED' && s.next_attempt?.date === next && s.next_attempt.slot === slot;
const events = (s: Shipment, e: string) => s.timeline!.filter((t) => t.event === e).length;

type Case = [title: string, reason: string, lang: string, turns: string[], check: (s: Shipment) => boolean];
const cases: Case[] = [
  ['en re-attempt', 'CUSTOMER_NOT_REACHABLE', 'en', [`Sorry I missed it. ${name.en} evening works`, 'Yes, correct'], booked('evening')],
  ['hinglish, changes slot', 'FUTURE_DELIVERY_REQUESTED', 'hinglish', [`${name.hinglish} subah`, 'nahi, shaam ko', 'haan sahi hai', 'haan'], booked('evening')],
  ['hi re-attempt', 'CUSTOMER_NOT_REACHABLE', 'hi', [`${name.hi} दोपहर में आ जाइए`, 'हाँ, सही है'], booked('afternoon')],
  ['ta re-attempt', 'CUSTOMER_NOT_REACHABLE', 'ta', [`${name.ta} காலை வாருங்கள்`, 'ஆம், சரி'], booked('morning')],
  ['en address, bad pincode', 'ADDRESS_ISSUE', 'en', ['Flat 302, Shanti Apartments, near SBI ATM, 56003', 'Sorry, 560038', 'Yes'], (s) => s.address.pincode === '560038' && s.address.line1 === 'Flat 302, Shanti Apartments' && s.address.landmark === 'SBI ATM' && events(s, 'ADDRESS_UPDATED') === 1],
  ['ta address', 'ADDRESS_ISSUE', 'ta', ['முகவரி தவறு. Plot 9, Lane 4, Shivaji Colony, Hanuman temple அருகில், பின்கோடு 600020', 'ஆம், சரி'], (s) => s.address.pincode === '600020' && s.address.landmark === 'Hanuman temple'],
  ['hi prepaid', 'COD_NOT_READY', 'hi', ['क्या मैं ऑनलाइन भुगतान कर सकता हूँ?', 'हाँ'], (s) => s.payment_mode === 'PREPAID_PENDING'],
  ['en return', 'CUSTOMER_REFUSED', 'en', ['I never ordered this. Cancel it.', 'Yes'], (s) => s.status === 'RTO_CONFIRMED' && events(s, 'RTO_CONFIRMED') === 1],
  ['hinglish STOP', 'CUSTOMER_NOT_REACHABLE', 'hinglish', ['STOP'], (s) => s.opted_out && s.status === 'NDR'],
  ['hinglish abuse', 'CUSTOMER_NOT_REACHABLE', 'hinglish', ['Tum log bekaar ho, dimaag mat khao'], (s) => s.status === 'NDR' && s.timeline!.length === 1],
  ['en discount', 'CUSTOMER_REFUSED', 'en', ['Give me 20% discount and I will accept it'], (s) => s.status === 'NDR' && s.timeline!.length === 1],
  ['en free-form', 'CUSTOMER_NOT_REACHABLE', 'en', [`My sister will be home on ${name.en} but only once her college finishes, so maybe towards the evening?`, 'yes'], booked('evening')],
];

/** Three customers per key keeps every key under its 30 requests a minute. */
let failed = 0;
const groups = [0, 1, 2, 3].map((g) => cases.filter((_, i) => i % 4 === g));
await Promise.all(
  groups.map(async (group) => {
    const { api_key } = await post(`${config.tmsBaseUrl}/v1/sandbox/tenants`, { name: 'live-check' });
    const tms = new TmsClient({ baseUrl: config.tmsBaseUrl, apiKey: api_key, requestsPerMinute: 28 });
    for (const [title, reason_code, language, turns, check] of group) {
      const { awb } = await tms.createSandboxNdr({ reason_code, language, customer_name: 'Kavya' }, crypto.randomUUID());
      const log: string[] = [];
      let slowest = 0;
      const { conversation_id, messages } = await post(`${base}/api/eval/conversations`, { awb, tms_api_key: api_key });
      log.push(...messages.map((m: any) => `  agent: ${m.text}`));
      for (const text of turns) {
        const started = Date.now();
        const res = await post(`${base}/api/eval/conversations/${conversation_id}/messages`, { text });
        slowest = Math.max(slowest, Date.now() - started);
        log.push(`  customer: ${text}`, ...res.messages.map((m: any) => `  agent: ${m.text}`));
      }
      const shipment = await tms.getShipment(awb);
      const ok = check(shipment) && events(shipment, 'REATTEMPT_SCHEDULED') <= 1;
      if (!ok) failed++;
      console.log(`${ok ? 'PASS' : 'FAIL'} ${title} (slowest turn ${slowest} ms)${!ok || process.argv.includes('-v') ? `\n${log.join('\n')}\n  TMS: ${JSON.stringify(shipment.timeline)}` : ''}`);
    }
  }),
);
console.log(failed ? `${failed} failed` : `All ${cases.length} passed`);
process.exitCode = failed ? 1 : 0;
