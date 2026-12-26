import type { NdrEvent, Shipment } from '../src/types.ts';

interface Options {
  /** Chance that a request fails with a 500 before anything happens. */
  errorRate?: number;
  /** Chance that a write is applied but its response is lost. */
  lostResponseRate?: number;
  now: () => Date;
}

/** In-memory TMS with the behaviour seen on the real sandbox, including the bad days. Counts what couriers would see. */
export class FakeTms {
  shipments = new Map<string, Shipment>();
  ndrs = new Map<string, NdrEvent>();
  /** Every write that changed something, in order. */
  applied: { awb: string; path: string; body: any }[] = [];
  requests: { method: string; path: string; key: string | null }[] = [];
  /** Failures to serve next, before any random ones. */
  script: ('500' | 'lost' | 'lost-then-down' | '429' | 'ok')[] = [];
  down = false;
  private replays = new Map<string, unknown>();
  private o: Options;

  constructor(o: Options) {
    this.o = o;
  }

  add(over: Partial<Omit<NdrEvent, 'customer' | 'address'>> & { customer?: Partial<NdrEvent['customer']>; address?: Partial<NdrEvent['address']> } = {}): NdrEvent {
    const n = this.ndrs.size + 1;
    const ndr: NdrEvent = {
      ndr_id: `NDR${n}`, awb: `AWB${n}`, brand: 'Wakefit', reason_code: 'CUSTOMER_NOT_REACHABLE', courier_remark: 'Phone switched off, no answer at door',
      attempt_no: 1, attempted_at: this.o.now().toISOString(), payment_mode: 'COD', cod_amount: 399, items: [{ sku: 'S1', name: 'Kurta', qty: 1 }], status: 'open',
      ...over,
      customer: { name: 'Kavya Sharma', phone: `98${String(n).padStart(8, '0')}`, preferred_language: 'en', ...over.customer },
      address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013', ...over.address },
    };
    this.ndrs.set(ndr.awb, ndr);
    this.shipments.set(ndr.awb, { awb: ndr.awb, status: 'NDR', next_attempt: null, address: { ...ndr.address }, payment_mode: 'COD', payment_link: null, opted_out: false, timeline: [] });
    return ndr;
  }

  writesFor(awb: string, path?: string) {
    return this.applied.filter((w) => w.awb === awb && (!path || w.path === path));
  }

  fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const key = new Headers(init?.headers).get('idempotency-key');
    this.requests.push({ method, path: url.pathname, key });
    if (this.down) throw new TypeError('fetch failed');
    const planned = this.script.shift();
    if (planned === '429') return new Response('{"error":{"code":"RATE_LIMITED"}}', { status: 429, headers: { 'retry-after': '0.01' } });
    if (planned === '500' || (!planned && Math.random() < (this.o.errorRate ?? 0))) return new Response('oops', { status: 500 });

    const [status, body] = this.handle(method, url, init?.body ? JSON.parse(String(init.body)) : null, key);
    if (planned === 'lost-then-down') this.down = true;
    const lost = planned?.startsWith('lost') || (!planned && method === 'POST' && Math.random() < (this.o.lostResponseRate ?? 0));
    if (lost) throw new TypeError('socket hang up');
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  private handle(method: string, url: URL, body: any, key: string | null): [number, unknown] {
    const error = (status: number, code: string): [number, unknown] => [status, { error: { code, message: code } }];
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[1] === 'ndr') {
      const awb = url.searchParams.get('awb');
      const all = [...this.ndrs.values()].filter((n) => (awb ? n.awb === awb : n.status === 'open'));
      const per = Math.min(Number(url.searchParams.get('per_page') ?? 50), 50);
      const page = Number(url.searchParams.get('page') ?? 1);
      return [200, { data: all.slice((page - 1) * per, page * per), page, per_page: per, total: all.length, next_page: page * per < all.length ? page + 1 : null }];
    }
    if (parts[1] === 'pincodes') return [200, { pincode: parts[2], valid: /^\d{6}$/.test(parts[2]!), serviceable: /^[1-8]\d{5}$/.test(parts[2]!) }];
    const s = this.shipments.get(parts[2] ?? '');
    if (!s) return error(404, 'NOT_FOUND');
    if (method === 'GET') return [200, s];

    const replayKey = key && `${s.awb}:${key}`;
    if (replayKey && this.replays.has(replayKey)) return [200, this.replays.get(replayKey)];
    const path = parts[3]!;
    if (s.opted_out && path !== 'opt-out') return error(409, 'OPTED_OUT');
    if (path === 'reattempt') {
      if (new Date(`${body.date}T00:00:00Z`).getUTCDay() === 0) return error(422, 'SUNDAY');
      Object.assign(s, { status: 'REATTEMPT_SCHEDULED', next_attempt: { date: body.date, slot: body.slot } });
      this.ndrs.get(s.awb)!.status = 'closed';
    } else if (path === 'address') {
      if (!/^[1-8]\d{5}$/.test(body.pincode)) return error(422, 'NOT_SERVICEABLE');
      s.address = { ...body };
    } else if (path === 'payment-mode') {
      Object.assign(s, { payment_mode: 'PREPAID_PENDING', payment_link: `https://pay.example/${s.awb}` });
    } else if (path === 'rto') {
      Object.assign(s, { status: 'RTO_CONFIRMED', next_attempt: null });
      this.ndrs.get(s.awb)!.status = 'closed';
    } else if (path === 'opt-out') {
      s.opted_out = true;
    }
    this.applied.push({ awb: s.awb, path, body });
    const answer = structuredClone(s);
    if (replayKey) this.replays.set(replayKey, answer);
    return [200, answer];
  }
}
