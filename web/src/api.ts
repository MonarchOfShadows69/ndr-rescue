import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json.error ?? 'Something went wrong');
  return json as T;
}

/** Loads a path and keeps the old data on screen while it reloads. */
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(path);
  current.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const next = await api<T>(path);
      if (current.current === path) (setData(next), setError(null));
    } catch (e) {
      if (current.current === path) setError((e as Error).message);
    }
  }, [path]);
  useEffect(() => void reload(), [reload]);
  return { data, error, reload };
}

/** Calls back when a conversation changes, at most every 400 ms. Also after a reconnect, when events may have been missed. */
export function useStream(path: string, onChange: (ids: Set<string>) => void) {
  const callback = useRef(onChange);
  callback.current = onChange;
  useEffect(() => {
    const ids = new Set<string>();
    let timer: number | undefined;
    const flush = () => {
      timer = undefined;
      const batch = new Set(ids);
      ids.clear();
      callback.current(batch);
    };
    const schedule = () => (timer ??= window.setTimeout(flush, 400));
    const source = new EventSource(path);
    source.onmessage = (e) => (ids.add(e.data), schedule());
    source.onopen = schedule;
    return () => (source.close(), clearTimeout(timer));
  }, [path]);
}

export const LANG_NAMES: Record<string, string> = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };
export const REASON_NAMES: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Not reachable', ADDRESS_ISSUE: 'Address issue', FUTURE_DELIVERY_REQUESTED: 'Later delivery', CUSTOMER_REFUSED: 'Refused', COD_NOT_READY: 'Cash not ready',
};
export const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
export const dateTime = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
export const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
