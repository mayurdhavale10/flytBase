import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { PLACE_CATEGORIES, parseTopic } from '@cockpit/protocol';
import type {
  ActRequest,
  ActResult,
  ContextRef,
  DeviceInfo,
  EventDataMap,
  GeoPoint,
  IncidentAction,
  IncidentEvent,
  IncidentEventType,
  IncidentRecord,
  IncidentSnapshot,
  IncidentSummary,
  JoinRequest,
  LivePosition,
  LiveTelemetry,
  SessionGrant,
  SourceStatus,
  StartIncidentRequest,
  StartIncidentResponse,
} from '@cockpit/protocol';
import { bug } from './lab.js';
import { IncidentLog } from './log.js';

/** A problem caused by the request; `code` is safe to show the client. */
export class IncidentError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
  ) {
    super(code);
  }
}

/** How the service reaches connected people. Implemented by the socket layer. */
export interface IncidentOutlet {
  event(incidentId: string, event: IncidentEvent): void;
  telemetry(incidentId: string, t: LiveTelemetry): void;
  position(incidentId: string, p: LivePosition): void;
  source(incidentId: string, s: SourceStatus): void;
  /** The participant left, or (without participantId) the incident ended. */
  closed(incidentId: string, participantId?: string): void;
}

interface Place {
  owner: string;
  kind: 'point' | 'area';
  removed: boolean;
}
interface Message {
  sender: string;
  audience?: string[];
  acks: Set<string>;
}
interface Live {
  log: IncidentLog;
  title: string;
  owner: string;
  drones: Set<string>;
  /** Everyone who ever joined; false once they have left. */
  people: Map<string, boolean>;
  /** What each of them is called now. */
  names: Map<string, string>;
  /** Every name ever used here. A number is never given to a second person, or the history would mix them up. */
  usedNames: Set<string>;
  /** Those who have not said who they are. */
  guests: Set<string>;
  places: Map<string, Place>;
  messages: Map<string, Message>;
  media: Map<string, { owner: string; type: string }>;
  actions: Map<string, ActResult>;
  positions: Map<string, LivePosition>;
  connections: Map<string, number>;
  sampled: Map<string, { at: number; location: GeoPoint }>;
  droneState: Map<string, string>;
}

const LOCATION_SAMPLE_MS = 10_000;
const LOCATION_SAMPLE_M = 10;
const MAX_TEXT = 1000;
const MAX_LABEL = 120;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const newToken = () => randomBytes(24).toString('base64url');

function text(v: unknown, max: number, code: string): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > max) throw new IncidentError(code);
  return s;
}

function point(v: unknown): GeoPoint {
  const p = v as GeoPoint | undefined;
  if (
    !p ||
    !Number.isFinite(p.latitude) ||
    !Number.isFinite(p.longitude) ||
    Math.abs(p.latitude) > 90 ||
    Math.abs(p.longitude) > 180
  ) {
    throw new IncidentError('invalid_location');
  }
  return { latitude: p.latitude, longitude: p.longitude };
}

function metres(a: GeoPoint, b: GeoPoint): number {
  const rad = Math.PI / 180;
  const x = (b.longitude - a.longitude) * rad * Math.cos(((a.latitude + b.latitude) / 2) * rad);
  return Math.hypot(x, (b.latitude - a.latitude) * rad) * 6_371_000;
}

export class IncidentService {
  private readonly incidents = new Map<string, Live>();
  private readonly telemetry = new Map<string, LiveTelemetry>();
  private readonly counters = new Map<string, number>();
  private devices: DeviceInfo[] = [];
  private simulatorConnected = false;
  private outlet: IncidentOutlet | null = null;

  constructor(private readonly root: string) {
    for (const log of IncidentLog.loadAll(root)) {
      const live = this.rebuild(log);
      this.incidents.set(log.incidentId, live);
      if (log.ended) continue;
      // Sockets do not survive a restart, so nobody is connected right now.
      const online = new Set<string>();
      for (const e of log.events) {
        if (e.type === 'participant.connected') online.add(e.data.participantId);
        if (e.type === 'participant.disconnected' || e.type === 'participant.left') online.delete(e.data.participantId);
      }
      // The record must show its own gap, or it looks as if everybody lost connection by chance.
      if (online.size > 0) this.append(live, 'system', 'service.restarted', { lastAt: log.events.at(-1)!.at });
      for (const participantId of online) this.append(live, 'system', 'participant.disconnected', { participantId });
    }
  }

  setOutlet(outlet: IncidentOutlet): void {
    this.outlet = outlet;
  }

  // ------------------------------------------------------------- lifecycle

  start(req: StartIncidentRequest): StartIncidentResponse {
    const title = text(req?.title, MAX_LABEL, 'title_required');
    const ownerName = text(req.ownerName, 60, 'name_required');
    const location = point(req.location);
    const known = this.devices.filter((d) => d.type === 'drone').map((d) => d.id);
    const droneIds = req.droneIds ?? known;
    if (!Array.isArray(droneIds) || droneIds.some((d) => !known.includes(d))) throw new IncidentError('unknown_drone');

    const joinToken = newToken();
    const log = IncidentLog.create(this.root, randomUUID(), sha(joinToken));
    const live = this.rebuild(log);
    this.incidents.set(log.incidentId, live);
    const participantId = `p-${randomUUID()}`;
    const sessionToken = this.grant(live, participantId, `start-${participantId}`);
    this.append(live, participantId, 'incident.created', { title, location, droneIds: [...new Set(droneIds)] });
    this.append(live, participantId, 'participant.joined', { participantId, name: ownerName, role: 'Incident owner' });
    return { incidentId: log.incidentId, participantId, sessionToken, joinToken };
  }

  join(req: JoinRequest): SessionGrant {
    const live = this.byJoinToken(req?.token);
    const guest = req.name === undefined;
    const name = guest ? freeName(live, 'Guest') : text(req.name, 60, 'name_required');
    const role = typeof req.role === 'string' ? req.role.trim().slice(0, 60) : '';
    const requestId = text(req.requestId, 100, 'request_id_required');
    const incidentId = live.log.incidentId;

    const existing = live.log.secrets.participants.find((p) => p.requestId === sha(requestId));
    if (existing) {
      if (!existing.active) throw new IncidentError('left_incident', 403);
      // Same device again (link opened twice, lost response): same person, one more session.
      const sessionToken = newToken();
      existing.olderSessions = [existing.sessionHash, ...(existing.olderSessions ?? [])].slice(0, 4);
      existing.sessionHash = sha(sessionToken);
      live.log.saveSecrets();
      return { incidentId, participantId: existing.participantId, sessionToken };
    }
    const participantId = `p-${randomUUID()}`;
    const sessionToken = this.grant(live, participantId, requestId);
    this.append(live, participantId, 'participant.joined', {
      participantId,
      name,
      role,
      ...(guest ? { guest } : {}),
    });
    return { incidentId, participantId, sessionToken };
  }

  /** Resolves a session token, or null when it is unknown, has left, or the incident is over. */
  session(token: unknown): { incidentId: string; participantId: string } | null {
    if (typeof token !== 'string' || !token) return null;
    const hash = sha(token);
    for (const live of this.incidents.values()) {
      if (live.log.ended && !bug('end-keeps-access')) continue;
      const p = live.log.secrets.participants.find(
        (s) => s.active && (s.sessionHash === hash || s.olderSessions?.includes(hash)),
      );
      if (p) return { incidentId: live.log.incidentId, participantId: p.participantId };
    }
    return null;
  }

  list(): IncidentSummary[] {
    return [...this.incidents.values()].map((l) => this.summary(l)).sort((a, b) => b.startedAt - a.startedAt);
  }

  record(incidentId: string): IncidentRecord {
    const live = this.get(incidentId);
    const events = bug('record-wrong-person') ? misattribute(live.log.events) : live.log.events;
    return { summary: this.summary(live), events, intact: live.log.verifyStored() };
  }

  snapshot(incidentId: string, participantId: string, since = 0): IncidentSnapshot {
    const live = this.get(incidentId);
    const joinedAt = live.log.events.find(
      (e) => e.type === 'participant.joined' && e.data.participantId === participantId,
    )!.seq;
    const skipped = (e: IncidentEvent) =>
      bug('late-joiner-gap') && e.seq < joinedAt && (e.type.startsWith('place.') || e.type === 'message.sent');
    return {
      serverTime: Date.now(),
      incidentId,
      participantId,
      events: live.log.events.filter((e) => e.seq > since && visible(e, participantId) && !skipped(e)),
      telemetry: [...this.telemetry.values()].filter((t) => live.drones.has(t.droneId)),
      positions: [...live.positions.values()],
      source: this.source(live),
    };
  }

  // ----------------------------------------------------------- participants

  connected(incidentId: string, participantId: string): void {
    const live = this.get(incidentId);
    const n = (live.connections.get(participantId) ?? 0) + 1;
    live.connections.set(participantId, n);
    if (n === 1) this.append(live, participantId, 'participant.connected', { participantId });
  }

  disconnected(incidentId: string, participantId: string): void {
    const live = this.get(incidentId);
    const n = Math.max(0, (live.connections.get(participantId) ?? 0) - 1);
    live.connections.set(participantId, n);
    if (n === 0 && !live.log.ended && live.people.get(participantId)) {
      this.append(live, participantId, 'participant.disconnected', { participantId });
    }
  }

  position(incidentId: string, participantId: string, body: { location?: unknown; accuracy?: unknown }): void {
    const live = this.get(incidentId);
    if (live.log.ended || !live.people.get(participantId)) return;
    const location = point(body?.location);
    const accuracy = typeof body.accuracy === 'number' && Number.isFinite(body.accuracy) ? body.accuracy : undefined;
    const p: LivePosition = { participantId, location, accuracy, at: Date.now() };
    live.positions.set(participantId, p);
    this.outlet?.position(incidentId, p);
    if (this.shouldSample(live, participantId, location)) {
      this.append(live, participantId, 'participant.location', { participantId, location, accuracy });
    }
  }

  act(incidentId: string, participantId: string, req: ActRequest): ActResult {
    const live = this.get(incidentId);
    if (live.log.ended) return { ok: false, error: 'incident_ended' };
    if (!live.people.get(participantId)) return { ok: false, error: 'not_a_participant' };
    if (typeof req?.actionId !== 'string' || !req.actionId || req.actionId.length > 100 || !req.action) {
      return { ok: false, error: 'invalid_action' };
    }
    const key = `${participantId}:${req.actionId}`;
    const before = live.actions.get(key);
    if (before) return before;
    try {
      const result: ActResult = { ok: true, seq: this.apply(live, participantId, req.action, sha(key).slice(0, 24)) };
      live.actions.set(key, result);
      return result;
    } catch (e) {
      if (e instanceof IncidentError) return { ok: false, error: e.code };
      throw e;
    }
  }

  /** `newId` is derived from the action id, so a retry after a restart is recognised too. */
  private apply(live: Live, me: string, a: IncidentAction, newId: string): number {
    const isOwner = live.owner === me;
    const ownerOnly = () => {
      if (!isOwner) throw new IncidentError('owner_only');
    };
    const findSeq = (type: IncidentEventType, field: string) =>
      live.log.events.find((e) => e.type === type && (e.data as Record<string, unknown>)[field] === newId)!.seq;

    // Anyone with the link may watch; whoever adds something must be known in the record.
    if (live.guests.has(me) && ['place.add', 'message.send', 'photo.share'].includes(a.type))
      throw new IncidentError('say_who_you_are');

    switch (a.type) {
      case 'identify': {
        const role = text(a.role, 60, 'role_required');
        const was = live.names.get(me)!;
        const name = a.name?.trim()
          ? text(a.name, 60, 'name_required')
          : isNumbered(was, role)
            ? was
            : freeName(live, role);
        return this.append(live, me, 'participant.identified', { participantId: me, name, role, was }).seq;
      }
      case 'place.add': {
        if (live.places.has(newId)) return findSeq('place.added', 'placeId');
        if (a.kind !== 'point' && a.kind !== 'area') throw new IncidentError('invalid_place');
        return this.append(live, me, 'place.added', {
          placeId: newId,
          kind: a.kind,
          category: category(a.category),
          label: text(a.label, MAX_LABEL, 'label_required'),
          points: shape(a.kind, a.points),
        }).seq;
      }
      case 'place.update': {
        const p = this.ownedPlace(live, me, a.placeId);
        const data: EventDataMap['place.updated'] = { placeId: a.placeId };
        if (a.category !== undefined) data.category = category(a.category);
        if (a.label !== undefined) data.label = text(a.label, MAX_LABEL, 'label_required');
        if (a.points !== undefined) data.points = shape(p.kind, a.points);
        if (Object.keys(data).length === 1) throw new IncidentError('nothing_to_change');
        return this.append(live, me, 'place.updated', data).seq;
      }
      case 'place.remove':
        this.ownedPlace(live, me, a.placeId);
        return this.append(live, me, 'place.removed', { placeId: a.placeId }).seq;
      case 'message.send': {
        if (live.messages.has(newId)) return findSeq('message.sent', 'messageId');
        const present = [...live.people].filter(([id, here]) => here && id !== me).map(([id]) => id);
        const all = a.to === 'all';
        const to = a.to === 'all' ? present : Array.isArray(a.to) ? [...new Set(a.to)] : [];
        if (!all && (to.length === 0 || to.some((id) => !present.includes(id))))
          throw new IncidentError('invalid_recipient');
        return this.append(
          live,
          me,
          'message.sent',
          {
            messageId: newId,
            text: text(a.text, MAX_TEXT, 'text_required'),
            to: all ? 'all' : to,
            recipients: to,
            urgent: a.urgent === true,
            ...this.ref(live, a.ref),
          },
          all ? undefined : [me, ...to],
        ).seq;
      }
      case 'message.ack': {
        const m = live.messages.get(a.messageId);
        if (!m || m.sender === me || (m.audience && !m.audience.includes(me)))
          throw new IncidentError('unknown_message');
        if (a.level !== 'received' && a.level !== 'seen') throw new IncidentError('invalid_action');
        if (m.acks.has(`${me}:${a.level}`)) {
          return live.log.events.find(
            (e) =>
              e.type === 'message.acked' &&
              e.actor === me &&
              e.data.messageId === a.messageId &&
              e.data.level === a.level,
          )!.seq;
        }
        return this.append(
          live,
          me,
          'message.acked',
          { messageId: a.messageId, participantId: me, level: a.level },
          m.audience,
        ).seq;
      }
      case 'photo.share': {
        if (live.media.get(a.mediaId)?.owner !== me) throw new IncidentError('unknown_photo');
        const caption = typeof a.caption === 'string' ? a.caption.trim().slice(0, MAX_LABEL) : '';
        return this.append(live, me, 'photo.shared', { mediaId: a.mediaId, caption, ...this.ref(live, a.ref) }).seq;
      }
      case 'incident.move':
        ownerOnly();
        return this.append(live, me, 'incident.moved', { location: point(a.location) }).seq;
      case 'incident.transfer':
        ownerOnly();
        if (a.to === me || !live.people.get(a.to)) throw new IncidentError('invalid_recipient');
        return this.append(live, me, 'incident.owner_changed', { from: me, to: a.to }).seq;
      case 'drone.attach': {
        ownerOnly();
        if (!this.devices.some((d) => d.type === 'drone' && d.id === a.droneId))
          throw new IncidentError('unknown_drone');
        if (live.drones.has(a.droneId)) throw new IncidentError('already_attached');
        const seq = this.append(live, me, 'drone.attached', { droneId: a.droneId }).seq;
        this.outlet?.source(live.log.incidentId, this.source(live));
        for (const t of this.telemetry.values())
          if (t.droneId === a.droneId) this.outlet?.telemetry(live.log.incidentId, t);
        return seq;
      }
      case 'incident.end': {
        ownerOnly();
        const seq = this.append(live, me, 'incident.ended', {}).seq;
        if (bug('end-keeps-access')) {
          this.outlet?.closed(live.log.incidentId, me);
          return seq;
        }
        for (const p of live.log.secrets.participants) p.active = false;
        live.log.saveSecrets();
        this.outlet?.closed(live.log.incidentId);
        return seq;
      }
      case 'leave': {
        if (isOwner) throw new IncidentError('owner_must_transfer_or_end');
        const seq = this.append(live, me, 'participant.left', { participantId: me }).seq;
        for (const p of live.log.secrets.participants) if (p.participantId === me) p.active = false;
        live.log.saveSecrets();
        live.positions.delete(me);
        this.outlet?.closed(live.log.incidentId, me);
        return seq;
      }
      default:
        throw new IncidentError('invalid_action');
    }
  }

  // ------------------------------------------------------------------ media

  saveMedia(incidentId: string, participantId: string, type: string, bytes: Buffer): string {
    const live = this.get(incidentId);
    if (!IMAGE_TYPES.includes(type) || !looksLikeImage(type, bytes)) throw new IncidentError('unsupported_image', 415);
    const mediaId = randomUUID();
    writeFileSync(live.log.mediaPath(mediaId), bytes);
    writeFileSync(live.log.mediaPath(`${mediaId}.json`), JSON.stringify({ type }));
    live.media.set(mediaId, { owner: participantId, type });
    return mediaId;
  }

  /** Only photos that were actually shared in this incident can be read. */
  readMedia(incidentId: string, mediaId: string): { type: string; bytes: Buffer } {
    const live = this.get(incidentId);
    const shared = live.log.events.some((e) => e.type === 'photo.shared' && e.data.mediaId === mediaId);
    if (!shared || !existsSync(live.log.mediaPath(mediaId))) throw new IncidentError('unknown_photo', 404);
    const meta = JSON.parse(readFileSync(live.log.mediaPath(`${mediaId}.json`), 'utf8')) as { type: string };
    return { type: meta.type, bytes: readFileSync(live.log.mediaPath(mediaId)) };
  }

  /** Drones the owner could still add. Nobody else may learn about them. */
  unattached(incidentId: string, participantId: string): { id: string; name: string }[] {
    const live = this.get(incidentId);
    if (live.owner !== participantId) throw new IncidentError('owner_only', 403);
    return this.devices
      .filter((d) => d.type === 'drone' && !live.drones.has(d.id))
      .map(({ id, name }) => ({ id, name }));
  }

  hasDrone(incidentId: string, droneId: string): boolean {
    return this.get(incidentId).drones.has(droneId);
  }

  // ------------------------------------------------- telemetry and simulator

  /**
   * Called for every simulator message before faults are applied. Returns the stamped
   * value to hand to `deliver` when (and if) the message gets through.
   */
  ingest(topicName: string, payload: unknown): LiveTelemetry | null {
    if (topicName === 'devices') {
      if (Array.isArray(payload)) this.devices = payload as DeviceInfo[];
      for (const live of this.active()) this.outlet?.source(live.log.incidentId, this.source(live));
      return null;
    }
    const parsed = parseTopic(topicName);
    // Data can arrive before the device list (video does, at start-up), so unknown devices are kept.
    if (!parsed || this.devices.some((d) => d.type === 'dock' && d.id === parsed.deviceId)) return null;
    const n = (this.counters.get(topicName) ?? 0) + 1;
    this.counters.set(topicName, n);
    for (const live of this.active()) {
      if (live.drones.has(parsed.deviceId)) this.recordDrone(live, parsed.deviceId, parsed.attribute, payload);
    }
    return { droneId: parsed.deviceId, attribute: parsed.attribute, payload, at: Date.now(), n };
  }

  deliver(t: LiveTelemetry): void {
    // Alerts are events; they travel in the log, which is ordered and never dropped.
    if (t.attribute === 'alerts') return;
    const key = `${t.droneId}/${t.attribute}`;
    const last = this.telemetry.get(key);
    if (!last || last.n < t.n) this.telemetry.set(key, t);
    const watched = bug('end-keeps-access') ? [...this.incidents.values()] : this.active();
    for (const live of watched) if (live.drones.has(t.droneId)) this.outlet?.telemetry(live.log.incidentId, t);
  }

  simulator(connected: boolean): void {
    if (this.simulatorConnected === connected) return;
    this.simulatorConnected = connected;
    for (const live of this.active()) {
      this.append(live, 'system', 'simulator.connection', { connected });
      this.outlet?.source(live.log.incidentId, this.source(live));
    }
  }

  /** Injected faults are kept for the closed record but not shown to people during the incident. */
  fault(action: string, detail: string): void {
    for (const live of this.active()) this.append(live, 'system', 'simulator.fault', { action, detail }, []);
  }

  private recordDrone(live: Live, droneId: string, attribute: string, payload: unknown): void {
    const p = (payload ?? {}) as Record<string, any>;
    const changed = (key: string, value: string) => {
      const before = live.droneState.get(`${droneId}/${key}`);
      live.droneState.set(`${droneId}/${key}`, value);
      return before !== value;
    };
    if (attribute === 'alerts' && typeof p.message === 'string') {
      const { level = 'info', code = '', message } = p;
      this.append(live, droneId, 'drone.alert', { droneId, level: String(level), code: String(code), message });
    } else if (
      attribute === 'flight_status' &&
      typeof p.flight_status === 'string' &&
      changed('status', p.flight_status)
    ) {
      this.append(live, droneId, 'drone.status', { droneId, status: p.flight_status });
    } else if (attribute === 'video' && typeof p.enabled === 'boolean' && changed('video', String(p.enabled))) {
      this.append(live, droneId, 'drone.video', { droneId, enabled: p.enabled });
    } else if (attribute === 'global_position') {
      const { latitude, longitude, height } = p.position ?? {};
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
      const location = { latitude, longitude };
      if (this.shouldSample(live, droneId, location)) {
        this.append(live, droneId, 'drone.location', {
          droneId,
          location,
          height: Number.isFinite(height) ? height : null,
        });
      }
    }
  }

  // --------------------------------------------------------------- internals

  private append<T extends IncidentEventType>(
    live: Live,
    actor: string,
    type: T,
    data: EventDataMap[T],
    audience?: string[],
  ): IncidentEvent {
    const event = live.log.append(actor, type, data, audience);
    this.reduce(live, event);
    const send = () => this.outlet?.event(live.log.incidentId, event);
    if (type === 'place.added' && bug('late-marker')) setTimeout(send, 8000);
    else send();
    return event;
  }

  private rebuild(log: IncidentLog): Live {
    const live: Live = {
      log,
      title: '',
      owner: '',
      drones: new Set(),
      people: new Map(),
      names: new Map(),
      usedNames: new Set(),
      guests: new Set(),
      places: new Map(),
      messages: new Map(),
      media: new Map(),
      actions: new Map(),
      positions: new Map(),
      connections: new Map(),
      sampled: new Map(),
      droneState: new Map(),
    };
    for (const e of log.events) this.reduce(live, e);
    return live;
  }

  /** The only place that turns events into state, so live and reloaded incidents agree. */
  private reduce(live: Live, e: IncidentEvent): void {
    switch (e.type) {
      case 'incident.created':
        live.title = e.data.title;
        live.owner = e.actor;
        live.drones = new Set(e.data.droneIds);
        break;
      case 'incident.owner_changed':
        live.owner = e.data.to;
        break;
      case 'participant.joined':
        live.people.set(e.data.participantId, true);
        live.names.set(e.data.participantId, e.data.name);
        live.usedNames.add(e.data.name);
        if (e.data.guest) live.guests.add(e.data.participantId);
        break;
      case 'participant.identified':
        live.names.set(e.data.participantId, e.data.name);
        live.usedNames.add(e.data.name);
        live.guests.delete(e.data.participantId);
        break;
      case 'participant.left':
        live.people.set(e.data.participantId, false);
        break;
      case 'participant.location':
        live.sampled.set(e.data.participantId, { at: e.at, location: e.data.location });
        break;
      case 'place.added':
        live.places.set(e.data.placeId, { owner: e.actor, kind: e.data.kind, removed: false });
        break;
      case 'place.removed':
        live.places.get(e.data.placeId)!.removed = true;
        break;
      case 'message.sent':
        live.messages.set(e.data.messageId, { sender: e.actor, audience: e.audience, acks: new Set() });
        break;
      case 'message.acked':
        live.messages.get(e.data.messageId)?.acks.add(`${e.data.participantId}:${e.data.level}`);
        break;
      case 'drone.attached':
        live.drones.add(e.data.droneId);
        break;
      case 'drone.location':
        live.sampled.set(e.data.droneId, { at: e.at, location: e.data.location });
        break;
      case 'drone.status':
        live.droneState.set(`${e.data.droneId}/status`, e.data.status);
        break;
      case 'drone.video':
        live.droneState.set(`${e.data.droneId}/video`, String(e.data.enabled));
        break;
    }
  }

  private shouldSample(live: Live, id: string, location: GeoPoint): boolean {
    const last = live.sampled.get(id);
    return (
      !last || (Date.now() - last.at >= LOCATION_SAMPLE_MS && metres(last.location, location) >= LOCATION_SAMPLE_M)
    );
  }

  private ref(live: Live, ref: ContextRef | undefined): { ref?: ContextRef } {
    if (!ref) return {};
    const out: ContextRef = {};
    if (ref.placeId !== undefined) {
      if (!live.places.has(ref.placeId)) throw new IncidentError('unknown_place');
      out.placeId = ref.placeId;
    }
    if (ref.droneId !== undefined) {
      if (!live.drones.has(ref.droneId)) throw new IncidentError('unknown_drone');
      out.droneId = ref.droneId;
    }
    if (ref.point !== undefined) out.point = point(ref.point);
    return Object.keys(out).length ? { ref: out } : {};
  }

  private ownedPlace(live: Live, me: string, placeId: string): Place {
    const p = live.places.get(placeId);
    if (!p || p.removed) throw new IncidentError('unknown_place');
    if (p.owner !== me && live.owner !== me) throw new IncidentError('not_allowed');
    return p;
  }

  private source(live: Live): SourceStatus {
    const mine = this.devices.filter((d) => d.type === 'drone' && live.drones.has(d.id));
    return {
      simulatorConnected: this.simulatorConnected,
      droneIds: mine.map((d) => d.id),
      names: Object.fromEntries(mine.map((d) => [d.id, d.name])),
    };
  }

  private summary(live: Live): IncidentSummary {
    const events = live.log.events;
    return {
      id: live.log.incidentId,
      title: live.title,
      startedAt: events[0]?.at ?? 0,
      endedAt: live.log.ended ? events.at(-1)!.at : null,
      participants: live.people.size,
    };
  }

  private grant(live: Live, participantId: string, requestId: string): string {
    const sessionToken = newToken();
    live.log.secrets.participants.push({
      participantId,
      sessionHash: sha(sessionToken),
      requestId: sha(requestId),
      active: true,
    });
    live.log.saveSecrets();
    return sessionToken;
  }

  private byJoinToken(token: unknown): Live {
    const hash = sha(typeof token === 'string' ? token : '');
    for (const live of this.incidents.values()) {
      if (live.log.secrets.joinHash !== hash) continue;
      if (live.log.ended) throw new IncidentError('incident_ended', 410);
      return live;
    }
    throw new IncidentError('invalid_link', 404);
  }

  private get(incidentId: string): Live {
    const live = this.incidents.get(incidentId);
    if (!live) throw new IncidentError('unknown_incident', 404);
    return live;
  }

  private active(): Live[] {
    return [...this.incidents.values()].filter((l) => !l.log.ended);
  }
}

export function visible(e: IncidentEvent, participantId: string): boolean {
  if (bug('private-leak') && e.audience?.length) return true;
  return !e.audience || e.audience.includes(participantId);
}

/** Deliberate bug: each message is credited to whoever spoke before. */
function misattribute(events: IncidentEvent[]): IncidentEvent[] {
  let previous: string | null = null;
  return events.map((e) => {
    if (e.type !== 'message.sent') return e;
    const actor = previous ?? e.actor;
    previous = e.actor;
    return { ...e, actor };
  });
}

const isNumbered = (name: string, word: string) => name.startsWith(`${word} `) && /^\d+$/.test(name.slice(word.length + 1));

/** "Fire 1", "Fire 2"…: the first number nobody in this incident has ever had. */
function freeName(live: Live, word: string): string {
  let n = 1;
  while (live.usedNames.has(`${word} ${n}`)) n++;
  return `${word} ${n}`;
}

function category(v: unknown) {
  const found = PLACE_CATEGORIES.find((c) => c === v);
  if (!found) throw new IncidentError('invalid_place');
  return found;
}

function shape(kind: 'point' | 'area', points: unknown): GeoPoint[] {
  const ok =
    Array.isArray(points) && (kind === 'point' ? points.length === 1 : points.length >= 3 && points.length <= 200);
  if (!ok) throw new IncidentError('invalid_shape');
  return points.map(point);
}

function looksLikeImage(type: string, b: Buffer): boolean {
  if (type === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8;
  if (type === 'image/png') return b.subarray(1, 4).toString('latin1') === 'PNG';
  return b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP';
}
