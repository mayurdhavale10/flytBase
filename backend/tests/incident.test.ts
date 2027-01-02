import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as ioc, type Socket } from 'socket.io-client';
import type {
  ActResult,
  IncidentAction,
  IncidentEvent,
  IncidentSnapshot,
  LiveTelemetry,
  SessionGrant,
} from '@cockpit/protocol';
import { createApp } from '../src/app';

const KEY = 'op-key';
const AT = { latitude: 18.56, longitude: 73.77 };
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

let dataDir: string;
let app: ReturnType<typeof createApp>;
let base: string;
let sockets: Socket[];
let videoServer: Server;
let videoCalls: string[];
let sim: Socket;

function boot() {
  const v = videoServer.address();
  app = createApp({
    simSharedSecret: 's',
    simUrl: 'http://127.0.0.1:1',
    corsOrigin: ['*'],
    orgId: 'flytbase',
    videoApiUrl: 'http://127.0.0.1:1',
    videoRtspInternal: '',
    videoWhepPublicUrl: '',
    videoSampleFiles: ['a'],
    videoWhepInternalUrl: `http://127.0.0.1:${typeof v === 'object' && v ? v.port : 0}`,
    dataDir,
    operatorKey: KEY,
  });
  return new Promise<void>((r) =>
    app.httpServer.listen(0, '127.0.0.1', () => {
      const a = app.httpServer.address();
      base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
      r();
    }),
  );
}
async function shutdown() {
  for (const s of sockets) s.close();
  sockets = [];
  await app.io.close();
}

interface Person extends SessionGrant {
  socket: Socket;
  snapshot: IncidentSnapshot;
  events: IncidentEvent[];
  telemetry: LiveTelemetry[];
}

async function open(grant: SessionGrant, since?: number): Promise<Person> {
  const socket = ioc(`${base}/incident`, {
    auth: { token: grant.sessionToken, since },
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
  sockets.push(socket);
  const events: IncidentEvent[] = [];
  const telemetry: LiveTelemetry[] = [];
  socket.on('event', (e: IncidentEvent) => events.push(e));
  socket.on('telemetry', (t: LiveTelemetry) => telemetry.push(t));
  const snapshot = await new Promise<IncidentSnapshot>((res, rej) => {
    socket.once('snapshot', res);
    socket.once('connect_error', rej);
  });
  return { ...grant, socket, snapshot, events, telemetry };
}
const act = (p: Person, action: IncidentAction, actionId = Math.random().toString(36)) =>
  p.socket.timeout(2000).emitWithAck('act', { actionId, action }) as Promise<ActResult>;
const startIncident = async (title = 'Warehouse fire') =>
  (
    await request(base)
      .post('/api/incidents')
      .set('x-operator-key', KEY)
      .send({ title, location: AT, ownerName: 'Asha' })
      .expect(201)
  ).body;
const joinAs = async (token: string, name: string, requestId = name) =>
  (await request(base).post('/api/join').send({ token, name, requestId }).expect(201)).body as SessionGrant;
const record = async (id: string) =>
  (await request(base).get(`/api/incidents/${id}/record`).set('x-operator-key', KEY).expect(200)).body;
const until = (fn: () => boolean) => expect.poll(fn, { timeout: 3000, interval: 20 }).toBe(true);
const publish = (topic: string, payload: unknown) => sim.emit('publish', { topic, payload });

async function connectSim() {
  sim = ioc(`${base}/sim`, { auth: { secret: 's' }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(sim);
  await new Promise<void>((r) => sim.once('connect', () => r()));
  const seen = ioc(base, { transports: ['websocket'], forceNew: true });
  sockets.push(seen);
  const got = new Promise((r) => seen.once('devices', r));
  seen.emit('Subscribe', { topic: 'devices' });
  publish(
    'devices',
    [1, 2].map((n) => ({ id: `drone-${n}`, type: 'drone', name: `Drone ${n}` })),
  );
  await got;
}

beforeEach(async () => {
  sockets = [];
  videoCalls = [];
  dataDir = mkdtempSync(join(tmpdir(), 'incident-'));
  videoServer = createServer((req, res) => {
    videoCalls.push(`${req.method} ${req.url}`);
    res.writeHead(req.method === 'POST' ? 201 : 200, { location: '/drone-1/whep/session-1' }).end('answer');
  });
  await new Promise<void>((r) => videoServer.listen(0, '127.0.0.1', r));
  await boot();
  await connectSim();
});
afterEach(async () => {
  await shutdown();
  videoServer.close();
});

describe('bringing people in', () => {
  it('needs the operator key to start, list or review, and a valid link to join', async () => {
    await request(base).post('/api/incidents').send({ title: 'x', location: AT, ownerName: 'y' }).expect(401);
    await request(base).get('/api/incidents').expect(401);
    const i = await startIncident();
    await request(base)
      .get(`/api/incidents/${i.incidentId}/record`)
      .set('authorization', `Bearer ${i.sessionToken}`)
      .expect(401);
    await request(base).post('/api/join').send({ token: 'guess', name: 'x', requestId: '1' }).expect(404);
    await request(base).post('/api/join').send({ token: i.incidentId, name: 'x', requestId: '1' }).expect(404);
  });

  it('joins once when the same request arrives twice', async () => {
    const i = await startIncident();
    const [a, b] = await Promise.all([joinAs(i.joinToken, 'Ravi', 'r1'), joinAs(i.joinToken, 'Ravi', 'r1')]);
    expect(a.participantId).toBe(b.participantId);
    expect((await record(i.incidentId)).summary.participants).toBe(2);
  });

  it('tells everyone when somebody connects, drops and leaves', async () => {
    const i = await startIncident();
    const owner = await open(i);
    const ravi = await open(await joinAs(i.joinToken, 'Ravi'));
    ravi.socket.close();
    await until(() => owner.events.some((e) => e.type === 'participant.disconnected'));
    const again = await open(ravi);
    expect((await act(again, { type: 'leave' })).ok).toBe(true);
    await until(() => owner.events.some((e) => e.type === 'participant.left'));
    await expect(open(ravi)).rejects.toThrow('no_access');
  });

  it('keeps one incident invisible to another', async () => {
    const a = await startIncident('A');
    const b = await startIncident('B');
    const pa = await open(a);
    const pb = await open(b);
    await act(pa, { type: 'place.add', kind: 'point', category: 'hazard', label: 'secret', points: [AT] });
    await act(pb, { type: 'message.send', text: 'hello', to: 'all' });
    await until(() => pb.events.some((e) => e.type === 'message.sent'));
    expect(JSON.stringify([pb.snapshot, pb.events])).not.toContain('secret');
    await request(base)
      .post(`/api/incidents/${b.incidentId}/whep/drone-1`)
      .set('authorization', `Bearer ${a.sessionToken}`)
      .set('content-type', 'application/sdp')
      .send('o')
      .expect(403);
  });
});

describe('opening the link without a name', () => {
  const openLink = async (token: string, requestId: string) =>
    (await request(base).post('/api/join').send({ token, requestId }).expect(201)).body as SessionGrant;
  const say: IncidentAction = { type: 'message.send', text: 'Hose is ready', to: 'all' };

  it('lets a guest watch, and asks who they are before they add anything', async () => {
    const i = await startIncident();
    const guest = await open(await openLink(i.joinToken, 'g1'));
    expect(JSON.stringify(guest.snapshot.events)).toContain('Guest 1');
    expect(await act(guest, say)).toEqual({ ok: false, error: 'say_who_you_are' });
    const place = { type: 'place.add', kind: 'point', category: 'hazard', label: 'x', points: [AT] } as const;
    expect(await act(guest, { ...place, points: [...place.points] })).toEqual({ ok: false, error: 'say_who_you_are' });
    expect((await act(guest, { type: 'identify', role: 'Fire' })).ok).toBe(true);
    expect((await act(guest, say)).ok).toBe(true);
  });

  it('numbers people with the same role, and keeps a typed name', async () => {
    const i = await startIncident();
    const people = await Promise.all(['g1', 'g2', 'g3'].map((r) => openLink(i.joinToken, r)));
    const [one, two, three] = await Promise.all(people.map((p) => open(p)));
    await act(one, { type: 'identify', role: 'Fire' });
    await act(two, { type: 'identify', role: 'Fire' });
    await act(three, { type: 'identify', role: 'Fire', name: ' Meera ' });
    await act(one, { type: 'identify', role: 'Fire' });
    const names = (await record(i.incidentId)).events
      .filter((e: IncidentEvent) => e.type === 'participant.identified')
      .map((e: IncidentEvent) => (e.data as { name: string }).name);
    expect(names).toEqual(['Fire 1', 'Fire 2', 'Meera', 'Fire 1']);
    const later = await open(await openLink(i.joinToken, 'g4'));
    expect(JSON.stringify(later.snapshot.events)).toContain('Guest 4');
  });

  it('keeps one person, and both tabs working, when the link is opened twice', async () => {
    const i = await startIncident();
    const first = await openLink(i.joinToken, 'same');
    const second = await openLink(i.joinToken, 'same');
    expect(second.participantId).toBe(first.participantId);
    await open(first);
    await open(second);
    expect((await record(i.incidentId)).summary.participants).toBe(2);
  });

  it('still knows who is a guest after a restart', async () => {
    const i = await startIncident();
    const guest = await openLink(i.joinToken, 'g1');
    await shutdown();
    await boot();
    expect(await act(await open(guest), say)).toEqual({ ok: false, error: 'say_who_you_are' });
  });
});

describe('contributing', () => {
  it('delivers a marker to everyone exactly once, even if the sender retries', async () => {
    const i = await startIncident();
    const owner = await open(i);
    const ravi = await open(await joinAs(i.joinToken, 'Ravi'));
    const add: IncidentAction = {
      type: 'place.add',
      kind: 'point',
      category: 'hazard',
      label: 'Gas cylinder',
      points: [AT],
    };
    const first = await act(ravi, add, 'same');
    expect(await act(ravi, add, 'same')).toEqual(first);
    await until(() => owner.events.some((e) => e.type === 'place.added'));
    expect((await record(i.incidentId)).events.filter((e: IncidentEvent) => e.type === 'place.added')).toHaveLength(1);
  });

  it('recognises a retry after the server restarted', async () => {
    const i = await startIncident();
    const add: IncidentAction = { type: 'place.add', kind: 'point', category: 'hazard', label: 'Tank 3', points: [AT] };
    const first = await act(await open(i), add, 'same');
    await shutdown();
    await boot();
    expect(await act(await open(i), add, 'same')).toEqual(first);
    const r = await record(i.incidentId);
    expect(r.events.filter((e: IncidentEvent) => e.type === 'place.added')).toHaveLength(1);
    expect(r.intact).toBe(true);
    expect(r.events.some((e: IncidentEvent) => e.type === 'participant.disconnected')).toBe(true);
  });

  it('shows its own gap in the record after a crash', async () => {
    const i = await startIncident();
    await open(i);
    await shutdown();
    // A crash leaves no goodbye: drop what an orderly stop wrote at the end.
    const file = join(dataDir, i.incidentId, 'events.jsonl');
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    while (!lines.at(-1)!.includes('participant.connected')) lines.pop();
    writeFileSync(file, `${lines.join('\n')}\n`);
    await boot();
    const { events, intact } = await record(i.incidentId);
    expect(events.slice(-2).map((e: IncidentEvent) => e.type)).toEqual(['service.restarted', 'participant.disconnected']);
    expect(events.at(-2).data.lastAt).toBe(JSON.parse(lines.at(-1)!).at);
    expect(intact).toBe(true);
  });

  it('sends a private message only to its recipient, and keeps it in the record', async () => {
    const i = await startIncident();
    const owner = await open(i);
    const ravi = await open(await joinAs(i.joinToken, 'Ravi'));
    const meera = await open(await joinAs(i.joinToken, 'Meera'));
    await act(owner, { type: 'message.send', text: 'only Ravi', to: [ravi.participantId] });
    await act(owner, { type: 'message.send', text: 'everyone', to: 'all', urgent: true });
    await until(() => meera.events.some((e) => e.type === 'message.sent'));
    expect(JSON.stringify(meera.events)).not.toContain('only Ravi');
    expect(JSON.stringify(ravi.events)).toContain('only Ravi');
    const late = await open(await joinAs(i.joinToken, 'Late'));
    expect(JSON.stringify(late.snapshot.events)).not.toContain('only Ravi');
    expect(JSON.stringify((await record(i.incidentId)).events)).toContain('only Ravi');
  });

  it('lets the sender see who received and saw a message', async () => {
    const i = await startIncident();
    const owner = await open(i);
    const ravi = await open(await joinAs(i.joinToken, 'Ravi'));
    await act(owner, { type: 'message.send', text: 'Pull back', to: 'all', urgent: true });
    await until(() => ravi.events.some((e) => e.type === 'message.sent'));
    const sent = ravi.events.find((e) => e.type === 'message.sent')!;
    const messageId = (sent.data as { messageId: string }).messageId;
    await act(ravi, { type: 'message.ack', messageId, level: 'seen' });
    await act(ravi, { type: 'message.ack', messageId, level: 'seen' });
    await until(() => owner.events.some((e) => e.type === 'message.acked'));
    expect(owner.events.filter((e) => e.type === 'message.acked')).toHaveLength(1);
  });

  it('stops other people changing a marker or using owner actions', async () => {
    const i = await startIncident();
    const owner = await open(i);
    const ravi = await open(await joinAs(i.joinToken, 'Ravi'));
    await act(owner, {
      type: 'place.add',
      kind: 'area',
      category: 'no-go',
      label: 'North',
      points: [AT, { ...AT, latitude: 18.57 }, { ...AT, longitude: 73.78 }],
    });
    await until(() => ravi.events.some((e) => e.type === 'place.added'));
    const { placeId } = ravi.events.find((e) => e.type === 'place.added')!.data as { placeId: string };
    expect(await act(ravi, { type: 'place.remove', placeId })).toEqual({ ok: false, error: 'not_allowed' });
    expect(await act(ravi, { type: 'incident.end' })).toEqual({ ok: false, error: 'owner_only' });
    expect(
      await act(ravi, {
        type: 'place.add',
        kind: 'point',
        category: 'note',
        label: 'x',
        points: [{ latitude: 999, longitude: 0 }],
      }),
    ).toEqual({ ok: false, error: 'invalid_location' });
  });

  it('shares photos inside the incident only', async () => {
    const a = await startIncident('A');
    const b = await startIncident('B');
    const up = (body: Buffer) =>
      request(base)
        .post(`/api/incidents/${a.incidentId}/media`)
        .set('authorization', `Bearer ${a.sessionToken}`)
        .set('content-type', 'image/jpeg')
        .send(body);
    await up(Buffer.from('<script>')).expect(415);
    const { mediaId } = (await up(JPEG).expect(201)).body;
    const get = (token: string) =>
      request(base).get(`/api/incidents/${a.incidentId}/media/${mediaId}`).set('authorization', `Bearer ${token}`);
    await get(a.sessionToken).expect(404);
    await act(await open(a), { type: 'photo.share', mediaId, caption: 'Doorway', ref: { point: AT } });
    expect(Buffer.compare((await get(a.sessionToken).expect(200)).body, JPEG)).toBe(0);
    await get(b.sessionToken).expect(403);
  });
});

describe('live data and recovery', () => {
  const battery = 'flytbase/drone-1/telemetry/battery';

  it('passes through telemetry the product has never heard of', async () => {
    const owner = await open(await startIncident());
    publish('flytbase/drone-1/telemetry/gas_sensor', { ppm: 40 });
    await until(() => owner.telemetry.some((t) => t.attribute === 'gas_sensor'));
    expect(owner.telemetry[0].payload).toEqual({ ppm: 40 });
  });

  it('keeps drone data that arrives before the device list', async () => {
    const online = { enabled: true, url: 'x' };
    publish('flytbase/drone-3/telemetry/video', online);
    publish('devices', [{ id: 'drone-3', type: 'drone', name: 'Drone 3' }]);
    let owner: Person;
    await expect
      .poll(async () => {
        owner = await open(await startIncident());
        return owner.snapshot.telemetry.find((t) => t.droneId === 'drone-3')?.payload;
      })
      .toEqual(online);
  });

  it('makes an injected delay visible as lateness', async () => {
    const owner = await open(await startIncident());
    await request(base).post('/api/control/fault').send({ kind: 'socket-delay', value: 300 }).expect(200);
    const arrived = new Promise<number>((r) =>
      owner.socket.once('telemetry', (t: LiveTelemetry) => r(Date.now() - t.at)),
    );
    publish(battery, { percent: 50 });
    expect(await arrived).toBeGreaterThanOrEqual(290);
  });

  it('kicks and refuses incident viewers under the kit socket faults', async () => {
    const owner = await open(await startIncident());
    const gone = new Promise((r) => owner.socket.once('disconnect', r));
    await request(base).post('/api/control/fault').send({ kind: 'socket-refuse', seconds: 5 }).expect(200);
    await gone;
    await expect(open(owner)).rejects.toThrow('unavailable');
  });

  it('gives a returning viewer exactly the events they missed', async () => {
    const i = await startIncident();
    const owner = await open(i);
    const ravi = await open(await joinAs(i.joinToken, 'Ravi'));
    await until(() => ravi.events.length > 0);
    const lastSeq = ravi.events.at(-1)!.seq;
    ravi.socket.close();
    await until(() => owner.events.some((e) => e.type === 'participant.disconnected'));
    await act(owner, { type: 'message.send', text: 'while you were out', to: 'all' });
    const back = await open(ravi, lastSeq);
    expect(back.snapshot.events.map((e) => e.type)).toEqual(['participant.disconnected', 'message.sent']);
  });

  it('reports the simulator going away, and hides injected faults until review', async () => {
    const i = await startIncident();
    const owner = await open(i);
    await request(base).post('/api/control/fault').send({ kind: 'sim-offline', seconds: 1 }).expect(200);
    await until(() => owner.events.some((e) => e.type === 'simulator.connection'));
    expect(owner.events.some((e) => e.type === 'simulator.fault')).toBe(false);
    await expect
      .poll(async () => (await record(i.incidentId)).events.some((e: IncidentEvent) => e.type === 'simulator.fault'))
      .toBe(true);
  });
});

describe('ending and the record', () => {
  it('cuts off the link, sessions, sockets and video', async () => {
    const i = await startIncident();
    const owner = await open(i);
    const ravi = await open(await joinAs(i.joinToken, 'Ravi'));
    await request(base)
      .post(`/api/incidents/${i.incidentId}/whep/drone-1`)
      .set('authorization', `Bearer ${ravi.sessionToken}`)
      .set('content-type', 'application/sdp')
      .send('offer')
      .expect(201);
    const gone = new Promise((r) => ravi.socket.once('disconnect', r));
    expect((await act(owner, { type: 'incident.end' })).ok).toBe(true);
    await gone;
    await expect(open(ravi)).rejects.toThrow('no_access');
    await request(base).post('/api/join').send({ token: i.joinToken, name: 'x', requestId: 'z' }).expect(410);
    await until(() => videoCalls.includes('DELETE /drone-1/whep/session-1'));
  });

  it('keeps an ordered record that stops changing and shows tampering', async () => {
    const i = await startIncident();
    const owner = await open(i);
    publish('flytbase/drone-1/telemetry/alerts', {
      level: 'warning',
      code: 'LOW_BATTERY',
      message: 'low',
      timestamp: 1,
    });
    await until(() => owner.events.some((e) => e.type === 'drone.alert'));
    await act(owner, { type: 'incident.end' });
    publish('flytbase/drone-1/telemetry/alerts', { level: 'info', code: 'LATER', message: 'later', timestamp: 2 });
    const r = await record(i.incidentId);
    expect(r.intact).toBe(true);
    expect(r.events.map((e: IncidentEvent) => e.seq)).toEqual(r.events.map((_: unknown, n: number) => n + 1));
    expect(r.events.every((e: IncidentEvent, n: number) => n === 0 || e.at >= r.events[n - 1].at)).toBe(true);
    expect(r.events.at(-1).type).toBe('incident.ended');

    const file = join(dataDir, i.incidentId, 'events.jsonl');
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original.replace('Warehouse fire', 'Warehouse test'));
    expect((await record(i.incidentId)).intact).toBe(false);
    writeFileSync(file, original);
    appendFileSync(file, original.split('\n')[0] + '\n');
    expect((await record(i.incidentId)).intact).toBe(false);
  });
});
