import { timingSafeEqual, createHash } from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { IncidentError, type IncidentService } from './service.js';
import type { VideoGate } from './video-gate.js';

const digest = (s: string) => createHash('sha256').update(s).digest();

export function incidentRouter(service: IncidentService, video: VideoGate, operatorKey: string): Router {
  const r = Router();
  const handle =
    (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response, next: NextFunction) => {
      try {
        await fn(req, res);
      } catch (e) {
        if (e instanceof IncidentError) res.status(e.status).json({ error: e.code });
        else next(e);
      }
    };
  const isOperator = (req: Request) => timingSafeEqual(digest(req.get('x-operator-key') ?? ''), digest(operatorKey));
  const operator = (req: Request) => {
    if (!isOperator(req)) throw new IncidentError('operator_only', 401);
  };
  const member = (req: Request) => {
    const s = service.session((req.get('authorization') ?? '').replace(/^Bearer /, ''));
    if (!s || s.incidentId !== req.params.id) throw new IncidentError('no_access', 403);
    return s;
  };

  r.post(
    '/incidents',
    handle((req, res) => {
      operator(req);
      res.status(201).json(service.start(req.body));
    }),
  );
  r.get(
    '/incidents',
    handle((req, res) => {
      operator(req);
      res.json({ incidents: service.list() });
    }),
  );
  r.get(
    '/incidents/:id/record',
    handle((req, res) => {
      operator(req);
      res.json(service.record(req.params.id));
    }),
  );

  r.post(
    '/join/preview',
    handle((req, res) => res.json(service.previewJoin(req.body?.token))),
  );
  r.post(
    '/join',
    handle((req, res) => res.status(201).json(service.join(req.body))),
  );

  r.get(
    '/incidents/:id/drones',
    handle((req, res) => {
      const s = member(req);
      res.json({ drones: service.unattached(s.incidentId, s.participantId) });
    }),
  );

  r.post(
    '/incidents/:id/media',
    express.raw({ type: 'image/*', limit: '5mb' }),
    handle((req, res) => {
      const s = member(req);
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new IncidentError('unsupported_image', 415);
      const mediaId = service.saveMedia(
        s.incidentId,
        s.participantId,
        (req.get('content-type') ?? '').split(';')[0],
        req.body,
      );
      res.status(201).json({ mediaId });
    }),
  );
  r.get(
    '/incidents/:id/media/:mediaId',
    handle((req, res) => {
      if (!isOperator(req)) member(req);
      const m = service.readMedia(req.params.id, req.params.mediaId);
      res
        .set({ 'content-type': m.type, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' })
        .send(m.bytes);
    }),
  );

  r.post(
    '/incidents/:id/whep/:droneId',
    express.text({ type: 'application/sdp', limit: '200kb' }),
    handle(async (req, res) => {
      const s = member(req);
      if (!service.hasDrone(s.incidentId, req.params.droneId)) throw new IncidentError('no_access', 403);
      const answer = await video.open(
        s,
        req.params.droneId,
        String(req.body),
        () => service.session((req.get('authorization') ?? '').replace(/^Bearer /, '')) !== null,
      );
      res.status(201).type('application/sdp').send(answer);
    }),
  );

  return r;
}
