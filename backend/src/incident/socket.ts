import type { Server, Socket } from 'socket.io';
import { INCIDENT_NAMESPACE } from '@cockpit/protocol';
import type { ActRequest, ActResult } from '@cockpit/protocol';
import { IncidentError, visible, type IncidentService } from './service.js';
import type { VideoGate } from './video-gate.js';

/** Connects participants' browsers to the incident service. */
export function attachIncidentSocket(
  io: Server,
  service: IncidentService,
  video: VideoGate,
  refused: () => boolean,
): void {
  const ns = io.of(INCIDENT_NAMESPACE);
  const room = (incidentId: string) => `i:${incidentId}`;
  const me = (s: Socket) => s.data as { incidentId: string; participantId: string };

  ns.use((socket, next) => {
    if (refused()) return next(new Error('unavailable'));
    const session = service.session(socket.handshake.auth?.token);
    if (!session) return next(new Error('no_access'));
    Object.assign(socket.data, session);
    next();
  });

  ns.on('connection', (socket) => {
    const { incidentId, participantId } = me(socket);
    // Access may have ended between the handshake and now.
    if (!service.session(socket.handshake.auth?.token)) return void socket.disconnect(true);

    socket.on('act', (req: ActRequest, ack?: (r: ActResult) => void) => {
      let result: ActResult;
      try {
        result = service.act(incidentId, participantId, req);
      } catch (e) {
        console.error('[incident] action failed', e);
        result = { ok: false, error: 'server_error' };
      }
      if (typeof ack === 'function') ack(result);
    });
    socket.on('position', (body: { location?: unknown; accuracy?: unknown }) => {
      try {
        service.position(incidentId, participantId, body);
      } catch (e) {
        if (!(e instanceof IncidentError)) console.error('[incident] position failed', e);
      }
    });
    socket.on('clock', (ack?: (serverTime: number) => void) => {
      if (typeof ack === 'function') ack(Date.now());
    });
    socket.on('disconnect', () => service.disconnected(incidentId, participantId));

    // Snapshot and room join happen in one step, so no event falls between them.
    const since = Number(socket.handshake.auth?.since);
    socket.emit('snapshot', service.snapshot(incidentId, participantId, Number.isFinite(since) ? since : 0));
    void socket.join(room(incidentId));
    service.connected(incidentId, participantId);
  });

  const members = (incidentId: string) => [...ns.sockets.values()].filter((s) => me(s).incidentId === incidentId);

  service.setOutlet({
    event(incidentId, event) {
      if (!event.audience) ns.to(room(incidentId)).emit('event', event);
      else for (const s of members(incidentId)) if (visible(event, me(s).participantId)) s.emit('event', event);
    },
    telemetry: (incidentId, t) => void ns.to(room(incidentId)).emit('telemetry', t),
    position: (incidentId, p) => void ns.to(room(incidentId)).emit('position', p),
    source: (incidentId, s) => void ns.to(room(incidentId)).emit('source', s),
    closed(incidentId, participantId) {
      void video.close(incidentId, participantId);
      for (const s of members(incidentId)) {
        if (participantId && me(s).participantId !== participantId) continue;
        s.emit('ended', { reason: participantId ? 'left' : 'incident_ended' });
        // Give the acknowledgement of the closing action time to go out first.
        setImmediate(() => s.disconnect(true));
      }
    },
  });
}
