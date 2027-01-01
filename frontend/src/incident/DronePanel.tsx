import { useEffect, useRef, useState } from 'react';
import type { VideoPayload } from '@cockpit/protocol';
import { bug } from './lab';
import { api, session } from './api';
import { Fresh } from './bits';
import { act, serverNow, telemetryFreshness, useLive, type LiveStore } from './live';
import { ago, clockTime, nameOf, readable } from './model';
import { ui, useUi } from './ui';
import { playVideo, videoFreshness, type VideoStatus } from './video';

/** Only nicer names and units for fields we know. Anything else is still shown, as it is. */
const KNOWN: Record<string, [label: string, unit: string, digits: number]> = {
  'battery.percent': ['Battery', '%', 0],
  'battery.remaining_flight_time': ['Flight time left', 's', 0],
  'battery.voltage': ['Battery voltage', 'V', 1],
  'battery.temperature': ['Battery temperature', '°C', 0],
  'global_position.position.height': ['Height above take-off', 'm', 0],
  'global_position.position.elevation': ['Height above sea level', 'm', 0],
  'global_position.position.latitude': ['Latitude', '', 5],
  'global_position.position.longitude': ['Longitude', '', 5],
  'global_position.position.gps_satellites': ['GPS satellites', '', 0],
  'global_position.speed.horizontal': ['Speed', 'm/s', 1],
  'global_position.speed.vertical': ['Climb rate', 'm/s', 1],
  'global_position.home_position.distance': ['Distance from dock', 'm', 0],
  'attitude.yaw': ['Heading', '°', 0],
};
const TITLES: Record<string, string> = {
  global_position: 'Position',
  battery: 'Battery',
  flight_status: 'Status',
  attitude: 'Direction',
  heartbeat: 'Connection',
};
const ORDER = ['flight_status', 'battery', 'global_position', 'attitude'];

export function fields(attribute: string, payload: unknown): { key: string; label: string; value: string }[] {
  const out: { key: string; label: string; value: string }[] = [];
  const walk = (v: unknown, path: string[]) => {
    if (v !== null && typeof v === 'object' && path.length < 6) {
      for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
      return;
    }
    const key = path.join('.');
    const known = KNOWN[key];
    let value: string;
    if (v === null || v === undefined) value = 'Not reported';
    else if (typeof v === 'boolean') value = v ? 'Yes' : 'No';
    else if (typeof v === 'number')
      value =
        v > 1e12 && v < 1e13
          ? clockTime(v)
          : known
            ? `${v.toFixed(known[2])}${known[1] && ` ${known[1]}`}`
            : String(Math.round(v * 1000) / 1000);
    else value = readable(String(v));
    out.push({ key, label: known?.[0] ?? readable(path.length > 1 ? path.slice(1).join(' ') : path[0]), value });
  };
  walk(payload, [attribute]);
  return out;
}

const LOW_BATTERY = 25;
/** What people relying on a drone should know now. */
export function warnings(s: LiveStore, droneId: string): string[] {
  const out: string[] = [];
  const battery = s.telemetry[droneId]?.battery?.value.payload as
    { percent?: number; remaining_flight_time?: number } | undefined;
  const status = s.state.drones[droneId]?.status;
  if (typeof battery?.percent === 'number' && battery.percent <= LOW_BATTERY) {
    const left = battery.remaining_flight_time;
    out.push(
      `Battery ${Math.round(battery.percent)}%${typeof left === 'number' ? `, about ${Math.max(1, Math.round(left / 60))} min left` : ''}. This view may end soon.`,
    );
  }
  if (status === 'landing') out.push('Returning to its dock or landing. This view is about to end.');
  return out;
}

export function DronePanel() {
  const s = useLive();
  const chosen = useUi((u) => u.droneId);
  const ids = Object.keys(s.state.drones);
  const id = chosen && ids.includes(chosen) ? chosen : ids[0];
  if (!id)
    return (
      <section aria-label="Drones">
        <p className="hint">No drones in this incident.</p>
        {s.state.owner === s.me && <AddDrone known={0} />}
      </section>
    );
  const now = serverNow(s);
  const neighbour = s.telemetry[ids[(ids.indexOf(id) + 1) % ids.length]];
  const attrs =
    bug('cross-telemetry') && neighbour?.battery
      ? { ...s.telemetry[id], battery: neighbour.battery }
      : (s.telemetry[id] ?? {});
  const names = Object.keys(attrs)
    .filter((a) => a !== 'video' && a !== 'heartbeat')
    .sort((a, b) => rank(a) - rank(b));
  const where = (
    attrs.global_position?.value.payload as { position?: { latitude: number; longitude: number } } | undefined
  )?.position;
  const exists = s.source.droneIds.includes(id);
  const alerts = s.state.drones[id].alerts.slice(-3).reverse();
  const team = Object.values(s.state.people)
    .filter((p) => p.leftAt === null && p.role === 'Drone operator' && p.id !== s.me)
    .map((p) => p.id);
  const ask = team.length ? team : s.state.owner !== s.me ? [s.state.owner] : [];

  return (
    <section aria-label="Drones">
      <div className="chips" role="group" aria-label="Choose a drone">
        {ids.map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={d === id}
            className={d === id ? 'chip on' : 'chip'}
            onClick={() => useUi.setState({ droneId: d })}
          >
            {nameOf(s.state, d, s.source.names)}
          </button>
        ))}
      </div>
      {s.state.owner === s.me && <AddDrone known={ids.length} />}
      <h2>
        {nameOf(s.state, id, s.source.names)} {!exists && <Fresh state="unavailable" />}
      </h2>
      {warnings(s, id).map((w) => (
        <p key={w} className="warn">
          {w}
        </p>
      ))}
      <VideoView
        key={bug('video-label-only') ? 'video' : id}
        droneId={id}
        name={nameOf(s.state, id, s.source.names)}
        payload={attrs.video?.value.payload as VideoPayload | undefined}
        exists={exists}
      />
      <div className="row">
        {where && (
          <button
            type="button"
            onClick={() => {
              ui.focus(where);
              useUi.setState({ mapOnly: true });
            }}
          >
            Show on map
          </button>
        )}
        {ask.length > 0 && (
          <button
            type="button"
            onClick={() => ui.compose({ to: ask, text: 'Can you look here? ', ref: { droneId: id } })}
          >
            Ask the drone team
          </button>
        )}
      </div>
      {names.length === 0 && <p className="hint">This drone has not reported anything yet.</p>}
      {names.map((a) => {
        const r = attrs[a];
        return (
          <div className="drone-data" key={a} role="group" aria-label={TITLES[a] ?? readable(a)}>
            <h3>
              {TITLES[a] ?? readable(a)} <Fresh state={telemetryFreshness(s, id, a)} age={ago(now - r.value.at)} />
            </h3>
            <dl>
              {fields(a, r.value.payload).map((f) => (
                <div key={f.key}>
                  <dt>{f.label}</dt>
                  <dd>{f.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
      {alerts.length > 0 && <h3>Recent alerts</h3>}
      <ul className="plain">
        {alerts.map((a) => (
          <li key={`${a.at}${a.code}`}>
            {clockTime(a.at)} {a.message}
          </li>
        ))}
      </ul>
    </section>
  );
}
/** Owner only: bring in a drone that was launched after the incident started. */
function AddDrone({ known }: { known: number }) {
  const [free, setFree] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    let gone = false;
    const load = () => {
      const s = session.get();
      if (s)
        void api.unattached(s).then(
          (r) => !gone && setFree(r.drones),
          () => undefined,
        );
    };
    load();
    const t = setInterval(load, 5000);
    return () => {
      gone = true;
      clearInterval(t);
    };
  }, [known]);
  if (free.length === 0) return null;
  return (
    <div className="links">
      {free.map((d) => (
        <button key={d.id} type="button" onClick={() => void act({ type: 'drone.attach', droneId: d.id })}>
          Add {d.name} to this incident
        </button>
      ))}
    </div>
  );
}

const rank = (a: string) => ORDER.indexOf(a) + 1 || 99;

function VideoView({
  droneId,
  name,
  payload,
  exists,
}: {
  droneId: string;
  name: string;
  payload?: VideoPayload;
  exists: boolean;
}) {
  const el = useRef<HTMLVideoElement>(null);
  const first = useRef(droneId);
  const source = bug('video-label-only') ? first.current : droneId;
  const [status, setStatus] = useState<VideoStatus>({ connected: false, lastFrameAt: null });
  const [saving, setSaving] = useState(false);
  const connected = useLive((s) => s.connected);
  const on = exists && payload?.enabled === true;
  useEffect(() => {
    const s = session.get();
    if (!on || saving || !el.current || !s) return;
    setStatus({ connected: false, lastFrameAt: null });
    return playVideo(el.current, (offer) => api.whep(s, source, offer), setStatus);
  }, [source, on, saving]);

  const state = videoFreshness(status, connected, on && !saving, Date.now());
  const waiting = on && !saving && status.lastFrameAt === null;
  return (
    <figure className={`video video-${state}`} aria-label={`${name} video`}>
      <figcaption>
        {name} camera{' '}
        <Fresh state={state} what="Video" age={status.lastFrameAt ? ago(Date.now() - status.lastFrameAt) : undefined} />
        {on && (
          <button type="button" className="small" onClick={() => setSaving(!saving)}>
            {saving ? 'Show video' : 'Save data: hide video'}
          </button>
        )}
      </figcaption>
      {on && !saving ? (
        <video ref={el} muted playsInline autoPlay />
      ) : (
        <div className="video-off">{saving ? 'Video hidden to save data' : 'This drone has no video right now'}</div>
      )}
      {waiting && <div className="video-note">Waiting for the picture…</div>}
      {!waiting && (state === 'stale' || state === 'disconnected') && (
        <div className="video-note">Old picture, not live</div>
      )}
    </figure>
  );
}
