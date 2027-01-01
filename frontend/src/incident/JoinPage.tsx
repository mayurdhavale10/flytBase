import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { bug } from './lab';
import { api, newId, session } from './api';
import './incident.css';

/** This device's id in this incident, so that opening the link again never makes a second "you". */
const deviceKey = (token: string) => `incident-me:${token}`;

/** Opening the link is joining: no form, no typing. Who you are is asked when you first add something. */
export function JoinPage() {
  const go = useNavigate();
  const token = window.location.hash.slice(1);
  const [error, setError] = useState('');
  const opened = useRef(false);

  const open = useCallback(
    async (asNew: boolean) => {
      setError('');
      const again = !asNew && !bug('join-twice');
      if (again && session.get()?.joinToken === token) return go('/incident', { replace: true });
      const requestId = (again && localStorage.getItem(deviceKey(token))) || newId();
      // Kept before asking, so a lost answer on a weak network does not make a second person either.
      localStorage.setItem(deviceKey(token), requestId);
      try {
        session.set({ ...(await api.join({ token, requestId })), joinToken: token, shareLocation: false });
        go('/incident', { replace: true });
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [go, token],
  );
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void open(false);
  }, [open]);

  return (
    <main className="page page-narrow">
      <h1>{error ? 'Cannot open the incident' : 'Opening the live incident…'}</h1>
      {error && (
        <>
          <p className="error" role="alert">
            {error}
          </p>
          <div className="row">
            <button type="button" className="primary" onClick={() => void open(false)}>
              Try again
            </button>
            <button type="button" onClick={() => void open(true)}>
              Join as a new person
            </button>
          </div>
        </>
      )}
    </main>
  );
}
