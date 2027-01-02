import { create } from 'zustand';
import { io, type Socket } from 'socket.io-client';
import { INCIDENT_NAMESPACE, freshness } from '@cockpit/protocol';
import type {
  ActRequest,
  ActResult,
  Freshness,
  IncidentAction,
  IncidentEvent,
  IncidentSnapshot,
  LivePosition,
  LiveTelemetry,
  SourceStatus,
} from '@cockpit/protocol';
import { config } from '../config';
import { bug } from './lab';
import { explain, newId, session, type StoredSession } from './api';
import { applyEvents, emptyState, type IncidentState } from './model';

interface Received<T> {
  value: T;
  /** On the server clock. */
  receivedAt: number;
}
export type Phase = 'connecting' | 'live' | 'ended' | 'left' | 'no_access';
export interface PendingAction extends ActRequest {
  createdAt: number;
  /** Already in the message list, although its acknowledgement has not come back yet. */
  arrived?: boolean;
  /** Deliberate bug: looks sent but never will be. */
  lost?: boolean;
}
export interface LiveStore {
  me: string;
  phase: Phase;
  connected: boolean;
  /** Last time the server was heard from, server clock. */
  lastContactAt: number | null;
  clockOffset: number;
  state: IncidentState;
  telemetry: Record<string, Record<string, Received<LiveTelemetry>>>;
  positions: Record<string, Received<LivePosition>>;
  source: SourceStatus;
  /** Actions the server has not confirmed yet. */
  pending: PendingAction[];
  error: string | null;
  locationProblem: string | null;
  /** How long the others had no new position from me, shown when I come back to the page. */
  unseenFor: number | null;
}

const initial = (): LiveStore => ({
  me: '',
  phase: 'connecting',
  connected: false,
  lastContactAt: null,
  clockOffset: 0,
  state: emptyState(),
  telemetry: {},
  positions: {},
  source: { simulatorConnected: false, droneIds: [], names: {} },
  pending: [],
  error: null,
  locationProblem: null,
  unseenFor: null,
});
export const useLive = create<LiveStore>(() => initial());
export const serverNow = (s: { clockOffset: number } = useLive.getState()) => Date.now() + s.clockOffset;

const PING_MS = 2000;
const PING_TIMEOUT_MS = 4000;
const LOCATION_MS = 2000;
const UNSEEN_MS = 10_000;
const RETRY_MS = 1000;
const OUTBOX = 'incident-outbox';

/** The one connection between this page and its incident. Returns a function that stops it. */
let current: LiveConnection | null = null;
export function connectLive(s: StoredSession): () => void {
  const c = new LiveConnection(s);
  current = c;
  return () => {
    c.stop();
    if (current === c) current = null;
  };
}
/** Sends an action, now or as soon as there is a connection. Resolves when the server has confirmed it. */
export function act(action: IncidentAction): Promise<ActResult> {
  return current ? current.act(action) : Promise.resolve({ ok: false, error: 'no_access' });
}

/** Watching needs no name. This is true until somebody has answered "Who are you?", or the answer is on its way. */
export const isGuest = (s: LiveStore = useLive.getState()) =>
  !!s.state.people[s.me]?.guest && !s.pending.some((p) => p.action.type === 'identify');
/** Turns sharing my position with the others on or off. */
export const setSharing = (on: boolean) => current?.setSharing(on);

class LiveConnection {
  private socket: Socket;
  private stopped = false;
  private timers: ReturnType<typeof setInterval>[] = [];
  private waiting = new Map<string, (r: ActResult) => void>();
  private flushing = false;
  private failedPings = 0;
  private bestRtt = Infinity;
  private outboxKey: string;
  private lastSharedAt = 0;
  private sharing: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly who: StoredSession) {
    this.outboxKey = `${OUTBOX}:${who.participantId}`;
    const saved = JSON.parse(sessionStorage.getItem(this.outboxKey) ?? '[]') as PendingAction[];
    useLive.setState({ ...initial(), me: who.participantId, pending: saved });

    this.socket = io(`${config.apiUrl}${INCIDENT_NAMESPACE}`, {
      auth: (cb) =>
        cb({
          token: who.sessionToken,
          since: bug('reconnect-duplicates') ? 0 : (useLive.getState().state.events.at(-1)?.seq ?? 0),
        }),
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000,
      forceNew: true,
    });
    this.socket.on('snapshot', (s: IncidentSnapshot) => this.onSnapshot(s));
    this.socket.on('event', (e: IncidentEvent) => this.onEvents([e]));
    this.socket.on('telemetry', (t: LiveTelemetry) => this.onTelemetry(t));
    this.socket.on('position', (p: LivePosition) => {
      useLive.setState((st) => ({
        positions: { ...st.positions, [p.participantId]: { value: p, receivedAt: serverNow(st) } },
      }));
    });
    this.socket.on('source', (source: SourceStatus) => useLive.setState({ source }));
    this.socket.on('ended', ({ reason }: { reason: string }) => this.close(reason === 'left' ? 'left' : 'ended'));
    this.socket.on('disconnect', () => {
      useLive.setState({ connected: false });
      this.retryIfInactive();
    });
    this.socket.on('connect_error', (e) => {
      useLive.setState({ connected: false });
      if (e.message === 'no_access') this.close('no_access');
      else this.retryIfInactive();
    });
    this.timers.push(setInterval(() => void this.ping(), PING_MS));
    document.addEventListener('visibilitychange', this.cameBack);
    if (who.shareLocation) this.shareLocation();
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    document.removeEventListener('visibilitychange', this.cameBack);
    this.socket.removeAllListeners();
    this.socket.disconnect();
  }

  /** Browsers stop giving a position while the page is hidden. The person must know that nobody saw them move. */
  private cameBack = (): void => {
    const gap = Date.now() - this.lastSharedAt;
    if (document.visibilityState === 'visible' && this.sharing && this.lastSharedAt && gap > UNSEEN_MS)
      useLive.setState({ unseenFor: gap });
  };

  setSharing(on: boolean): void {
    this.who.shareLocation = on;
    session.set(this.who);
    if (on && !this.sharing) this.shareLocation();
    if (!on && this.sharing) {
      clearInterval(this.sharing);
      this.sharing = null;
      useLive.setState({ locationProblem: null });
    }
  }

  act(action: IncidentAction): Promise<ActResult> {
    const item: PendingAction = { actionId: newId(), action, createdAt: serverNow() };
    if (bug('false-sent') && action.type === 'message.send' && !useLive.getState().connected) item.lost = true;
    this.setPending([...useLive.getState().pending, item]);
    return new Promise((resolve) => {
      this.waiting.set(item.actionId, resolve);
      void this.flush();
    });
  }

  private setPending(pending: PendingAction[]): void {
    useLive.setState({ pending });
    sessionStorage.setItem(this.outboxKey, JSON.stringify(pending));
  }

  /** One at a time and in order. The server ignores repeats, so retrying is always safe. */
  private async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    while (!this.stopped && useLive.getState().connected) {
      const next = useLive.getState().pending.find((p) => !p.lost);
      if (!next) break;
      let result: ActResult;
      try {
        result = (await this.socket
          .timeout(5000)
          .emitWithAck('act', { actionId: next.actionId, action: next.action })) as ActResult;
      } catch {
        continue; // no answer: try the same action again
      }
      this.setPending(useLive.getState().pending.filter((p) => p.actionId !== next.actionId));
      // Receipts are sent in the background; a refused one is not the user's problem.
      if (!result.ok && next.action.type !== 'message.ack') useLive.setState({ error: explain(result.error) });
      this.waiting.get(next.actionId)?.(result);
      this.waiting.delete(next.actionId);
    }
    this.flushing = false;
  }

  private onSnapshot(s: IncidentSnapshot): void {
    const offset = s.serverTime - Date.now();
    this.bestRtt = Infinity;
    this.failedPings = 0;
    useLive.setState((st) => {
      // Update numbers restart with the server, so older values must not block new ones.
      const telemetry: LiveStore['telemetry'] = Object.fromEntries(
        Object.entries(st.telemetry).map(([id, attrs]) => [
          id,
          Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, { ...v, value: { ...v.value, n: 0 } }])),
        ]),
      );
      // A snapshot value is as old as its source time, however quickly it was sent just now.
      for (const t of s.telemetry)
        telemetry[t.droneId] = { ...telemetry[t.droneId], [t.attribute]: { value: t, receivedAt: t.at } };
      const positions = { ...st.positions };
      for (const p of s.positions) positions[p.participantId] = { value: p, receivedAt: p.at };
      return {
        connected: true,
        phase: 'live',
        clockOffset: offset,
        lastContactAt: s.serverTime,
        telemetry,
        positions,
        source: s.source,
      };
    });
    this.onEvents(s.events);
    void this.ping();
    void this.flush();
  }

  private onEvents(events: IncidentEvent[]): void {
    useLive.setState((st) => ({ state: applyEvents(st.state, events) }));
    const { me, state } = useLive.getState();
    for (const e of events) {
      if (e.actor === me) this.markArrived(e);
      if (e.type !== 'message.sent' || e.actor === me) continue;
      const m = state.messages.find((x) => x.id === e.data.messageId);
      if (m && !m.received.includes(me)) void this.act({ type: 'message.ack', messageId: m.id, level: 'received' });
    }
  }

  /** Otherwise a message would show twice, as sent and as "not sent yet", until the acknowledgement arrives. */
  private markArrived(e: IncidentEvent): void {
    const { pending } = useLive.getState();
    const i = pending.findIndex(
      ({ action: a, arrived, lost }) =>
        !arrived &&
        !lost &&
        ((e.type === 'message.sent' && a.type === 'message.send' && a.text.trim() === e.data.text) ||
          (e.type === 'photo.shared' && a.type === 'photo.share' && a.mediaId === e.data.mediaId)),
    );
    if (i >= 0) this.setPending(pending.map((p, n) => (n === i ? { ...p, arrived: true } : p)));
  }

  private onTelemetry(t: LiveTelemetry): void {
    useLive.setState((st) => {
      const last = st.telemetry[t.droneId]?.[t.attribute];
      if (last && last.value.n >= t.n) return st; // arrived out of order
      return {
        telemetry: {
          ...st.telemetry,
          [t.droneId]: { ...st.telemetry[t.droneId], [t.attribute]: { value: t, receivedAt: serverNow(st) } },
        },
      };
    });
  }

  /** Measures the clock difference and notices a dead connection long before the socket does. */
  private async ping(): Promise<void> {
    if (!this.socket.connected) return;
    const sent = Date.now();
    try {
      const server = (await this.socket.timeout(PING_TIMEOUT_MS).emitWithAck('clock')) as number;
      if (this.stopped) return;
      const rtt = Date.now() - sent;
      this.failedPings = 0;
      const patch: Partial<LiveStore> = { connected: this.socket.connected, lastContactAt: server };
      if (rtt <= this.bestRtt) {
        this.bestRtt = rtt;
        patch.clockOffset = server + rtt / 2 - Date.now();
      }
      useLive.setState(patch);
      void this.flush();
    } catch {
      if (this.stopped) return;
      useLive.setState({ connected: false });
      if (++this.failedPings === 3) {
        this.failedPings = 0;
        this.socket.disconnect();
        this.socket.connect();
      }
    }
  }

  /** socket.io gives up after a server-side disconnect or refusal; an incident must not. */
  private retryIfInactive(): void {
    if (this.socket.active || this.stopped) return;
    setTimeout(() => {
      if (!this.stopped && !this.socket.connected) this.socket.connect();
    }, RETRY_MS);
  }

  private close(phase: Phase): void {
    this.stop();
    sessionStorage.removeItem(this.outboxKey);
    session.clear();
    for (const resolve of this.waiting.values())
      resolve({ ok: phase !== 'no_access', seq: 0, error: 'no_access' } as ActResult);
    // Nothing of the incident stays on the page once access is over.
    useLive.setState({ ...initial(), phase });
  }

  /** Asks for a real new fix each time, so a phone that stops getting one goes stale instead of looking live. */
  private shareLocation(): void {
    if (!('geolocation' in navigator)) {
      useLive.setState({ locationProblem: 'This device cannot share its location.' });
      return;
    }
    let busy = false;
    const ask = () => {
      if (busy || !this.socket.connected) return;
      busy = true;
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          busy = false;
          if (this.stopped) return;
          if (useLive.getState().locationProblem) useLive.setState({ locationProblem: null });
          this.lastSharedAt = Date.now();
          this.socket.volatile.emit('position', {
            location: { latitude: coords.latitude, longitude: coords.longitude },
            accuracy: coords.accuracy,
          });
        },
        (e) => {
          busy = false;
          if (!this.stopped)
            useLive.setState({
              locationProblem:
                e.code === e.PERMISSION_DENIED
                  ? 'Location is blocked. Others cannot see where you are.'
                  : 'Your location is not available right now.',
            });
        },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 8000 },
      );
    };
    ask();
    this.sharing = setInterval(ask, LOCATION_MS);
    this.timers.push(this.sharing);
  }
}

// ---------------------------------------------------------------- freshness

export function telemetryFreshness(s: LiveStore, droneId: string, attribute: string): Freshness {
  const r = s.telemetry[droneId]?.[attribute];
  const now = serverNow(s);
  const alwaysNew = bug('stale-live') && !!r;
  return freshness({
    available: s.source.droneIds.includes(droneId) || (!s.connected && !!r),
    viewerConnected: s.connected,
    sourceConnected: s.source.simulatorConnected,
    sourceAt: alwaysNew ? now : (r?.value.at ?? null),
    receivedAt: alwaysNew ? now : (r?.receivedAt ?? null),
    now,
  });
}
export function personFreshness(s: LiveStore, id: string): Freshness {
  const p = s.state.people[id];
  const r = s.positions[id];
  return freshness({
    available: !!r && !!p && p.leftAt === null,
    viewerConnected: s.connected,
    sourceConnected: !!p?.connected,
    sourceAt: r?.value.at ?? null,
    receivedAt: r?.receivedAt ?? null,
    now: serverNow(s),
  });
}
