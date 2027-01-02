import type { ContextRef, GeoPoint, IncidentEvent, PlaceCategory, PlaceKind } from '@cockpit/protocol';
import { bug } from './lab';

export interface Person {
  id: string;
  name: string;
  /** Every name they had and the event it began with, so the record can use the one of that moment. */
  names: { seq: number; name: string }[];
  role: string;
  /** Has not said who they are yet. */
  guest: boolean;
  joinedAt: number;
  leftAt: number | null;
  connected: boolean;
  /** Last time they were recorded at a new place. */
  movedAt: number | null;
  location: GeoPoint | null;
}
export interface Place {
  id: string;
  kind: PlaceKind;
  category: PlaceCategory;
  label: string;
  points: GeoPoint[];
  owner: string;
  addedAt: number;
  changedAt: number | null;
  removed: boolean;
}
export interface Message {
  id: string;
  at: number;
  sender: string;
  text: string;
  to: 'all' | string[];
  recipients: string[];
  urgent: boolean;
  ref?: ContextRef;
  received: string[];
  seen: string[];
}
export interface Photo {
  mediaId: string;
  at: number;
  sender: string;
  caption: string;
  ref?: ContextRef;
}
export interface DroneHistory {
  id: string;
  status: string | null;
  location: GeoPoint | null;
  alerts: { at: number; level: string; code: string; message: string }[];
}
export interface IncidentState {
  title: string;
  location: GeoPoint | null;
  /** Where the incident was before it moved, oldest first. */
  earlier: { point: GeoPoint; until: number }[];
  startedAt: number;
  endedAt: number | null;
  owner: string;
  people: Record<string, Person>;
  places: Record<string, Place>;
  messages: Message[];
  photos: Photo[];
  drones: Record<string, DroneHistory>;
  events: IncidentEvent[];
}

export const emptyState = (): IncidentState => ({
  title: '',
  location: null,
  earlier: [],
  startedAt: 0,
  endedAt: null,
  owner: '',
  people: {},
  places: {},
  messages: [],
  photos: [],
  drones: {},
  events: [],
});

const newDrone = (id: string): DroneHistory => ({ id, status: null, location: null, alerts: [] });

/** Adds events to a state. Used for the live view, for catching up, and for replaying a closed record. */
export function applyEvents(before: IncidentState, events: IncidentEvent[]): IncidentState {
  const s: IncidentState = {
    ...before,
    people: { ...before.people },
    places: { ...before.places },
    drones: { ...before.drones },
    messages: [...before.messages],
    photos: [...before.photos],
    events: [...before.events],
  };
  const person = (id: string, change: Partial<Person>) => {
    if (s.people[id]) s.people[id] = { ...s.people[id], ...change };
  };
  const drone = (id: string, change: Partial<DroneHistory>) => {
    s.drones[id] = { ...(s.drones[id] ?? newDrone(id)), ...change };
  };
  let lastSeq = s.events.at(-1)?.seq ?? 0;
  for (const e of events) {
    const repeated = e.seq <= lastSeq;
    if (repeated && !(bug('reconnect-duplicates') && e.type === 'message.sent')) continue;
    lastSeq = Math.max(lastSeq, e.seq);
    s.events.push(e);
    switch (e.type) {
      case 'incident.created':
        s.title = e.data.title;
        s.location = e.data.location;
        s.startedAt = e.at;
        s.owner = e.actor;
        for (const id of e.data.droneIds) drone(id, {});
        break;
      case 'incident.moved':
        if (s.location) s.earlier = [...s.earlier, { point: s.location, until: e.at }];
        s.location = e.data.location;
        break;
      case 'incident.ended':
        s.endedAt = e.at;
        break;
      case 'incident.owner_changed':
        s.owner = e.data.to;
        break;
      case 'participant.joined':
        s.people[e.data.participantId] = {
          id: e.data.participantId,
          name: e.data.name,
          names: [{ seq: e.seq, name: e.data.name }],
          role: e.data.role,
          guest: e.data.guest === true,
          joinedAt: e.at,
          leftAt: null,
          connected: false,
          movedAt: null,
          location: null,
        };
        break;
      case 'participant.identified':
        person(e.data.participantId, {
          name: e.data.name,
          names: [...(s.people[e.data.participantId]?.names ?? []), { seq: e.seq, name: e.data.name }],
          role: e.data.role,
          guest: false,
        });
        break;
      case 'participant.left':
        person(e.data.participantId, { leftAt: e.at, connected: false });
        break;
      case 'participant.connected':
        person(e.data.participantId, { connected: true });
        break;
      case 'participant.disconnected':
        person(e.data.participantId, { connected: false });
        break;
      case 'participant.location':
        person(e.data.participantId, { location: e.data.location, movedAt: e.at });
        break;
      case 'place.added':
        s.places[e.data.placeId] = {
          id: e.data.placeId,
          kind: e.data.kind,
          category: e.data.category,
          label: e.data.label,
          points: e.data.points,
          owner: e.actor,
          addedAt: e.at,
          changedAt: null,
          removed: false,
        };
        break;
      case 'place.updated': {
        const { placeId, ...change } = e.data;
        if (s.places[placeId]) s.places[placeId] = { ...s.places[placeId], ...change, changedAt: e.at };
        break;
      }
      case 'place.removed':
        if (s.places[e.data.placeId])
          s.places[e.data.placeId] = { ...s.places[e.data.placeId], removed: true, changedAt: e.at };
        break;
      case 'message.sent':
        s.messages.push({
          id: e.data.messageId,
          at: e.at,
          sender: e.actor,
          text: e.data.text,
          to: e.data.to,
          recipients: e.data.recipients,
          urgent: e.data.urgent,
          ref: e.data.ref,
          received: [],
          seen: [],
        });
        break;
      case 'message.acked': {
        const i = s.messages.findIndex((m) => m.id === e.data.messageId);
        if (i < 0) break;
        const m = { ...s.messages[i] };
        const who = e.data.participantId;
        if (!m.received.includes(who)) m.received = [...m.received, who]; // seen implies received
        if (e.data.level === 'seen' && !m.seen.includes(who)) m.seen = [...m.seen, who];
        s.messages[i] = m;
        break;
      }
      case 'photo.shared':
        s.photos.push({ mediaId: e.data.mediaId, at: e.at, sender: e.actor, caption: e.data.caption, ref: e.data.ref });
        break;
      case 'drone.attached':
        drone(e.data.droneId, {});
        break;
      case 'drone.status':
        drone(e.data.droneId, { status: e.data.status });
        break;
      case 'drone.location':
        drone(e.data.droneId, { location: e.data.location });
        break;
      case 'drone.alert': {
        const { level, code, message } = e.data;
        drone(e.data.droneId, {
          alerts: [...(s.drones[e.data.droneId]?.alerts ?? []), { at: e.at, level, code, message }],
        });
        break;
      }
    }
  }
  return s;
}

export const CATEGORY_LABEL: Record<PlaceCategory, string> = {
  hazard: 'Hazard',
  'no-go': 'No-go area',
  staging: 'Staging point',
  person: 'Person',
  search: 'Search area',
  incident: 'Incident area',
  note: 'Note',
};

export const clockTime = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const readable = (s: string) => {
  const t = s.replace(/[_.-]+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60
    ? `${s} s ago`
    : s < 3600
      ? `${Math.floor(s / 60)} min ago`
      : `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min ago`;
}
export const coords = (p: GeoPoint) => `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`;

export function nameOf(s: IncidentState, id: string, droneNames: Record<string, string> = {}): string {
  return s.people[id]?.name ?? droneNames[id] ?? (id === 'system' ? 'System' : readable(id));
}

export function refText(s: IncidentState, ref: ContextRef | undefined, droneNames?: Record<string, string>): string {
  if (!ref) return '';
  const parts: string[] = [];
  if (ref.placeId) parts.push(s.places[ref.placeId]?.label ?? 'a removed place');
  if (ref.droneId) parts.push(nameOf(s, ref.droneId, droneNames));
  if (ref.point) parts.push(coords(ref.point));
  return parts.join(', ');
}

/** One sentence per event, readable without having been there. */
export function describe(e: IncidentEvent, s: IncidentState, droneNames?: Record<string, string>): string {
  const n = (id: string) => s.people[id]?.names.filter((x) => x.seq <= e.seq).at(-1)?.name ?? nameOf(s, id, droneNames);
  const about = (ref?: ContextRef) => (ref ? ` (about ${refText(s, ref, droneNames)})` : '');
  const label = (id: string) => s.places[id]?.label ?? 'a place';
  switch (e.type) {
    case 'incident.created':
      return `${n(e.actor)} started the incident “${e.data.title}”`;
    case 'incident.moved':
      return `${n(e.actor)} moved the incident location to ${coords(e.data.location)}`;
    case 'incident.ended':
      return `${n(e.actor)} ended the incident`;
    case 'incident.owner_changed':
      return `${n(e.data.from)} handed over to ${n(e.data.to)}`;
    case 'participant.joined':
      return `${e.data.name}${e.data.role ? ` (${e.data.role})` : ''} joined`;
    case 'participant.identified':
      return `${e.data.was} is now ${e.data.name}${e.data.name.startsWith(e.data.role) ? '' : `, ${e.data.role}`}`;
    case 'participant.left':
      return `${n(e.data.participantId)} left`;
    case 'participant.connected':
      return `${n(e.data.participantId)} connected`;
    case 'participant.disconnected':
      return `${n(e.data.participantId)} lost connection`;
    case 'participant.location':
      return `${n(e.data.participantId)} was at ${coords(e.data.location)}`;
    case 'place.added':
      return `${n(e.actor)} marked ${CATEGORY_LABEL[e.data.category].toLowerCase()} “${e.data.label}”`;
    case 'place.updated':
      if (e.data.label && e.data.category)
        return `${n(e.actor)} corrected a marked place to ${CATEGORY_LABEL[e.data.category].toLowerCase()} “${e.data.label}”`;
      return `${n(e.actor)} changed ${e.data.points ? 'the boundary or position of ' : ''}“${e.data.label ?? label(e.data.placeId)}”`;
    case 'place.removed':
      return `${n(e.actor)} removed “${label(e.data.placeId)}”`;
    case 'message.sent':
      return `${n(e.actor)} to ${e.data.to === 'all' ? 'everyone' : e.data.to.map(n).join(', ')}: “${e.data.text}”${e.data.urgent ? ' (urgent)' : ''}${about(e.data.ref)}`;
    case 'message.acked':
      return `${n(e.data.participantId)} ${e.data.level === 'seen' ? 'saw' : 'received'} the message “${s.messages.find((m) => m.id === e.data.messageId)?.text ?? ''}”`;
    case 'photo.shared':
      return `${n(e.actor)} shared a photo${e.data.caption ? `: “${e.data.caption}”` : ''}${about(e.data.ref)}`;
    case 'drone.attached':
      return `${n(e.data.droneId)} was added to the incident`;
    case 'drone.status':
      return `${n(e.data.droneId)}: ${readable(e.data.status).toLowerCase()}`;
    case 'drone.alert':
      return e.data.message;
    case 'drone.location':
      return `${n(e.data.droneId)} was at ${coords(e.data.location)}${e.data.height === null ? '' : `, ${Math.round(e.data.height)} m up`}`;
    case 'drone.video':
      return `${n(e.data.droneId)} video turned ${e.data.enabled ? 'on' : 'off'}`;
    case 'service.restarted':
      return `The system stopped and was started again. The last entry before that was at ${clockTime(e.data.lastAt)}`;
    case 'simulator.connection':
      return e.data.connected ? 'Drone data source connected' : 'Drone data source lost';
    case 'simulator.fault':
      return `Simulator fault ${e.data.action}: ${e.data.detail}`;
  }
}

/** Left out of the live "what happened" list; the closed record shows everything. */
export const isRoutine = (e: IncidentEvent) =>
  ['participant.location', 'drone.location', 'message.acked', 'participant.connected', 'simulator.fault'].includes(
    e.type,
  );
