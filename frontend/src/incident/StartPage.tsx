import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { GeoPoint, IncidentSummary } from '@cockpit/protocol';
import { api, ApiError, operatorKey, session } from './api';
import { Field } from './bits';
import { IncidentMap } from './IncidentMap';
import { apiFetch } from '../api/client';
import { clockTime, duration } from './model';
import './incident.css';

/** Operator only: start an incident, or open a closed record. */
export function StartPage() {
  const go = useNavigate();
  const [key, setKey] = useState(operatorKey.get());
  const [list, setList] = useState<IncidentSummary[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [name, setName] = useState('');
  const [where, setWhere] = useState<GeoPoint | null>(null);

  const unlock = async (k: string) => {
    setError('');
    try {
      setList((await api.list(k)).incidents);
      operatorKey.set(k);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'operator_only') operatorKey.clear();
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    if (operatorKey.get()) void unlock(operatorKey.get());
  }, []);
  useEffect(() => {
    // Start the map where the drones are, which is where the site is.
    apiFetch<{ drones: Record<string, GeoPoint> }>('/api/control/state')
      .then((s) => {
        const d = Object.values(s.drones)[0];
        if (d) setWhere((w) => w ?? { latitude: d.latitude, longitude: d.longitude });
      })
      .catch(() => setError('Cannot reach the drone simulator. Is it running?'));
  }, []);

  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !where) return;
    setBusy(true);
    setError('');
    try {
      const s = await api.start(operatorKey.get(), { title, ownerName: name, location: where });
      session.set({ ...s, shareLocation: false });
      go('/incident');
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <main className="page">
      <h1>Incidents</h1>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!list ? (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            void unlock(key);
          }}
        >
          <Field label="Operator key">
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" required />
          </Field>
          <button className="primary">Continue</button>
        </form>
      ) : (
        <>
          <form className="card" onSubmit={start}>
            <h2>Start an incident</h2>
            <Field label="What is happening?">
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Fire at warehouse 3"
                maxLength={120}
                required
              />
            </Field>
            <Field label="Your name">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                autoComplete="name"
                required
              />
            </Field>
            <p className="hint">Tap the map to set where the incident is.</p>
            <div className="start-map">
              <IncidentMap incident={where} drones={[]} people={[]} places={[]} picking onPick={setWhere} />
            </div>
            <button className="primary" disabled={busy || !where}>
              {busy ? 'Starting…' : 'Start incident'}
            </button>
          </form>
          <section className="card">
            <h2>All incidents</h2>
            {list.length === 0 && <p className="hint">None yet.</p>}
            <ul className="plain">
              {list.map((i) => (
                <li key={i.id}>
                  <Link to={`/record/${i.id}`}>{i.title}</Link>
                  <span className="hint">
                    {' '}
                    {new Date(i.startedAt).toLocaleDateString()} {clockTime(i.startedAt)}, {i.participants}{' '}
                    {i.participants === 1 ? 'person' : 'people'},{' '}
                    {i.endedAt ? `closed after ${duration(i.endedAt - i.startedAt)}` : 'still live'}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
