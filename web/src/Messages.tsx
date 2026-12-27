import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { dayLabel, time } from './api.ts';

export type Delivery = 'sending' | 'failed' | 'sent' | 'read';
export interface Message {
  key: string;
  at: string;
  side: 'in' | 'out';
  text: string;
  /** Who wrote it, when that is not obvious from the side. */
  label?: string;
  delivery?: Delivery;
  onRetry?: () => void;
}

/** Links become links. Everything else stays plain text. */
function MessageText({ text }: { text: string }) {
  return text.split(/(https:\/\/[^\s]*[^\s.,!?)।])/).map((part, i) => (i % 2 ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part));
}

const DELIVERY_NAMES: Record<Delivery, string> = { sending: 'Sending', failed: 'Not sent', sent: 'Sent', read: 'Read' };
function Ticks({ delivery }: { delivery: Delivery }) {
  return (
    <svg className={`ticks ${delivery}`} viewBox="0 0 18 12" role="img" aria-label={DELIVERY_NAMES[delivery]}>
      {delivery === 'sending' && <><circle cx="11" cy="6" r="4.6" /><path d="M11 3.4V6l1.8 1.2" /></>}
      {delivery === 'failed' && <><circle cx="11" cy="6" r="4.8" /><path d="M11 3.4v3M11 8.4v.3" /></>}
      {(delivery === 'sent' || delivery === 'read') && <path d="M6 6.4 9 9.4 15.4 2.4" />}
      {delivery === 'read' && <path d="M1.4 6.4l3 3M8 5.6l2.8-3.2" />}
    </svg>
  );
}

function Bubble({ m, first }: { m: Message; first: boolean }) {
  return (
    <div className={`bubble ${m.side} ${first ? 'first' : ''}`}>
      {first && m.label && <strong className="author">{m.label}</strong>}
      <span className="text"><MessageText text={m.text} /></span>
      <span className="meta"><time dateTime={m.at}>{time(m.at)}</time>{m.delivery && <Ticks delivery={m.delivery} />}</span>
      {m.onRetry && <button className="link retry" onClick={m.onRetry}>Not sent. Tap to try again</button>}
    </div>
  );
}

const NEAR_BOTTOM_PX = 80;

/** The scrolling part of a chat. Follows new messages, unless the reader has scrolled up to read. */
export function MessageList({ messages, typing, children }: { messages: Message[]; typing?: boolean; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [unseen, setUnseen] = useState(0);
  const count = useRef(messages.length);
  const toBottom = () => {
    atBottom.current = true;
    setUnseen(0);
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  };

  useLayoutEffect(() => {
    const added = messages.length - count.current;
    count.current = messages.length;
    if (atBottom.current || (added > 0 && messages.at(-1)!.delivery === 'sending')) toBottom();
    else if (added > 0) setUnseen((n) => n + added);
  });
  useEffect(() => {
    // The phone keyboard opening, or the message box growing, must not hide the last message.
    const observer = new ResizeObserver(() => atBottom.current && toBottom());
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="log-frame">
      <div
        className="log" ref={box} role="log" aria-label="Messages" tabIndex={0}
        onScroll={(e) => {
          const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
          atBottom.current = scrollHeight - scrollTop - clientHeight < NEAR_BOTTOM_PX;
          if (atBottom.current && unseen) setUnseen(0);
        }}
      >
        {messages.map((m, i) => {
          const before = messages[i - 1];
          const newDay = !before || dayLabel(before.at) !== dayLabel(m.at);
          return (
            <Fragment key={m.key}>
              {newDay && <p className="chip">{dayLabel(m.at)}</p>}
              <Bubble m={m} first={newDay || before.side !== m.side || before.label !== m.label} />
            </Fragment>
          );
        })}
        {typing && <div className="bubble in first typing" role="status" aria-label="Typing"><i /><i /><i /></div>}
        {children}
      </div>
      {unseen > 0 && <button className="jump" onClick={toBottom}>{unseen} new {unseen === 1 ? 'message' : 'messages'}</button>}
    </div>
  );
}

/** Enter sends on a computer. On a phone it starts a new line, as in WhatsApp, and the button sends. */
export function Composer({ onSend, disabled, placeholder }: { onSend: (text: string) => void | Promise<boolean>; disabled?: boolean; placeholder: string }) {
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const isTouch = matchMedia('(pointer: coarse)').matches;
  useEffect(() => {
    if (!isTouch) box.current?.focus();
  }, []);
  useLayoutEffect(() => {
    const el = box.current!;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const message = text.trim();
    if (!message || disabled) return;
    setText('');
    // Refused by the server: put the words back rather than lose them.
    if ((await onSend(message)) === false) setText((now) => now || message);
    if (!isTouch) box.current?.focus();
  }
  function onKeyDown(e: KeyboardEvent) {
    // While a Hindi or Tamil keyboard is composing a word, Enter accepts the word.
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || isTouch) return;
    e.preventDefault();
    void send();
  }
  return (
    <form className="composer" onSubmit={send}>
      <textarea ref={box} rows={1} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} placeholder={placeholder} aria-label={placeholder} maxLength={2000} />
      <button className="send" disabled={disabled || !text.trim()} aria-label="Send">
        <svg viewBox="0 0 24 24" aria-hidden><path d="M3 20.5 21.5 12 3 3.5v6.6L15 12 3 13.9z" /></svg>
      </button>
    </form>
  );
}

const HUES = [160, 200, 262, 330, 24, 45];
/** Initials on a colour that stays the same for the same name. */
export function Avatar({ name }: { name: string }) {
  const hue = HUES[[...name].reduce((sum, c) => sum + c.codePointAt(0)!, 0) % HUES.length];
  const initials = name.split(/\s+/).slice(0, 2).map((w) => [...w][0] ?? '').join('').toUpperCase();
  return <span className="avatar" style={{ background: `hsl(${hue} 42% 38%)` }} aria-hidden>{initials}</span>;
}
