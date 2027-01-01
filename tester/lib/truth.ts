/** What is really true, asked from the simulator and the stored record, never from the page under test. */
import { io } from 'socket.io-client';

export const API = process.env.API_URL ?? 'http://localhost:4000';
export const OPERATOR = process.env.OPERATOR_KEY ?? 'operator';

export interface Geo {
  latitude: number;
  longitude: number;
}
export interface Drone extends Geo {
  id: string;
  status: string;
  battery: number;
  height: number;
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-operator-key': OPERATOR },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

export const world = {
  drones: async () => (await send<{ drones: Record<string, Drone> }>('GET', '/control/state')).drones,
  drone: async (id: string) => (await world.drones())[id],
  fault: (kind: string, more: { value?: number; seconds?: number; deviceId?: string } = {}) =>
    send('POST', '/control/fault', { kind, ...more }),
  calm: () => send('DELETE', '/control/fault'),
  addDrone: () => send<{ id?: string; drone?: { id: string } }>('POST', '/control/drones', {}),
  removeDrone: (id: string) => send('DELETE', `/control/drones/${id}`),
  record: (id: string) =>
    send<{ intact: boolean; events: { type: string; actor: string; at: number; seq: number; data: any }[] }>(
      'GET',
      `/incidents/${id}/record`,
    ),
};

/** Publishes a reading the product has never heard of, the way a newly fitted sensor would. */
export async function newSensor(droneId: string, attribute: string, payload: unknown): Promise<void> {
  const s = io(`${API}/sim`, { auth: { secret: process.env.SIM_SHARED_SECRET ?? 'sim-secret' }, forceNew: true });
  await new Promise<void>((ok, no) => {
    s.on('connect', ok);
    s.on('connect_error', no);
  });
  s.emit('publish', { topic: `flytbase/${droneId}/telemetry/${attribute}`, payload });
  await new Promise((r) => setTimeout(r, 300));
  s.disconnect();
}

/** Plain request with whatever credentials we like, to try doors that should be locked. */
export async function knock(method: string, path: string, headers: Record<string, string> = {}, body?: string) {
  const res = await fetch(`${API}/api${path}`, { method, headers, body });
  return { status: res.status, text: await res.text() };
}

export function metres(a: Geo, b: Geo): number {
  const r = Math.PI / 180;
  const x = (b.longitude - a.longitude) * r * Math.cos(((a.latitude + b.latitude) / 2) * r);
  const y = (b.latitude - a.latitude) * r;
  return Math.hypot(x, y) * 6371008.8;
}
