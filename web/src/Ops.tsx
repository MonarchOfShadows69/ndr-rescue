import { useEffect, useState, type FormEvent } from 'react';
import { api, dateTime, LANG_NAMES, REASON_NAMES, SESSION_EXPIRED, shortTime, useLoad, useStream } from './api.ts';
import { Conversation } from './Conversation.tsx';
import { Avatar } from './Messages.tsx';

interface Session { user: string | null; demoLogin: { user: string; password: string } | null }
interface Row {
  id: string; awb: string; brand: string; reason: string; customer: string; lang: string; status: string; outcome: string | null;
  needsHuman: string | null; humanActive: boolean; lastAt: string; lastText: string | null;
}
interface Metrics {
  queued: number; contacted: number; replied: number; resolved: number; rescued: number; rescuedPct: number | null; returned: number; optedOut: number; needsHuman: number;
  medianMinutesToResolve: number | null; medianMinutesToContact: number | null; costPerRescuedInr: number | null; costInr: number; llmCalls: number;
  medianSecondsToAnswer: number | null; slowSecondsToAnswer: number | null;
}

const OUTCOMES: Record<string, string> = {
  reattempt: 'Re-attempt booked', address: 'Address updated', prepaid: 'Switched to prepaid', rto: 'Return confirmed', opt_out: 'Opted out',
  closed_politely: 'Closed politely', no_reply: 'No reply', handled_elsewhere: 'Handled elsewhere',
};
const STATUSES: Record<string, string> = {
  queued: 'In queue', active: 'Waiting for customer', waiting_tms: 'Waiting for TMS', resolved: 'Resolved', closed: 'Closed', no_reply: 'No reply', opted_out: 'Opted out',
};
export const statusLabel = (r: { status: string; outcome: string | null; humanActive: boolean }) =>
  r.humanActive ? 'With the desk' : r.status === 'resolved' && r.outcome ? (OUTCOMES[r.outcome] ?? r.outcome) : (STATUSES[r.status] ?? r.status);

export function Ops() {
  const { data: session, error, reload } = useLoad<Session>('/api/session');
  useEffect(() => {
    addEventListener(SESSION_EXPIRED, reload);
    return () => removeEventListener(SESSION_EXPIRED, reload);
  }, [reload]);
  if (!session) return error ? <main className="notice"><h1>Cannot reach the server</h1><button onClick={reload}>Try again</button></main> : null;
  return session.user ? <Console onLogout={reload} /> : <Login session={session} onLogin={reload} />;
}

function Login({ session, onLogin }: { session: Session; onLogin: () => void }) {
  const [user, setUser] = useState(session.demoLogin?.user ?? '');
  const [password, setPassword] = useState(session.demoLogin?.password ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/login', { user, password });
      onLogin();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <main className="notice">
      <form className="login" onSubmit={submit}>
        <h1>NDR Rescue</h1>
        <p>Desk console for failed deliveries.</p>
        <label>User name<input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" /></label>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
        {session.demoLogin && <p className="hint">The test login is filled in. This demo runs on sandbox data.</p>}
      </form>
    </main>
  );
}

const minutes = (m: number | null) => (m === null ? '–' : m < 1 ? 'under 1 min' : m < 90 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`);
const seconds = (s: number | null) => (s === null ? '–' : s < 10 ? `${s.toFixed(1)} s` : `${Math.round(s)} s`);
const EMPTY = { status: '', reason: '', brand: '', lang: '', q: '' };

function Console({ onLogout }: { onLogout: () => void }) {
  const [source, setSource] = useState('pilot');
  const [filters, setFilters] = useState(EMPTY);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(() => location.hash.slice(1) || null);
  const [version, setVersion] = useState(0);
  const [trying, setTrying] = useState(false);
  const [search, setSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);

  const query = new URLSearchParams({ source, page: String(page), ...filters });
  const list = useLoad<{ total: number; pageSize: number; rows: Row[] }>(`/api/ops/conversations?${query}`);
  const stats = useLoad<Metrics>(`/api/ops/metrics?source=${source}`);
  const brands = useLoad<Record<string, unknown>>('/api/ops/brands');
  const connected = useStream('/api/ops/stream', (ids) => {
    void list.reload();
    void stats.reload();
    if (ids.size === 0 || (selected && ids.has(selected))) setVersion((v) => v + 1);
  });
  useEffect(() => history.replaceState(null, '', selected ? `#${selected}` : location.pathname), [selected]);

  useEffect(() => {
    if (search === filters.q) return;
    const t = setTimeout(() => set({ q: search }), 250);
    return () => clearTimeout(t);
  }, [search]);

  const set = (change: Partial<typeof EMPTY>) => (setFilters({ ...filters, ...change }), setPage(1));
  const m = stats.data;
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  const filtered = Object.values(filters).some(Boolean);
  const hidden = [filters.reason, filters.lang, filters.brand].filter(Boolean).length;
  const clear = () => (setSearch(''), set(EMPTY));
  useEffect(() => void (document.title = m?.needsHuman ? `(${m.needsHuman}) NDR Rescue` : 'NDR Rescue'), [m?.needsHuman]);

  return (
    <div className={`console ${selected ? 'has-selection' : ''}`}>
      <header className="topbar">
        <h1>NDR Rescue</h1>
        <nav aria-label="Traffic">
          {[['pilot', 'Pilot'], ['demo', 'Try-outs'], ['eval', 'Test runs']].map(([key, label]) => (
            <button key={key} aria-pressed={source === key} onClick={() => (setSource(key!), clear(), setSelected(null))}>{label}</button>
          ))}
        </nav>
        <button className="primary" onClick={() => setTrying(true)}>Try as a customer</button>
        <button className="quiet" onClick={() => api('/api/logout', {}).then(onLogout)}>Log out</button>
      </header>

      {!connected && <p className="offline" role="status">Connection lost. Trying again…</p>}
      <dl className="metrics">
        <div><dt>Contacted</dt><dd>{m?.contacted ?? '–'}</dd><small>{m ? `${m.queued} in queue` : ''}</small></div>
        <div><dt>Replied</dt><dd>{m?.replied ?? '–'}</dd><small>{m?.contacted ? `${Math.round((100 * m.replied) / m.contacted)}% of contacted` : ''}</small></div>
        <div><dt>Resolved</dt><dd>{m?.resolved ?? '–'}</dd><small>{m ? `${m.returned} returned, ${m.optedOut} opted out` : ''}</small></div>
        <div className="lead"><dt>Rescued</dt><dd>{m?.rescuedPct == null ? '–' : `${m.rescuedPct.toFixed(1)}%`}</dd><small>{m ? `${m.rescued} fixes accepted by the TMS` : ''}</small></div>
        <div><dt>Agent answers in</dt><dd>{seconds(m?.medianSecondsToAnswer ?? null)}</dd><small>{m?.slowSecondsToAnswer == null ? '' : `95% within ${seconds(m.slowSecondsToAnswer)}`}</small></div>
        <div><dt>Median time to resolve</dt><dd>{minutes(m?.medianMinutesToResolve ?? null)}</dd><small>from first message</small></div>
        <div><dt>Cost per rescue</dt><dd>{m?.costPerRescuedInr == null ? '–' : `₹${m.costPerRescuedInr.toFixed(2)}`}</dd><small>{m ? `${m.llmCalls} LLM calls, limit ₹10` : ''}</small></div>
        <button className={m?.needsHuman ? 'attention' : ''} onClick={() => set({ status: filters.status === 'needs_human' ? '' : 'needs_human' })} aria-pressed={filters.status === 'needs_human'}>
          <span>Needs the desk</span><strong>{m?.needsHuman ?? '–'}</strong>
        </button>
      </dl>

      <section className="list" aria-label="Conversations">
        <div className="filters">
          <input type="search" placeholder="Search AWB or customer" aria-label="Search by AWB or customer" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="chips" role="group" aria-label="Status">
            {[['', 'All'], ['needs_human', 'Needs desk'], ['active', 'Waiting'], ['resolved', 'Resolved']].map(([key, label]) => (
              <button key={key} aria-pressed={filters.status === key} onClick={() => set({ status: key! })}>{label}</button>
            ))}
            <button aria-expanded={showFilters} aria-pressed={hidden > 0} onClick={() => setShowFilters(!showFilters)}>{hidden ? `Filters (${hidden})` : 'Filters'}</button>
          </div>
          {showFilters && (
            <div className="more">
              <Select label="Status" value={filters.status} onChange={(status) => set({ status })} options={{ needs_human: 'Needs the desk', ...STATUSES }} />
              <Select label="Reason" value={filters.reason} onChange={(reason) => set({ reason })} options={REASON_NAMES} />
              <Select label="Language" value={filters.lang} onChange={(lang) => set({ lang })} options={LANG_NAMES} />
              <BrandSelect source={source} value={filters.brand} known={Object.keys(brands.data ?? {})} rows={list.data?.rows ?? []} onChange={(brand) => set({ brand })} />
            </div>
          )}
        </div>
        {list.error && <p className="error" role="alert">{list.error}</p>}
        <ul>
          {!list.data && !list.error && Array.from({ length: 8 }, (_, i) => <li key={i} className="skeleton" aria-hidden />)}
          {list.data?.rows.map((r) => (
            <li key={r.id}>
              <button className="row" aria-current={r.id === selected} onClick={() => setSelected(r.id)}>
                <Avatar name={r.customer} />
                <span className="who">{r.customer}<time title={dateTime(r.lastAt)}>{shortTime(r.lastAt)}</time></span>
                <span className="last">{r.lastText ?? 'Not contacted yet'}</span>
                <span className="what"><span>{r.brand}, {REASON_NAMES[r.reason]}</span><span className={`tag ${r.needsHuman ? 'warn' : r.outcome && ['reattempt', 'address', 'prepaid'].includes(r.outcome) ? 'good' : ''}`}>{r.needsHuman && !r.humanActive ? r.needsHuman : statusLabel(r)}</span></span>
              </button>
            </li>
          ))}
        </ul>
        {list.data?.rows.length === 0 && (
          <p className="empty">{filtered ? <>Nothing matches. <button className="link" onClick={clear}>Clear filters</button></> : source === 'demo' ? 'Use "Try as a customer" to start one.' : 'No conversations yet.'}</p>
        )}
        {pages > 1 && (
          <footer>
            <button disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</button>
            <span>{page} of {pages}</span>
            <button disabled={page === pages} onClick={() => setPage(page + 1)}>Older</button>
          </footer>
        )}
      </section>

      {selected ? <Conversation key={selected} id={selected} version={version} onClose={() => setSelected(null)} /> : (
        <section className="placeholder">
          <h2>See the agent rescue a delivery</h2>
          <p>Start a failed delivery in the sandbox and answer as the customer. The chat, the timeline and the shipment update here live.</p>
          <button className="primary" onClick={() => setTrying(true)}>Try as a customer</button>
          <p className="hint">Or pick a conversation on the left to read it or take over.</p>
        </section>
      )}
      {trying && <TryOut onClose={() => setTrying(false)} onStarted={(id) => (setTrying(false), setSource('demo'), clear(), setSelected(id))} />}
    </div>
  );
}

function Select({ label, value, options, onChange }: { label: string; value: string; options: Record<string, string>; onChange: (v: string) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{label}: all</option>
      {Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
    </select>
  );
}

/** Brands with their own settings, plus those seen in the list. */
function BrandSelect({ source, value, known, rows, onChange }: { source: string; value: string; known: string[]; rows: Row[]; onChange: (v: string) => void }) {
  const [seen, setSeen] = useState<string[]>([]);
  useEffect(() => setSeen([]), [source]);
  useEffect(() => setSeen((s) => [...new Set([...s, ...rows.map((r) => r.brand)])]), [rows]);
  const all = [...new Set([...known.filter((b) => b !== 'default'), ...seen])].sort();
  return <Select label="Brand" value={value} onChange={onChange} options={Object.fromEntries(all.map((b) => [b, b]))} />;
}

function TryOut({ onClose, onStarted }: { onClose: () => void; onStarted: (id: string) => void }) {
  const [reason, setReason] = useState('CUSTOMER_NOT_REACHABLE');
  const [language, setLanguage] = useState('hinglish');
  const [name, setName] = useState('Asha');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const close = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', close);
    return () => removeEventListener('keydown', close);
  }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    // Opened now, because browsers block windows that open after a wait.
    const tab = window.open('', '_blank');
    try {
      const { id, chatUrl } = await api<{ id: string; chatUrl: string }>('/api/ops/demo', { reason_code: reason, language, customer_name: name });
      if (tab) tab.location.href = chatUrl;
      onStarted(id);
    } catch (e) {
      tab?.close();
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <div className="backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="try-title" onSubmit={submit}>
        <h2 id="try-title">Try as a customer</h2>
        <p>Creates a new failed delivery in the TMS sandbox and opens its chat in a new tab.</p>
        <label>Why it failed<select autoFocus value={reason} onChange={(e) => setReason(e.target.value)}>{Object.entries(REASON_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Language<select value={language} onChange={(e) => setLanguage(e.target.value)}>{Object.entries(LANG_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Customer name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? 'Creating…' : 'Start chat'}</button></div>
      </form>
    </div>
  );
}
