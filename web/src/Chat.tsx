import { useEffect, useRef, useState } from 'react';
import { api, ApiError, useLoad, useStream } from './api.ts';
import { Composer, MessageList, type Delivery, type Message } from './Messages.tsx';

interface ChatData {
  brand: string;
  optedOut: boolean;
  typing: boolean;
  quickReplies: string[];
  messages: { id: number; at: string; author: 'customer' | 'agent' | 'human'; text: string; clientId: string | null }[];
}
interface Outgoing { clientId: string; text: string; at: string; delivery: Delivery; /** It failed for lack of a connection, so it is sent again without asking. */ auto?: boolean }

/** crypto.randomUUID is missing on plain http pages, which a self-hosted copy may be. */
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const SEND_TIMEOUT_MS = 15_000;
const RETRY_MS = 4_000;

export function Chat({ token }: { token: string }) {
  const { data, error, reload } = useLoad<ChatData>(`/api/chat/${token}`);
  const connected = useStream(`/api/chat/${token}/stream`, () => void reload());
  const { outbox, send, retry, problem } = useOutbox(token, reload);
  useEffect(() => void (document.title = 'Dellivery'), []);

  if (error && !data) {
    return <main className="notice"><h1>{error === 'no such chat' ? 'Chat not found' : 'Cannot load the chat'}</h1><p>{error === 'no such chat' ? 'Please open the link from your message again.' : 'Please check your connection.'}</p><button onClick={reload}>Try again</button></main>;
  }

  const saved = data?.messages ?? [];
  const answeredUpTo = saved.findLast((m) => m.author !== 'customer')?.id ?? 0;
  const savedIds = new Set(saved.map((m) => m.clientId));
  const unsaved = outbox.filter((o) => !savedIds.has(o.clientId));
  const messages: Message[] = [
    ...saved.map((m): Message => ({
      key: m.clientId ?? String(m.id), at: m.at, text: m.text,
      ...(m.author === 'customer'
        ? { side: 'out', delivery: m.id < answeredUpTo || data!.typing ? 'read' : 'sent' }
        : { side: 'in', label: m.author === 'human' ? 'Dellivery support' : undefined }),
    })),
    ...unsaved.map((o): Message => ({ key: o.clientId, at: o.at, text: o.text, side: 'out', delivery: o.delivery, onRetry: o.delivery === 'failed' ? () => retry(o) : undefined })),
  ];
  const buttons = data && unsaved.length === 0 ? data.quickReplies : [];

  return (
    <main className="chat-page">
      <header className="chat-head">
        <span className="avatar brand" aria-hidden>D</span>
        <div>
          <h1>Dellivery</h1>
          <p role="status">{!connected ? 'Connecting…' : data?.typing ? 'typing…' : data ? `About your ${data.brand} order` : 'Loading…'}</p>
        </div>
      </header>
      <MessageList messages={messages} typing={data?.typing}>
        {buttons.length > 0 && (
          <div className="quick" role="group" aria-label="Quick replies">
            {buttons.map((b) => <button key={b} onClick={() => send(b)}>{b}</button>)}
          </div>
        )}
        {data?.optedOut && <p className="chip">You opted out. We will not message you again.</p>}
      </MessageList>
      {problem && <p className="error" role="alert">{problem}</p>}
      <Composer onSend={send} placeholder="Type a message" />
    </main>
  );
}

/** Shows a message the moment it is sent, sends in order, and keeps what failed so that nothing is lost. */
function useOutbox(token: string, reload: () => Promise<void>) {
  const [outbox, setOutbox] = useState<Outgoing[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const line = useRef(Promise.resolve());
  const mark = (clientId: string, delivery: Delivery, auto = false) => setOutbox((all) => all.map((o) => (o.clientId === clientId ? { ...o, delivery, auto } : o)));

  function deliver(o: Outgoing) {
    line.current = line.current.then(async () => {
      try {
        // The server drops a second copy with the same id, so trying again is always safe.
        await api(`/api/chat/${token}/messages`, { text: o.text, client_id: o.clientId }, SEND_TIMEOUT_MS);
        mark(o.clientId, 'sent');
        setProblem(null);
        await reload();
      } catch (e) {
        const refused = e instanceof ApiError && e.status < 500;
        mark(o.clientId, 'failed', !refused);
        setProblem(refused ? e.message : 'No connection. Your message will be sent when you are back online.');
      }
    });
  }
  function send(text: string) {
    const o: Outgoing = { clientId: newId(), text, at: new Date().toISOString(), delivery: 'sending' };
    setOutbox((all) => [...all, o]);
    deliver(o);
  }
  function retry(o: Outgoing) {
    mark(o.clientId, 'sending');
    deliver(o);
  }

  // A timer, because browsers say "online" a moment before the network really works.
  useEffect(() => {
    const unsent = outbox.filter((o) => o.delivery === 'failed' && o.auto);
    if (unsent.length === 0) return;
    const t = setTimeout(() => unsent.forEach(retry), RETRY_MS);
    return () => clearTimeout(t);
  }, [outbox]);
  return { outbox, send, retry, problem };
}
