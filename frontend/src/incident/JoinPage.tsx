import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { bug } from './lab';
import { api, newId, session } from './api';
import { Field } from './bits';
import './incident.css';

const ROLES = [
  'Fire',
  'Police',
  'Medical',
  'Utility or hazmat',
  'Site staff',
  'Drone operator',
  'Management',
  'Volunteer',
];
const memoryKey = (token: string) => `incident-me:${token}`;
interface Remembered {
  name: string;
  role: string;
  requestId: string;
}

export function JoinPage() {
  const go = useNavigate();
  const token = window.location.hash.slice(1);
  const [title, setTitle] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [share, setShare] = useState(true);
  const [before, setBefore] = useState<Remembered | null>(
    () => JSON.parse(localStorage.getItem(memoryKey(token)) ?? 'null') as Remembered | null,
  );
  const requestId = useRef(newId());

  useEffect(() => {
    api
      .preview(token)
      .then((p) => setTitle(p.title))
      .catch((e: Error) => setError(e.message));
  }, [token]);

  const join = async (who: Remembered) => {
    if (busy) return;
    setBusy(!bug('join-twice'));
    setError('');
    try {
      const s = await api.join({ token, ...who });
      // So that closing the tab and opening the link again does not make a second "you".
      localStorage.setItem(memoryKey(token), JSON.stringify(who));
      session.set({ ...s, joinToken: token, shareLocation: share });
      go('/incident', { replace: true });
    } catch (e) {
      setError((e as Error).message);
      if (who.requestId !== requestId.current) {
        localStorage.removeItem(memoryKey(token));
        setBefore(null);
      }
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void join({ name, role, requestId: bug('join-twice') ? newId() : requestId.current });
  };

  return (
    <main className="page page-narrow">
      <p className="hint">You are joining a live incident</p>
      <h1>{title ?? (error ? 'Cannot join' : 'Loading…')}</h1>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {title && (
        <form className="card" onSubmit={submit}>
          {before && (
            <>
              <button type="button" className="primary" disabled={busy} onClick={() => void join(before)}>
                Continue as {before.name}
              </button>
              <p className="hint">Or join as someone else:</p>
            </>
          )}
          <Field label="Your name">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              autoComplete="name"
              autoFocus
              required
            />
          </Field>
          <Field label="Your role (optional)">
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">Not set</option>
              {ROLES.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </Field>
          <label className="check">
            <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /> Share my location
            with everyone in this incident
          </label>
          <button className={before ? '' : 'primary'} disabled={busy}>
            {busy ? 'Joining…' : 'Join'}
          </button>
          <p className="hint">
            Everything said and shared here is kept in the incident record, including private messages.
          </p>
        </form>
      )}
    </main>
  );
}
