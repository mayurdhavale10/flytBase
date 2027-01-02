import type {
  IncidentRecord,
  IncidentSummary,
  JoinRequest,
  SessionGrant,
  StartIncidentRequest,
  StartIncidentResponse,
} from '@cockpit/protocol';
import { config } from '../config';

const MESSAGES: Record<string, string> = {
  invalid_link: 'This link is not valid. Ask the person who sent it for a new one.',
  incident_ended: 'This incident has ended.',
  left_incident: 'You left this incident.',
  say_who_you_are: 'Say who you are first. Others need to know who this is from.',
  name_required: 'Enter a name.',
  title_required: 'Enter a title.',
  operator_only: 'That operator key is not correct.',
  no_access: 'You no longer have access to this incident.',
  not_allowed: 'Only the person who added this, or the incident owner, can change it.',
  owner_only: 'Only the incident owner can do this.',
  owner_must_transfer_or_end: 'Hand over the incident or end it before you leave.',
  unsupported_image: 'This photo type is not supported. Use JPEG, PNG or WebP.',
  invalid_recipient: 'That person is no longer in the incident.',
  unknown_place: 'That place has been removed.',
};
export const explain = (code: string) => MESSAGES[code] ?? `Something went wrong (${code}). Try again.`;

export class ApiError extends Error {
  constructor(readonly code: string) {
    super(code === 'network' ? 'Cannot reach the server. Check your connection and try again.' : explain(code));
  }
}

async function call(path: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}/api${path}`, init);
  } catch {
    throw new ApiError('network');
  }
  if (!res.ok)
    throw new ApiError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? String(res.status));
  return res;
}
const json = async <T>(path: string, headers: Record<string, string>, body?: unknown): Promise<T> =>
  (
    await call(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  ).json() as Promise<T>;

const op = (key: string) => ({ 'x-operator-key': key });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export const api = {
  start: (key: string, body: StartIncidentRequest) => json<StartIncidentResponse>('/incidents', op(key), body),
  list: (key: string) => json<{ incidents: IncidentSummary[] }>('/incidents', op(key)),
  record: (key: string, id: string) => json<IncidentRecord>(`/incidents/${id}/record`, op(key)),
  join: (body: JoinRequest) => json<SessionGrant>('/join', {}, body),
  upload: async (s: SessionGrant, photo: Blob) =>
    (await (
      await call(`/incidents/${s.incidentId}/media`, {
        method: 'POST',
        headers: { ...bearer(s.sessionToken), 'content-type': photo.type },
        body: photo,
      })
    ).json()) as { mediaId: string },
  photo: async (incidentId: string, mediaId: string, auth: { session?: string; operatorKey?: string }) =>
    (
      await call(`/incidents/${incidentId}/media/${mediaId}`, {
        headers: auth.session ? bearer(auth.session) : op(auth.operatorKey ?? ''),
      })
    ).blob(),
  unattached: (s: SessionGrant) =>
    json<{ drones: { id: string; name: string }[] }>(`/incidents/${s.incidentId}/drones`, bearer(s.sessionToken)),
  whep: async (s: SessionGrant, droneId: string, offer: string) =>
    (
      await call(`/incidents/${s.incidentId}/whep/${encodeURIComponent(droneId)}`, {
        method: 'POST',
        headers: { ...bearer(s.sessionToken), 'content-type': 'application/sdp' },
        body: offer,
      })
    ).text(),
};

// Session: one per tab, so a reload keeps your place and two tabs can be two people.
export interface StoredSession extends SessionGrant {
  joinToken: string;
  shareLocation: boolean;
  /** This device was already somebody here when the link was opened again. */
  back?: boolean;
}
const SESSION = 'incident-session';
const OPERATOR = 'incident-operator-key';
export const session = {
  get: (): StoredSession | null => JSON.parse(sessionStorage.getItem(SESSION) ?? 'null') as StoredSession | null,
  set: (s: StoredSession) => sessionStorage.setItem(SESSION, JSON.stringify(s)),
  clear: () => sessionStorage.removeItem(SESSION),
};
export const operatorKey = {
  get: () => sessionStorage.getItem(OPERATOR) ?? '',
  set: (k: string) => sessionStorage.setItem(OPERATOR, k),
  clear: () => sessionStorage.removeItem(OPERATOR),
};
export const inviteLink = (joinToken: string) => `${window.location.origin}/join#${joinToken}`;
/** This device's id in an incident, so that opening the link again never makes a second "you". */
export const deviceKey = (joinToken: string) => `incident-me:${joinToken}`;
/** For a shared tablet, or a second person in the same browser: forget who this was and open the link afresh. */
export function joinAsSomebodyElse(): void {
  const s = session.get();
  if (!s) return;
  localStorage.removeItem(deviceKey(s.joinToken));
  session.clear();
  window.location.assign(inviteLink(s.joinToken));
}
/** randomUUID only exists on secure pages; phones on a local network may not have one. */
export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
