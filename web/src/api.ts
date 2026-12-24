import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

const signedOutListeners = new Set<() => void>();
/** Called when the server no longer knows this device. */
export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener);
  return () => { signedOutListeners.delete(listener); };
}

export async function api<T = any>(method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${route}`, {
    method,
    headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  let data: any = null;
  try { data = await response.json(); } catch { data = null; }
  if (response.status === 401) for (const listener of signedOutListeners) listener();
  if (!response.ok) throw new Error(data?.error ?? `Request failed (${response.status}).`);
  return data as T;
}

// One event stream for the whole page. Events only say which topics changed.
type Listener = (topics: string[]) => void;
const listeners = new Set<Listener>();
let source: EventSource | null = null;
let connected = true;
const connectionListeners = new Set<() => void>();
function setConnected(next: boolean): void {
  if (connected === next) return;
  connected = next;
  for (const listener of connectionListeners) listener();
}

function ensureStream(): void {
  if (source) return;
  source = new EventSource('/api/events');
  source.onmessage = (event) => {
    try {
      const { topics } = JSON.parse(event.data) as { topics: string[] };
      for (const listener of listeners) listener(topics);
    } catch { /* ignore malformed events */ }
  };
  // After a reconnect anything may have changed.
  source.onopen = () => {
    setConnected(true);
    for (const listener of listeners) listener(['*']);
  };
  source.onerror = () => {
    setConnected(false);
    // The browser retries by itself unless it has given up.
    if (source?.readyState !== EventSource.CLOSED) return;
    source = null;
    // Refused rather than unreachable, perhaps; this finds out.
    void api('GET', '/meta').catch(() => undefined);
    setTimeout(ensureStream, 3000);
  };
}

/** False while the app does not answer, for example because it was quit. */
export function useConnected(): boolean {
  return useSyncExternalStore((listener) => {
    connectionListeners.add(listener);
    return () => { connectionListeners.delete(listener); };
  }, () => connected);
}

/** Load a resource and keep it fresh: refetch whenever one of `topics` is reported changed. */
export function useLive<T>(route: string | null, topics: string[]): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const again = useRef(false);
  const current = useRef(route);
  current.current = route;

  const load = useCallback(async () => {
    const wanted = current.current;
    if (!wanted) return;
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      const result = await api<T>('GET', wanted);
      if (current.current === wanted) {
        setData(result);
        setError(null);
      }
    } catch (failure) {
      if (current.current === wanted) setError(failure instanceof Error ? failure.message : 'Could not load.');
    } finally {
      busy.current = false;
      if (again.current) {
        again.current = false;
        void load();
      }
    }
  }, []);

  const key = topics.join('|');
  useEffect(() => {
    setData(null);
    setError(null);
    if (!route) return undefined;
    void load();
    ensureStream();
    const wanted = key.split('|');
    const listener: Listener = (changed) => {
      if (changed.includes('*') || changed.some((topic) => wanted.includes(topic))) void load();
    };
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [route, key, load]);

  return { data, error, reload: load };
}

/** Run an action, surfacing its error text. */
export function useAction(): { run: (fn: () => Promise<unknown>) => Promise<boolean>; error: string | null; busy: boolean; clear: () => void } {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Something went wrong.');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { run, error, busy, clear: () => setError(null) };
}

export function money(value: number | null | undefined, currency = 'USD'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  const digits = Math.abs(value) >= 100 ? 2 : Math.abs(value) >= 1 ? 3 : 4;
  const symbol = currency === 'USD' ? '$' : `${currency} `;
  return `${symbol}${value.toFixed(digits)}`;
}

export interface Spent { currency: string; cost: number }

/** What a run cost, to the cent once it is worth a dollar. Currencies are never added together. */
export function spending(spent: Spent[]): string {
  const amount = ({ cost, currency }: Spent) => (cost === 0 || cost >= 1 ? `${currency === 'USD' ? '$' : `${currency} `}${cost.toFixed(2)}` : money(cost, currency));
  return spent.length ? spent.map(amount).join(' + ') : '$0.00';
}

export function tokens(value: number | null | undefined): string {
  if (value === null || value === undefined) return '-';
  return value.toLocaleString('en-US');
}

export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function timeOfDay(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function dateTime(at: number): string {
  return new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

export function day(at: number): string {
  const date = new Date(at);
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}

/** "1 call", "2 calls". */
export function count(number: number, thing: string): string {
  return `${number} ${thing}${number === 1 ? '' : 's'}`;
}

export function useHashRoute(): [string, (next: string) => void] {
  const [hash, setHash] = useState(() => window.location.hash.replace(/^#/, '') || '/');
  useEffect(() => {
    const onChange = () => setHash(window.location.hash.replace(/^#/, '') || '/');
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return [hash, (next) => { window.location.hash = next; }];
}
