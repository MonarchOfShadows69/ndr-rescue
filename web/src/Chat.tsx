import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, time, useLoad, useStream } from './api.ts';

interface ChatData {
  brand: string;
  optedOut: boolean;
  messages: { id: number; at: string; mine: boolean; text: string }[];
}

/** Payment links from the TMS become links. Everything else stays plain text. */
function MessageText({ text }: { text: string }) {
  return text.split(/(https:\/\/[^\s]+)/).map((part, i) => (i % 2 ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part));
}

export function Chat({ token }: { token: string }) {
  const { data, error, reload } = useLoad<ChatData>(`/api/chat/${token}`);
  const [text, setText] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useStream(`/api/chat/${token}/stream`, () => void reload());

  const last = data?.messages.at(-1);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
    if (last && !last.mine) setWaiting(false);
  }, [last?.id]);
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setWaiting(false), 60_000);
    return () => clearTimeout(t);
  }, [waiting]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const message = text.trim();
    if (!message) return;
    setText('');
    setSendError(null);
    setWaiting(true);
    try {
      await api(`/api/chat/${token}/messages`, { text: message });
    } catch (e) {
      setText(message);
      setWaiting(false);
      setSendError(`Not sent. ${(e as Error).message}`);
    }
  }

  if (error && !data) return <main className="notice"><h1>Chat not found</h1><p>Please open the link from your message again.</p></main>;
  return (
    <main className="chat-page">
      <header className="chat-head">
        <span className="avatar" aria-hidden>D</span>
        <div>
          <h1>Dellivery</h1>
          <p>{data ? `About your ${data.brand} order` : 'Loading'}</p>
        </div>
      </header>
      <section className="chat-log" aria-live="polite" aria-label="Messages">
        {data?.messages.map((m) => (
          <div key={m.id} className={`bubble ${m.mine ? 'mine' : ''}`}>
            <MessageText text={m.text} />
            <time>{time(m.at)}</time>
          </div>
        ))}
        {waiting && !data?.optedOut && <div className="bubble typing" aria-label="Typing"><i /><i /><i /></div>}
        {data?.optedOut && <p className="chat-note">You opted out. No more messages will be sent.</p>}
        <div ref={end} />
      </section>
      <form className="chat-form" onSubmit={send}>
        {sendError && <p className="error" role="alert">{sendError}</p>}
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message" aria-label="Message" maxLength={2000} autoFocus autoComplete="off" />
        <button disabled={!text.trim()}>Send</button>
      </form>
    </main>
  );
}
