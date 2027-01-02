import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { PLACE_CATEGORIES, type GeoPoint, type PlaceCategory } from '@cockpit/protocol';
import { bug } from './lab';
import { inviteLink, joinAsSomebodyElse, operatorKey, session, type StoredSession } from './api';
import { Field, useTick } from './bits';
import { DronePanel } from './DronePanel';
import { IncidentMap } from './IncidentMap';
import { act, connectLive, personFreshness, serverNow, telemetryFreshness, useLive, isGuest } from './live';
import { CATEGORY_LABEL, ago, clockTime, duration, nameOf } from './model';
import { LogPanel, MessagesPanel, PeoplePanel, SummaryPanel, UrgentBanner } from './panels';
import { ui, useUi, type Tab } from './ui';
import { WhoAreYou, asSomebody } from './WhoAreYou';
import './incident.css';

const TABS: [Tab, string][] = [
  ['summary', 'Summary'],
  ['drones', 'Drones'],
  ['people', 'People'],
  ['messages', 'Messages'],
  ['log', 'History'],
];

export function LivePage() {
  const [who] = useState(session.get);
  const phase = useLive((s) => s.phase);
  useEffect(() => {
    if (!who) return;
    ui.reset();
    return connectLive(who);
  }, [who]);
  if (!who) return <Navigate to={operatorKey.get() ? '/incidents' : '/join'} replace />;
  if (phase === 'ended' || phase === 'left' || phase === 'no_access') {
    return (
      <main className="page page-narrow">
        <h1>
          {phase === 'ended'
            ? 'This incident has ended'
            : phase === 'left'
              ? 'You left the incident'
              : 'You no longer have access'}
        </h1>
        <p>
          {phase === 'ended'
            ? 'Live access has stopped for everyone.'
            : phase === 'left'
              ? 'Everyone can see that you left. To come back, open the link again.'
              : 'The incident has ended, or you left it.'}
        </p>
        {operatorKey.get() && <Link to="/incidents">Go to incidents and records</Link>}
      </main>
    );
  }
  return phase === 'connecting' ? (
    <main className="page page-narrow">
      <h1>Connecting…</h1>
    </main>
  ) : (
    <Incident who={who} />
  );
}

function Incident({ who }: { who: StoredSession }) {
  useTick();
  const s = useLive();
  const { tab, mapOnly, mode, droneId, focus } = useUi();
  const [inviting, setInviting] = useState(false);
  const [back, setBack] = useState(!!who.back);
  useEffect(keepScreenOn, []);
  const now = serverNow(s);
  const iOwn = s.state.owner === s.me;
  const self = s.state.people[s.me];
  // "Police 1" already says the role; "Ravi" does not.
  const you = self && (self.role && !self.name.startsWith(self.role) ? `${self.name}, ${self.role}` : self.name);
  useEffect(() => {
    const before = document.title;
    if (you) document.title = `${you} | ${s.state.title}`;
    return () => void (document.title = before);
  }, [you, s.state.title]);
  const unread = s.state.messages.filter((m) => m.sender !== s.me && !m.seen.includes(s.me)).length;

  const drones = Object.keys(s.state.drones).flatMap((id) => {
    const p = s.telemetry[id]?.global_position?.value.payload as { position?: GeoPoint } | undefined;
    const yaw = (s.telemetry[id]?.attitude?.value.payload as { yaw?: number } | undefined)?.yaw;
    const f = telemetryFreshness(s, id, 'global_position');
    if (typeof p?.position?.latitude !== 'number' || typeof p.position.longitude !== 'number') return [];
    return [
      {
        id,
        name: nameOf(s.state, id, s.source.names),
        location: bug('drone-offset') ? rounded(p.position) : p.position,
        heading: typeof yaw === 'number' ? yaw : null,
        freshness: f,
        selected: id === droneId,
      },
    ];
  });
  const people = Object.values(s.state.people).flatMap((p) => {
    const pos = s.positions[p.id];
    return pos && p.leftAt === null
      ? [
          {
            id: p.id,
            name: p.name,
            location: pos.value.location,
            freshness: personFreshness(s, p.id),
            me: p.id === s.me,
          },
        ]
      : [];
  });
  const pick = (p: GeoPoint) => {
    if (mode.type === 'draw')
      useUi.setState({ mode: { ...mode, points: mode.kind === 'point' ? [p] : [...mode.points, p] } });
    if (mode.type === 'move-incident') {
      void act({ type: 'incident.move', location: p });
      ui.mode({ type: 'browse' });
    }
  };
  // While changing a place, hide its old shape so only the new one is being drawn.
  const places = Object.values(s.state.places).filter(
    (p) => !(mode.type === 'draw' && mode.placeId === p.id && mode.points.length > 0),
  );

  return (
    <div className={`live${mapOnly ? ' map-only' : ''}${bug('send-covered') ? ' tall-tabs' : ''}`} data-tab={tab}>
      <header className="live-top">
        <div className="live-title">
          <h1>{s.state.title}</h1>
          {you && !self.guest && <span className="you">You are {you}</span>}
          <span role="timer" aria-label="Time since the incident started">
            {s.connected ? 'Live for' : 'Offline, running for'} {duration(now - s.state.startedAt)}
          </span>
        </div>
        <div className="row">
          <button type="button" className="primary" onClick={() => setInviting(!inviting)}>
            Invite
          </button>
          {iOwn && (
            <button type="button" onClick={() => ui.mode({ type: 'move-incident' })}>
              Move incident
            </button>
          )}
          {iOwn && (
            <button
              type="button"
              className="danger"
              onClick={() =>
                window.confirm('End this incident for everyone? Live access stops at once.') &&
                void act({ type: 'incident.end' })
              }
            >
              End incident
            </button>
          )}
          {!iOwn && (
            <button
              type="button"
              onClick={() =>
                window.confirm('Leave this incident? Everyone will see that you left.') && void act({ type: 'leave' })
              }
            >
              Leave
            </button>
          )}
        </div>
      </header>
      <div className="notices">
        {!s.connected && (
          <p className="offline" role="status">
            <strong>You are disconnected.</strong> What you see is from{' '}
            {s.lastContactAt ? `${clockTime(s.lastContactAt)} (${ago(now - s.lastContactAt)})` : 'earlier'}.
            Reconnecting…
          </p>
        )}
        {s.connected && !s.source.simulatorConnected && (
          <p className="offline" role="status">
            <strong>Drone data is disconnected.</strong> Drone positions are old. People and messages still work.
          </p>
        )}
        {isGuest(s) && (
          <p className="notice guest">
            You are watching as {s.state.people[s.me].name}.{' '}
            <button type="button" className="small" onClick={() => asSomebody(() => undefined)}>
              Say who you are
            </button>
          </p>
        )}
        {back && !isGuest(s) && (
          <p className="notice">
            Welcome back. You are {s.state.people[s.me]?.name}, as before on this device.{' '}
            <button
              type="button"
              className="small"
              onClick={() => {
                session.set({ ...session.get()!, back: false });
                setBack(false);
              }}
            >
              OK
            </button>{' '}
            <button type="button" className="small" onClick={joinAsSomebodyElse}>
              I am somebody else
            </button>
          </p>
        )}
        {s.unseenFor !== null && (
          <p className="notice" role="status">
            This page was hidden, so the others saw no new position from you for {duration(s.unseenFor)}.{' '}
            <button type="button" className="small" onClick={() => useLive.setState({ unseenFor: null })}>
              OK
            </button>
          </p>
        )}
        {s.locationProblem && <p className="notice">{s.locationProblem}</p>}
        {s.error && (
          <p className="error" role="alert">
            {s.error}{' '}
            <button type="button" className="small" onClick={() => useLive.setState({ error: null })}>
              Dismiss
            </button>
          </p>
        )}
        {inviting && <Invite joinToken={who.joinToken} />}
      </div>
      <UrgentBanner />
      <WhoAreYou />
      <div className="live-map">
        <IncidentMap
          incident={s.state.location}
          earlier={s.state.earlier}
          drones={drones}
          people={people}
          places={places}
          focus={focus}
          drawing={mode.type === 'draw' ? mode.points : []}
          picking={mode.type !== 'browse'}
          onPick={pick}
          onDrone={(id) => useUi.setState({ droneId: id, tab: 'drones', mapOnly: false })}
          onPlace={(id) => useUi.setState({ placeId: id, tab: 'summary', mapOnly: false })}
        />
        {(mode.type === 'move-incident' || (mode.type === 'draw' && mode.points.length === 0)) && (
          <p className="tap-here">
            {mode.type === 'draw' && mode.kind === 'area' ? 'Tap the first corner here' : 'Tap the spot here'}
          </p>
        )}
        {mode.type === 'browse' ? (
          <div className="map-tools">
            <button
              type="button"
              className="primary"
              onClick={() => asSomebody(() => ui.mode({ type: 'draw', kind: 'point', points: [] }))}
            >
              Mark a place
            </button>
            <button type="button" onClick={() => asSomebody(() => ui.mode({ type: 'draw', kind: 'area', points: [] }))}>
              Mark an area
            </button>
            {s.state.location && (
              <button type="button" onClick={() => ui.focus(s.state.location!)}>
                Go to incident
              </button>
            )}
          </div>
        ) : mode.type === 'draw' ? (
          <PlaceForm key={`${mode.kind}${mode.placeId ?? ''}`} />
        ) : (
          <div className="map-form">
            <p>Tap the map where the incident is now.</p>
            <button type="button" onClick={() => ui.mode({ type: 'browse' })}>
              Cancel
            </button>
          </div>
        )}
      </div>
      <aside className="live-panel" tabIndex={0} aria-label="Details">
        {tab === 'summary' ? (
          <SummaryPanel />
        ) : tab === 'drones' ? (
          <DronePanel />
        ) : tab === 'people' ? (
          <PeoplePanel />
        ) : tab === 'messages' ? (
          <MessagesPanel />
        ) : (
          <LogPanel />
        )}
      </aside>
      <nav className="live-tabs" aria-label="Sections">
        <button
          type="button"
          className="phone-only"
          aria-pressed={mapOnly}
          onClick={() => useUi.setState({ mapOnly: true })}
        >
          Map
        </button>
        {TABS.map(([t, label]) => (
          <button key={t} type="button" aria-pressed={tab === t && !mapOnly} onClick={() => ui.show(t)}>
            {label}
            {t === 'messages' && unread > 0 && (
              <span className="count" aria-label={`${unread} unread`}>
                {unread}
              </span>
            )}
          </button>
        ))}
      </nav>
    </div>
  );
}

function PlaceForm() {
  const mode = useUi((u) => u.mode);
  const me = useLive((s) => s.positions[s.me]?.value.location);
  const [label, setLabel] = useState('');
  const [category, setCategory] = useState<PlaceCategory | null>(null);
  if (mode.type !== 'draw') return null;
  const area = mode.kind === 'area';
  const chosen = category ?? (area ? 'no-go' : 'hazard');
  const ready = area ? mode.points.length >= 3 : mode.points.length === 1;
  // No button until it can work: a grey one was taken for a box to type in.
  const left = 3 - mode.points.length;
  const missing = area ? `Tap ${left} more corner${left === 1 ? '' : 's'}` : 'Now tap the map';
  const set = (points: GeoPoint[]) => useUi.setState({ mode: { ...mode, points } });
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    void act(
      mode.placeId
        ? { type: 'place.update', placeId: mode.placeId, points: mode.points }
        : { type: 'place.add', kind: mode.kind, category: chosen, label, points: mode.points },
    );
    ui.mode({ type: 'browse' });
  };
  return (
    <form className="map-form" onSubmit={save}>
      <p>
        {area
          ? `Tap each corner of the ${mode.placeId ? 'new ' : ''}area (${mode.points.length} so far, 3 or more needed).`
          : ready
            ? 'Tap again to adjust the spot.'
            : 'Tap the exact spot on the map.'}
      </p>
      {!area && me && (
        <button type="button" onClick={() => set([me])}>
          Use where I am
        </button>
      )}
      {area && mode.points.length > 0 && (
        <button type="button" onClick={() => set(mode.points.slice(0, -1))}>
          Undo corner
        </button>
      )}
      {!mode.placeId && (
        <>
          <Field label="Type">
            <select value={chosen} onChange={(e) => setCategory(e.target.value as PlaceCategory)}>
              {PLACE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABEL[c]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="What is it?">
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              maxLength={120}
              required
              placeholder={area ? 'North side closed' : 'Gas cylinder venting'}
            />
          </Field>
        </>
      )}
      <div className="row">
        <button type="button" onClick={() => ui.mode({ type: 'browse' })}>
          Cancel
        </button>
        {ready ? (
          <button className="primary">{mode.placeId ? 'Save change' : 'Add for everyone'}</button>
        ) : (
          <span className="missing" role="status">
            {missing}
          </span>
        )}
      </div>
    </form>
  );
}

function Invite({ joinToken }: { joinToken: string }) {
  const [copied, setCopied] = useState(false);
  const link = inviteLink(joinToken);
  return (
    <div className="invite">
      <Field label="Send this link to anyone who should join. No account needed.">
        <input readOnly value={link} onFocus={(e) => e.target.select()} />
      </Field>
      <button type="button" onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true))}>
        {copied ? 'Copied' : 'Copy link'}
      </button>
    </div>
  );
}

/** A phone that goes dark stops sharing its location and showing warnings. Not every browser allows this. */
function keepScreenOn(): () => void {
  let lock: WakeLockSentinel | null = null;
  let gone = false;
  const ask = () => {
    // The browser lets go of it whenever the page is hidden, so ask again on return.
    if (gone || document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
    navigator.wakeLock.request('screen').then(
      (l) => (gone ? void l.release() : (lock = l)),
      () => undefined, // refused, for example on a nearly empty battery
    );
  };
  ask();
  document.addEventListener('visibilitychange', ask);
  return () => {
    gone = true;
    document.removeEventListener('visibilitychange', ask);
    void lock?.release();
  };
}

/** Deliberate bug: coordinates shortened "to save data", up to about 75 m off. */
const rounded = (p: GeoPoint): GeoPoint => ({
  latitude: Number(p.latitude.toFixed(3)),
  longitude: Number(p.longitude.toFixed(3)),
});
