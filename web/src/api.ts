import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Fired when the server no longer knows us, so that the console can show the login again. */
export const SESSION_EXPIRED = 'session-expired';

export async function api<T>(path: string, body?: unknown, timeoutMs = 90_000): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs);
  const res = await fetch(path, body === undefined ? { signal } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && path.startsWith('/api/ops/')) dispatchEvent(new Event(SESSION_EXPIRED));
  if (!res.ok) throw new ApiError(res.status, json.error ?? 'Something went wrong');
  return json as T;
}

/** Loads a path and keeps the old data on screen while it reloads. */
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(path);
  current.current = path;
  const started = useRef(0);
  const shown = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const n = ++started.current;
    // Answers can overtake each other. An older one must not replace a newer one.
    const isNews = () => current.current === path && n > shown.current && (shown.current = n);
    try {
      const next = await api<T>(path);
      if (isNews()) (setData(next), setError(null));
    } catch (e) {
      if (isNews()) setError((e as Error).message);
    }
  }, [path]);
  useEffect(() => void reload(), [reload]);
  return { data, error, reload };
}

const MIN_GAP_MS = 300;

/**
 * Calls back when a conversation changes: at once, then at most every 300 ms. Also after a
 * reconnect, when events may have been missed. Returns false while the connection is down.
 */
export function useStream(path: string, onChange: (ids: Set<string>) => void): boolean {
  const callback = useRef(onChange);
  callback.current = onChange;
  const [connected, setConnected] = useState(true);
  useEffect(() => {
    const ids = new Set<string>();
    let timer: number | undefined;
    let retry: number | undefined;
    let last = 0;
    let source: EventSource;
    const flush = () => {
      timer = undefined;
      last = Date.now();
      const batch = new Set(ids);
      ids.clear();
      callback.current(batch);
    };
    const schedule = () => (timer ??= window.setTimeout(flush, Math.max(0, last + MIN_GAP_MS - Date.now())));
    const connect = () => {
      source = new EventSource(path);
      source.onmessage = (e) => (ids.add(e.data), schedule());
      source.onopen = () => (setConnected(true), schedule());
      source.onerror = () => {
        setConnected(false);
        // The browser reconnects by itself after a dropped line, but gives up after an error page.
        if (source.readyState === EventSource.CLOSED) retry = window.setTimeout(connect, 5000);
      };
    };
    const reconnect = () => (clearTimeout(retry), source.close(), connect());
    const offline = () => setConnected(false);
    connect();
    addEventListener('online', reconnect);
    addEventListener('offline', offline);
    return () => {
      removeEventListener('online', reconnect);
      removeEventListener('offline', offline);
      source.close();
      clearTimeout(timer);
      clearTimeout(retry);
    };
  }, [path]);
  return connected;
}

export const LANG_NAMES: Record<string, string> = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };
export const REASON_NAMES: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Not reachable', ADDRESS_ISSUE: 'Address issue', FUTURE_DELIVERY_REQUESTED: 'Later delivery', CUSTOMER_REFUSED: 'Refused', COD_NOT_READY: 'Cash not ready',
};
export const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
export const dateTime = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
export const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const istDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
/** Today, Yesterday, or the date: the chips between messages. */
export function dayLabel(iso: string): string {
  const key = istDay(new Date(iso));
  if (key === istDay(new Date())) return 'Today';
  if (key === istDay(new Date(Date.now() - 86_400_000))) return 'Yesterday';
  return day(key);
}
/** For lists: the time today, otherwise the day. */
export const shortTime = (iso: string) => {
  const label = dayLabel(iso);
  return label === 'Today' ? time(iso) : label === 'Yesterday' ? label : label.replace(/^\w+,? /, '');
};
