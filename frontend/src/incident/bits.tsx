import { useEffect, useState, type ReactNode } from 'react';
import type { Freshness } from '@cockpit/protocol';
import { api, operatorKey, session } from './api';

export const FRESH_LABEL: Record<Freshness, string> = {
  live: 'Live',
  delayed: 'Delayed',
  stale: 'Stale',
  disconnected: 'Disconnected',
  unavailable: 'Unavailable',
};

/** The only way a freshness state is shown anywhere. Always a word, never colour alone. */
export function Fresh({ state, age, what }: { state: Freshness; age?: string; what?: string }) {
  return (
    <span className={`fresh fresh-${state}`} aria-label={what ? `${what}: ${FRESH_LABEL[state]}` : undefined}>
      {FRESH_LABEL[state]}
      {age && state !== 'live' && state !== 'unavailable' ? `, ${age}` : ''}
    </span>
  );
}

/** Re-renders every half second, so ages and freshness move on even when no data arrives. */
export function useTick(ms = 500): void {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function PhotoView({ incidentId, mediaId, alt }: { incidentId: string; mediaId: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let made: string | null = null;
    let gone = false;
    setFailed(false);
    api
      .photo(incidentId, mediaId, { session: session.get()?.sessionToken, operatorKey: operatorKey.get() })
      .then((b) => {
        if (gone) return;
        made = URL.createObjectURL(b);
        setUrl(made);
      })
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [incidentId, mediaId, attempt]);
  if (failed)
    return (
      <button type="button" className="photo-missing" onClick={() => setAttempt((n) => n + 1)}>
        Photo did not load. Try again
      </button>
    );
  return url ? <img className="photo" src={url} alt={alt} /> : <div className="photo-missing">Loading photo…</div>;
}
