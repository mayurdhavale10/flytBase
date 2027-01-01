import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventDataMap, IncidentEvent, IncidentEventType } from '@cockpit/protocol';

export interface ParticipantSecret {
  participantId: string;
  sessionHash: string;
  /** The same person in other tabs, newest first. */
  olderSessions?: string[];
  /** The join request that created it, so a repeated join finds it again. */
  requestId: string;
  active: boolean;
}

/** Access data. Kept apart from the event log so it can never be sent out with it. */
export interface IncidentSecrets {
  joinHash: string;
  participants: ParticipantSecret[];
}

const GENESIS = '0'.repeat(64);

function hashEvent(e: Omit<IncidentEvent, 'hash'>): string {
  const { seq, id, incidentId, at, actor, type, data, audience, prevHash } = e;
  return createHash('sha256')
    .update(JSON.stringify([seq, id, incidentId, at, actor, type, data, audience ?? null, prevHash]))
    .digest('hex');
}

export function verifyChain(events: IncidentEvent[]): boolean {
  let prev = GENESIS;
  return events.every((e, i) => {
    const ok = e.seq === i + 1 && e.prevHash === prev && e.hash === hashEvent(e);
    prev = e.hash;
    return ok;
  });
}

/** One incident's append-only, hash-chained log, mirrored to a JSON-lines file. */
export class IncidentLog {
  private constructor(
    readonly incidentId: string,
    private readonly dir: string,
    readonly events: IncidentEvent[],
    readonly secrets: IncidentSecrets,
  ) {}

  static create(root: string, incidentId: string, joinHash: string): IncidentLog {
    const dir = join(root, incidentId);
    mkdirSync(join(dir, 'media'), { recursive: true });
    const log = new IncidentLog(incidentId, dir, [], { joinHash, participants: [] });
    log.saveSecrets();
    return log;
  }

  static loadAll(root: string): IncidentLog[] {
    if (!existsSync(root)) return [];
    const logs: IncidentLog[] = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const dir = join(root, entry.name);
      if (!entry.isDirectory() || !existsSync(join(dir, 'events.jsonl'))) continue;
      try {
        const secrets = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')) as IncidentSecrets;
        logs.push(new IncidentLog(entry.name, dir, readEvents(dir), secrets));
      } catch (e) {
        console.error(`[incident] could not load ${entry.name}: ${(e as Error).message}`);
      }
    }
    return logs;
  }

  get ended(): boolean {
    return this.events.at(-1)?.type === 'incident.ended';
  }

  append<T extends IncidentEventType>(
    actor: string,
    type: T,
    data: EventDataMap[T],
    audience?: string[],
  ): IncidentEvent {
    if (this.ended) throw new Error('incident_ended');
    const last = this.events.at(-1);
    const draft = {
      seq: (last?.seq ?? 0) + 1,
      id: randomUUID(),
      incidentId: this.incidentId,
      at: Math.max(Date.now(), last?.at ?? 0),
      actor,
      type,
      data,
      ...(audience ? { audience } : {}),
      prevHash: last?.hash ?? GENESIS,
    } as Omit<IncidentEvent, 'hash'>;
    const event = { ...draft, hash: hashEvent(draft) } as IncidentEvent;
    // Written before it is shown to anyone: nothing seen live can be missing from the record.
    appendFileSync(join(this.dir, 'events.jsonl'), `${JSON.stringify(event)}\n`);
    this.events.push(event);
    return event;
  }

  /** Re-reads the file, so a record edited on disk is detected. */
  verifyStored(): boolean {
    try {
      const stored = readEvents(this.dir);
      return (
        stored.length === this.events.length && stored.at(-1)?.hash === this.events.at(-1)?.hash && verifyChain(stored)
      );
    } catch {
      return false;
    }
  }

  saveSecrets(): void {
    const file = join(this.dir, 'secrets.json');
    writeFileSync(`${file}.tmp`, JSON.stringify(this.secrets));
    renameSync(`${file}.tmp`, file);
  }

  mediaPath(mediaId: string): string {
    return join(this.dir, 'media', mediaId);
  }
}

function readEvents(dir: string): IncidentEvent[] {
  return readFileSync(join(dir, 'events.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as IncidentEvent);
}
