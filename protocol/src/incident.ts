/** Types and rules shared by the incident service and the incident UI. */

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

// ---------------------------------------------------------------- freshness

export type Freshness = 'live' | 'delayed' | 'stale' | 'disconnected' | 'unavailable';

/** No update for longer than this is stale. */
export const STALE_AFTER_MS = 5000;
/** An update that arrived at least this late makes the value delayed. */
export const DELAYED_LAG_MS = 800;

export interface FreshnessInput {
  /** False when the source does not exist, was removed, or never provides this value. */
  available: boolean;
  viewerConnected: boolean;
  sourceConnected: boolean;
  /** When the source produced the last value (server clock), or null if none yet. */
  sourceAt: number | null;
  /** When this viewer received it, on the server clock. */
  receivedAt: number | null;
  /** Current time on the server clock. */
  now: number;
}

/** The single rule for every live value in the product. First match wins. */
export function freshness(i: FreshnessInput): Freshness {
  if (!i.available) return 'unavailable';
  if (!i.viewerConnected || !i.sourceConnected) return 'disconnected';
  if (i.sourceAt === null || i.receivedAt === null) return 'unavailable';
  if (i.now - i.receivedAt > STALE_AFTER_MS) return 'stale';
  if (i.receivedAt - i.sourceAt >= DELAYED_LAG_MS) return 'delayed';
  return 'live';
}

// ------------------------------------------------------------------- events

export type PlaceKind = 'point' | 'area';
export type PlaceCategory = 'hazard' | 'no-go' | 'staging' | 'person' | 'search' | 'incident' | 'note';
export const PLACE_CATEGORIES: PlaceCategory[] = ['hazard', 'no-go', 'staging', 'person', 'search', 'incident', 'note'];

/** What a message or photo is about, so it still makes sense later. */
export interface ContextRef {
  placeId?: string;
  droneId?: string;
  point?: GeoPoint;
}

export interface EventDataMap {
  'incident.created': { title: string; location: GeoPoint; droneIds: string[] };
  'incident.moved': { location: GeoPoint };
  'incident.ended': Record<string, never>;
  'incident.owner_changed': { from: string; to: string };
  /** A guest opened the link and has not said who they are yet: they can watch, not contribute. */
  'participant.joined': { participantId: string; name: string; role: string; guest?: boolean };
  'participant.identified': { participantId: string; name: string; role: string; was: string };
  'participant.left': { participantId: string };
  'participant.connected': { participantId: string };
  'participant.disconnected': { participantId: string };
  'participant.location': { participantId: string; location: GeoPoint; accuracy?: number };
  'place.added': { placeId: string; kind: PlaceKind; category: PlaceCategory; label: string; points: GeoPoint[] };
  'place.updated': { placeId: string; category?: PlaceCategory; label?: string; points?: GeoPoint[] };
  'place.removed': { placeId: string };
  'message.sent': {
    messageId: string;
    text: string;
    to: 'all' | string[];
    recipients: string[];
    urgent: boolean;
    ref?: ContextRef;
  };
  'message.acked': { messageId: string; participantId: string; level: 'received' | 'seen' };
  'photo.shared': { mediaId: string; caption: string; ref?: ContextRef };
  'drone.attached': { droneId: string };
  'drone.status': { droneId: string; status: string };
  'drone.alert': { droneId: string; level: string; code: string; message: string };
  'drone.location': { droneId: string; location: GeoPoint; height: number | null };
  'drone.video': { droneId: string; enabled: boolean };
  'simulator.connection': { connected: boolean };
  /** This service stopped while people were connected. `lastAt` is the last entry before the gap. */
  'service.restarted': { lastAt: number };
  'simulator.fault': { action: string; detail: string };
}

export type IncidentEventType = keyof EventDataMap;

export type IncidentEvent = {
  [T in IncidentEventType]: {
    seq: number;
    id: string;
    incidentId: string;
    /** Server time, epoch ms. Never decreases with seq. */
    at: number;
    /** Participant id, or "system". */
    actor: string;
    type: T;
    data: EventDataMap[T];
    /** Participant ids allowed to receive it. Absent = everyone. Empty = closed record only. */
    audience?: string[];
    prevHash: string;
    hash: string;
  };
}[IncidentEventType];

// ------------------------------------------------------------------ actions

export type IncidentAction =
  | { type: 'place.add'; kind: PlaceKind; category: PlaceCategory; label: string; points: GeoPoint[] }
  | { type: 'place.update'; placeId: string; category?: PlaceCategory; label?: string; points?: GeoPoint[] }
  | { type: 'place.remove'; placeId: string }
  | { type: 'message.send'; text: string; to: 'all' | string[]; urgent?: boolean; ref?: ContextRef }
  | { type: 'message.ack'; messageId: string; level: 'received' | 'seen' }
  | { type: 'photo.share'; mediaId: string; caption: string; ref?: ContextRef }
  | { type: 'incident.move'; location: GeoPoint }
  | { type: 'incident.transfer'; to: string }
  | { type: 'incident.end' }
  | { type: 'drone.attach'; droneId: string }
  /** Without a name the server gives one, such as "Fire 2". */
  | { type: 'identify'; role: string; name?: string }
  | { type: 'leave' };

/** `actionId` is chosen by the client; repeating it never creates a second event. */
export interface ActRequest {
  actionId: string;
  action: IncidentAction;
}

export type ActResult = { ok: true; seq: number } | { ok: false; error: string };

// -------------------------------------------------------------- live stream

export interface LiveTelemetry {
  droneId: string;
  attribute: string;
  payload: unknown;
  /** Server time before any injected delay. */
  at: number;
  /** Increases per drone and attribute; an older one must be ignored. */
  n: number;
}

export interface LivePosition {
  participantId: string;
  location: GeoPoint;
  accuracy?: number;
  at: number;
}

export interface SourceStatus {
  simulatorConnected: boolean;
  /** Drones that currently exist, of those attached to this incident. */
  droneIds: string[];
  names: Record<string, string>;
}

export interface IncidentSnapshot {
  serverTime: number;
  incidentId: string;
  participantId: string;
  /** Every event this participant may see after `since`, in order. */
  events: IncidentEvent[];
  telemetry: LiveTelemetry[];
  positions: LivePosition[];
  source: SourceStatus;
}

export const INCIDENT_NAMESPACE = '/incident';

// --------------------------------------------------------------------- http

export interface StartIncidentRequest {
  title: string;
  location: GeoPoint;
  ownerName: string;
  /** Omitted = every drone that exists now. */
  droneIds?: string[];
}
export interface JoinRequest {
  token: string;
  /** Left out = watch as a guest, and say who you are later. */
  name?: string;
  role?: string;
  /** Repeating a join with the same id returns the same participant. */
  requestId: string;
}
export interface SessionGrant {
  incidentId: string;
  participantId: string;
  sessionToken: string;
}
export interface StartIncidentResponse extends SessionGrant {
  joinToken: string;
}
export interface IncidentSummary {
  id: string;
  title: string;
  startedAt: number;
  endedAt: number | null;
  participants: number;
}
export interface IncidentRecord {
  summary: IncidentSummary;
  events: IncidentEvent[];
  /** False when the stored record no longer matches its hash chain. */
  intact: boolean;
}
