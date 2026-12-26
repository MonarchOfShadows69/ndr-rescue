import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, dateTime, day, LANG_NAMES, REASON_NAMES, time, useLoad } from './api.ts';
import { statusLabel } from './Ops.tsx';

interface Detail {
  id: string; chatUrl: string; awb: string; status: string; outcome: string | null; lang: string; needsHuman: string | null; humanActive: boolean;
  ndr: {
    brand: string; reason_code: string; courier_remark: string; attempt_no: number; attempted_at: string; cod_amount: number;
    customer: { name: string; phone: string }; address: { line1: string; city: string; pincode: string }; items: { name: string; qty: number }[];
  };
  messages: { id: number; at: string; author: 'customer' | 'agent' | 'human'; text: string }[];
  events: { id: number; at: string; kind: string; detail: string }[];
  brand: { allowedActions: string[] };
  openDates: string[];
}
interface Shipment {
  status: string; payment_mode: string; next_attempt: { date: string; slot: string } | null; opted_out: boolean;
  address: { line1: string; landmark?: string | null; city: string; pincode: string };
  timeline?: { at: string; event: string; detail: string }[];
}

const words = (code: string) => (code.charAt(0) + code.slice(1).toLowerCase().replaceAll('_', ' ')).replace(/\b(tms|ndr|rto|cod)\b/gi, (w) => w.toUpperCase());

export function Conversation({ id, version, onClose }: { id: string; version: number; onClose: () => void }) {
  const { data, error, reload } = useLoad<Detail>(`/api/ops/conversations/${id}`);
  const shipment = useLoad<Shipment>(`/api/ops/conversations/${id}/shipment`);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => void (version && reload()), [version]);
  // Reading the shipment costs one of 30 requests a minute, so only when a write changed it.
  const writes = data?.events.filter((e) => e.kind === 'TMS_UPDATED').length ?? 0;
  useEffect(() => void (writes && shipment.reload()), [writes]);
  useEffect(() => {
    // Braces matter: newer browsers return a promise from scrollTo, and React would call it as a cleanup.
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [data?.messages.length]);

  if (error && !data) return <section className="placeholder"><p className="error" role="alert">{error}</p><button onClick={onClose}>Back</button></section>;
  if (!data) return <section className="placeholder">Loading</section>;

  async function run(path: string, body: unknown = {}) {
    setBusy(true);
    setProblem(null);
    try {
      const result = await api<{ result?: string; code?: string }>(`/api/ops/conversations/${id}/${path}`, body);
      if (result.result === 'waiting') setProblem('The TMS did not answer. It is being retried in the background.');
      else if (result.result && result.result !== 'done') setProblem(`The TMS was not changed: ${words(result.code ?? result.result)}.`);
      return true;
    } catch (e) {
      setProblem((e as Error).message);
      return false;
    } finally {
      setBusy(false);
      void reload();
    }
  }
  async function send(e: FormEvent) {
    e.preventDefault();
    if (text.trim() && (await run('messages', { text }))) setText('');
  }

  const { ndr } = data;
  const s = shipment.data;
  const optedOut = data.status === 'opted_out';
  const timeline = [
    ...data.events.map((e) => ({ key: `a${e.id}`, at: e.at, from: 'Agent', title: words(e.kind), detail: e.detail })),
    ...(s?.timeline ?? []).map((e, i) => ({ key: `t${i}`, at: e.at, from: 'TMS', title: words(e.event), detail: e.detail })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  return (
    <>
      <section className="thread" aria-label="Conversation">
        <header>
          <button className="quiet back" onClick={onClose}>Back</button>
          <div><h2>{ndr.customer.name}</h2><p>{statusLabel(data)}, {LANG_NAMES[data.lang]}</p></div>
          <a href={data.chatUrl} target="_blank" rel="noreferrer">Customer view</a>
          {!optedOut && data.status !== 'queued' && (data.humanActive ? <button disabled={busy} onClick={() => run('release')}>Hand back to agent</button> : <button className="primary" disabled={busy} onClick={() => run('takeover')}>Take over</button>)}
        </header>
        {data.needsHuman && <p className="banner">{data.needsHuman}</p>}
        <div className="log" ref={log}>
          {data.messages.map((m) => (
            <div key={m.id} className={`bubble ${m.author === 'customer' ? '' : 'mine'} ${m.author}`}>
              {m.text}<time>{m.author === 'human' ? 'Desk, ' : m.author === 'agent' ? 'Agent, ' : ''}{time(m.at)}</time>
            </div>
          ))}
          {data.status === 'queued' && <p className="empty">In the queue. <button className="link" disabled={busy} onClick={() => run('open')}>Contact now</button></p>}
        </div>
        {problem && <p className="error" role="alert">{problem}</p>}
        {optedOut ? <p className="composer-note">This customer opted out. Nobody may message them.</p> : data.humanActive ? (
          <form className="chat-form" onSubmit={send}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Write as the desk" aria-label="Message" maxLength={2000} />
            <button disabled={busy || !text.trim()}>Send</button>
          </form>
        ) : <p className="composer-note">The agent is answering. Take over to write yourself.</p>}
      </section>

      <aside className="facts" aria-label="Shipment">
        <h3>Shipment {data.awb}</h3>
        <dl>
          <dt>Order</dt><dd>{ndr.brand}: {ndr.items.map((i) => i.name).join(', ')}</dd>
          <dt>Failed</dt><dd>{REASON_NAMES[ndr.reason_code]}, attempt {ndr.attempt_no}, {dateTime(ndr.attempted_at)}</dd>
          <dt>Courier said</dt><dd>{ndr.courier_remark}</dd>
          <dt>Phone</dt><dd><a href={`tel:+91${ndr.customer.phone}`}>{ndr.customer.phone}</a></dd>
          <dt>Address</dt><dd>{[s?.address.line1 ?? ndr.address.line1, s?.address.landmark, s?.address.city ?? ndr.address.city, s?.address.pincode ?? ndr.address.pincode].filter(Boolean).join(', ')}</dd>
          <dt>Payment</dt><dd>₹{ndr.cod_amount}, {words(s?.payment_mode ?? 'COD').replace('COD', 'cash on delivery')}</dd>
          <dt>TMS status</dt><dd>{s ? <>{words(s.status)}{s.next_attempt && `, ${day(s.next_attempt.date)} ${s.next_attempt.slot}`}</> : (shipment.error ?? 'Loading')}</dd>
        </dl>
        {!optedOut && s?.status === 'NDR' && <Actions detail={data} busy={busy} run={(body) => run('actions', body)} />}
        <h3>Timeline</h3>
        <ol className="timeline">
          {timeline.map((e) => <li key={e.key} className={e.from === 'TMS' ? 'tms' : ''}><time>{dateTime(e.at)}</time><strong>{e.title}</strong> <span>{e.detail}</span>{e.from === 'TMS' && <em>TMS</em>}</li>)}
        </ol>
      </aside>
    </>
  );
}

function Actions({ detail, busy, run }: { detail: Detail; busy: boolean; run: (body: unknown) => void }) {
  const [open, setOpen] = useState<'reattempt' | 'address' | 'rto' | null>(null);
  const allowed = (a: string) => detail.brand.allowedActions.includes(a);
  const submit = (type: string) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    run({ type, ...Object.fromEntries(new FormData(e.currentTarget)) });
    setOpen(null);
  };
  const { address } = detail.ndr;
  return (
    <div className="desk-actions">
      <h3>Record an outcome</h3>
      <div className="buttons">
        {allowed('reattempt') && <button aria-expanded={open === 'reattempt'} onClick={() => setOpen(open === 'reattempt' ? null : 'reattempt')}>Book re-attempt</button>}
        {allowed('address') && <button aria-expanded={open === 'address'} onClick={() => setOpen(open === 'address' ? null : 'address')}>Fix address</button>}
        {allowed('prepaid') && <button disabled={busy} onClick={() => run({ type: 'prepaid' })}>Switch to prepaid</button>}
        {allowed('rto') && <button aria-expanded={open === 'rto'} onClick={() => setOpen(open === 'rto' ? null : 'rto')}>Return</button>}
      </div>
      {open === 'reattempt' && (
        <form onSubmit={submit('reattempt')}>
          <label>Day<select name="date" defaultValue={detail.openDates[1]}>{detail.openDates.map((d) => <option key={d} value={d}>{day(d)}</option>)}</select></label>
          <label>Slot<select name="slot"><option>morning</option><option>afternoon</option><option>evening</option></select></label>
          <p className="hint">Can be booked once. The customer is told.</p>
          <button className="primary" disabled={busy}>Book</button>
        </form>
      )}
      {open === 'address' && (
        <form onSubmit={submit('address')}>
          <label>House and street<input name="line1" defaultValue={address.line1} required minLength={3} /></label>
          <label>Landmark<input name="landmark" /></label>
          <label>City<input name="city" defaultValue={address.city} required /></label>
          <label>Pincode<input name="pincode" defaultValue={address.pincode} required pattern="[1-9][0-9]{5}" inputMode="numeric" title="6 digits" /></label>
          <button className="primary" disabled={busy}>Save address</button>
        </form>
      )}
      {open === 'rto' && (
        <form onSubmit={submit('rto')}>
          <label>Why<input name="reason" required minLength={3} defaultValue="Customer does not want the order" /></label>
          <p className="hint">Cancels the order and sends it back. This cannot be undone here.</p>
          <button className="danger" disabled={busy}>Confirm return</button>
        </form>
      )}
    </div>
  );
}
