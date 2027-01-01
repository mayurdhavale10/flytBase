import { IncidentError } from './service.js';

interface Viewer {
  incidentId: string;
  participantId: string;
}

/**
 * Opens video sessions on behalf of participants and remembers them, so they can be
 * closed on the video server when somebody leaves or the incident ends.
 */
export class VideoGate {
  private sessions: (Viewer & { url: string })[] = [];

  constructor(private readonly whepBaseUrl: string) {}

  async open(viewer: Viewer, droneId: string, offer: string, stillAllowed: () => boolean): Promise<string> {
    const endpoint = `${this.whepBaseUrl}/${encodeURIComponent(droneId)}/whep`;
    let res: globalThis.Response;
    try {
      res = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/sdp' }, body: offer });
    } catch {
      throw new IncidentError('video_unavailable', 502);
    }
    const answer = await res.text();
    if (!res.ok) throw new IncidentError('video_unavailable', 502);
    const location = res.headers.get('location');
    const url = location ? new URL(location, endpoint).toString() : null;
    if (!stillAllowed()) {
      if (url) await this.drop(url);
      throw new IncidentError('no_access', 403);
    }
    if (url) this.sessions.push({ ...viewer, url });
    return answer;
  }

  async close(incidentId: string, participantId?: string): Promise<void> {
    const mine = (s: Viewer) => s.incidentId === incidentId && (!participantId || s.participantId === participantId);
    const closing = this.sessions.filter(mine);
    this.sessions = this.sessions.filter((s) => !mine(s));
    await Promise.all(closing.map((s) => this.drop(s.url)));
  }

  private async drop(url: string): Promise<void> {
    // 404 means the viewer had already gone.
    await fetch(url, { method: 'DELETE' }).catch((e: Error) =>
      console.warn(`[incident] could not close video session: ${e.message}`),
    );
  }
}
