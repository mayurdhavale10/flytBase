import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { bug } from './lab';
import { ApiError, api, deviceKey, newId, session } from './api';
import './incident.css';

/** Opening the link is joining: no form, no typing. Who you are is asked when you first add something. */
export function JoinPage() {
  const go = useNavigate();
  const token = window.location.hash.slice(1);
  const [error, setError] = useState<ApiError | null>(null);
  const opened = useRef(false);

  const open = useCallback(
    async (asNew: boolean) => {
      setError(null);
      const again = !asNew && !bug('join-twice');
      if (again && session.get()?.joinToken === token) return go('/incident', { replace: true });
      const before = again ? localStorage.getItem(deviceKey(token)) : null;
      const requestId = before ?? newId();
      // Kept before asking, so a lost answer on a weak network does not make a second person either.
      localStorage.setItem(deviceKey(token), requestId);
      try {
        session.set({
          ...(await api.join({ token, requestId })),
          joinToken: token,
          shareLocation: false,
          back: !!before,
        });
        go('/incident', { replace: true });
      } catch (e) {
        setError(e instanceof ApiError ? e : new ApiError('unknown'));
      }
    },
    [go, token],
  );
  useEffect(() => {
    if (opened.current || !token) return;
    opened.current = true;
    void open(false);
  }, [open, token]);

  // For example after a reload, once access is over.
  if (!token)
    return (
      <main className="page page-narrow">
        <h1>You are not in an incident</h1>
        <p>To join one, open the full link you were sent. If the incident has ended, nobody can go back in.</p>
      </main>
    );

  return (
    <main className="page page-narrow">
      <h1>{error ? 'Cannot open the incident' : 'Opening the live incident…'}</h1>
      {error && (
        <>
          <p className="error" role="alert">
            {error.message}
          </p>
          {/* Only offer what can help: a bad or ended link stays that way. */}
          {error.code === 'left_incident' ? (
            <button type="button" className="primary" onClick={() => void open(true)}>
              Join as a new person
            </button>
          ) : (
            !['invalid_link', 'incident_ended'].includes(error.code) && (
              <button type="button" className="primary" onClick={() => void open(false)}>
                Try again
              </button>
            )
          )}
        </>
      )}
    </main>
  );
}
