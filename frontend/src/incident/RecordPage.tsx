import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { IncidentRecord } from '@cockpit/protocol';
import { api, operatorKey } from './api';
import { PhotoView } from './bits';
import { IncidentMap } from './IncidentMap';
import { applyEvents, clockTime, describe, duration, emptyState, isRoutine, nameOf } from './model';
import './incident.css';

/** Read-only. Move the slider to see what was known at that moment. */
export function RecordPage() {
  const { id = '' } = useParams();
  const [record, setRecord] = useState<IncidentRecord | null>(null);
  const [error, setError] = useState('');
  const [upTo, setUpTo] = useState(0);
  const [find, setFind] = useState('');
  const [person, setPerson] = useState('');
  const [all, setAll] = useState(false);
  useEffect(() => {
    api
      .record(operatorKey.get(), id)
      .then((r) => {
        setRecord(r);
        setUpTo(r.events.length);
      })
      .catch((e: Error) => setError(e.message));
  }, [id]);
  const whole = useMemo(() => applyEvents(emptyState(), record?.events ?? []), [record]);
  const then = useMemo(() => applyEvents(emptyState(), (record?.events ?? []).slice(0, upTo)), [record, upTo]);
  if (error)
    return (
      <main className="page">
        <h1>Record</h1>
        <p className="error" role="alert">
          {error}
        </p>
        <Link to="/incidents">Back to incidents</Link>
      </main>
    );
  if (!record)
    return (
      <main className="page">
        <h1>Loading record…</h1>
      </main>
    );

  const { summary, events } = record;
  const shown = events
    .slice(0, upTo)
    .map((e) => ({ e, text: describe(e, whole) }))
    .filter(
      ({ e, text }) =>
        (all || !isRoutine(e)) &&
        (!person || e.actor === person || (e.data as { participantId?: string }).participantId === person) &&
        text.toLowerCase().includes(find.toLowerCase()),
    );
  const moment = events[upTo - 1];

  return (
    <main className="page record">
      <Link to="/incidents">← Incidents</Link>
      <h1>{summary.title}</h1>
      <p>
        Started {new Date(summary.startedAt).toLocaleString()}.{' '}
        {summary.endedAt
          ? `Ended ${new Date(summary.endedAt).toLocaleString()}, Lasted ${duration(summary.endedAt - summary.startedAt)}`
          : 'Still live. This record is not final.'}
      </p>
      <p className={record.intact ? 'ok' : 'error'} role="status">
        {record.intact
          ? 'Record checked: nothing has been changed.'
          : 'Warning: this record has been changed since it was written.'}
      </p>
      <section className="card">
        <h2>Who took part</h2>
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Joined</th>
              <th>Left</th>
            </tr>
          </thead>
          <tbody>
            {Object.values(whole.people).map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{p.role || '–'}</td>
                <td>{clockTime(p.joinedAt)}</td>
                <td>{p.leftAt ? clockTime(p.leftAt) : summary.endedAt ? 'Stayed to the end' : 'Still in'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card">
        <h2>What was known at {moment ? clockTime(moment.at) : '–'}</h2>
        <input
          type="range"
          aria-label="Moment in the incident"
          aria-valuetext={moment && clockTime(moment.at)}
          min={1}
          max={events.length}
          value={upTo}
          onChange={(e) => setUpTo(Number(e.target.value))}
        />
        <div className="record-map">
          <IncidentMap
            incident={then.location}
            earlier={then.earlier}
            places={Object.values(then.places)}
            people={Object.values(then.people).flatMap((p) =>
              p.location && p.leftAt === null
                ? [{ id: p.id, name: p.name, location: p.location, freshness: 'live' as const, me: false }]
                : [],
            )}
            drones={Object.values(then.drones).flatMap((d) =>
              d.location
                ? [
                    {
                      id: d.id,
                      name: nameOf(then, d.id),
                      location: d.location,
                      heading: null,
                      freshness: 'live' as const,
                      selected: false,
                    },
                  ]
                : [],
            )}
          />
        </div>
        <p className="hint">Positions are the last ones recorded before this moment.</p>
      </section>
      <section className="card">
        <h2>Timeline</h2>
        <div className="row">
          <input
            aria-label="Search the timeline"
            placeholder="Search"
            value={find}
            onChange={(e) => setFind(e.target.value)}
          />
          <select aria-label="Person" value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Everyone</option>
            {Object.values(whole.people).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Include positions,
            receipts and simulator faults
          </label>
        </div>
        <ol className="plain log" aria-label="Timeline">
          {shown.map(({ e, text }) => (
            <li key={e.id}>
              <time>{clockTime(e.at)}</time> {text}
              {e.type === 'message.sent' && e.audience && <span className="hint"> (private)</span>}
              {e.type === 'photo.shared' && (
                <PhotoView incidentId={id} mediaId={e.data.mediaId} alt={e.data.caption || 'Shared photo'} />
              )}
            </li>
          ))}
          {shown.length === 0 && <li className="hint">Nothing matches.</li>}
        </ol>
      </section>
    </main>
  );
}
