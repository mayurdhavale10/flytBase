import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { PLACE_CATEGORIES, type PlaceCategory } from '@cockpit/protocol';
import { act, isGuest, personFreshness, serverNow, useLive } from './live';
import { api, session } from './api';
import { Field, Fresh, PhotoView } from './bits';
import {
  CATEGORY_LABEL,
  ago,
  clockTime,
  coords,
  describe,
  isRoutine,
  nameOf,
  readable,
  refText,
  type Message,
  type Photo,
  type Place,
} from './model';
import { PLACE_SYMBOL } from './symbols';
import { emptyDraft, ui, useUi } from './ui';
import { warnings } from './DronePanel';
import { asSomebody } from './WhoAreYou';

const NOT_MOVED_MS = 10 * 60_000;

export function PeoplePanel() {
  const s = useLive();
  const now = serverNow(s);
  const people = Object.values(s.state.people);
  const here = people.filter((p) => p.leftAt === null);
  const gone = people.filter((p) => p.leftAt !== null);
  const iOwn = s.state.owner === s.me;
  return (
    <section aria-label="People">
      <h2>{here.length} in the incident</h2>
      <ul className="people" aria-label="People in the incident">
        {here.map((p) => {
          const pos = s.positions[p.id];
          const still = p.movedAt !== null && now - p.movedAt > NOT_MOVED_MS;
          return (
            <li key={p.id}>
              <div>
                <strong>{p.name}</strong>
                {p.id === s.me && ' (you)'}
                {p.id === s.state.owner && ', Owner'}
                <div className="hint">
                  {p.guest ? 'Only watching so far' : p.role || 'No role given'},{' '}
                  {p.connected ? 'Connected' : 'Lost connection'}
                </div>
                <div>
                  Location <Fresh state={personFreshness(s, p.id)} age={pos ? ago(now - pos.value.at) : undefined} />
                </div>
                {still && <div className="warn">Has not moved for {ago(now - p.movedAt!).replace(' ago', '')}</div>}
              </div>
              <div className="links">
                {p.id === s.me && !iOwn && (
                  <button type="button" onClick={() => useUi.setState({ asking: () => undefined })}>
                    {p.guest ? 'Say who you are' : 'Change'}
                  </button>
                )}
                {pos && (
                  <button
                    type="button"
                    onClick={() => {
                      ui.focus(pos.value.location);
                      useUi.setState({ mapOnly: true });
                    }}
                  >
                    Show on map
                  </button>
                )}
                {p.id !== s.me && (
                  <button type="button" onClick={() => ui.compose({ to: [p.id] })}>
                    Message
                  </button>
                )}
                {iOwn && p.id !== s.me && (
                  <button
                    type="button"
                    onClick={() =>
                      window.confirm(`Hand over this incident to ${p.name}? They will be the owner.`) &&
                      void act({ type: 'incident.transfer', to: p.id })
                    }
                  >
                    Hand over
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {gone.length > 0 && <h3>Left</h3>}
      <ul className="plain" aria-label="People who left">
        {gone.map((p) => (
          <li key={p.id}>
            {p.name} left at {clockTime(p.leftAt!)}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function MessagesPanel() {
  const s = useLive();
  const draft = useUi((u) => u.draft);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const set = (d: Partial<typeof draft>) => useUi.setState({ draft: { ...draft, ...d } });
  const others = Object.values(s.state.people).filter((p) => p.leftAt === null && p.id !== s.me);
  const places = Object.values(s.state.places).filter((p) => !p.removed);
  const mine = s.positions[s.me]?.value.location;
  const to = draft.to === 'all' ? 'all' : draft.to.filter((id) => others.some((o) => o.id === id));
  const canSend = draft.text.trim() !== '' && (to === 'all' || to.length > 0);

  // Ordinary messages count as seen once they are on screen here; urgent ones need a tap.
  const unseen = s.state.messages
    .filter((m) => m.sender !== s.me && !m.urgent && !m.seen.includes(s.me))
    .map((m) => m.id)
    .join();
  useEffect(() => {
    const mark = () => {
      if (document.visibilityState !== 'visible') return;
      const already = new Set(
        useLive
          .getState()
          .pending.flatMap((p) =>
            p.action.type === 'message.ack' && p.action.level === 'seen' ? [p.action.messageId] : [],
          ),
      );
      for (const id of unseen.split(',').filter((x) => x && !already.has(x)))
        void act({ type: 'message.ack', messageId: id, level: 'seen' });
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [unseen]);

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!canSend) return;
    asSomebody(() => {
      void act({ type: 'message.send', text: draft.text, to, urgent: draft.urgent, ref: draft.ref });
      useUi.setState({ draft: emptyDraft });
    });
  };
  const photo = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const who = session.get();
    if (!file || !who) return;
    setPhotoBusy(true);
    setPhotoError('');
    try {
      const { mediaId } = await api.upload(who, await shrink(file));
      void act({
        type: 'photo.share',
        mediaId,
        caption: draft.text,
        ref: draft.ref ?? (mine ? { point: mine } : undefined),
      });
      useUi.setState({ draft: emptyDraft });
    } catch (err) {
      setPhotoError(`Photo not sent. ${(err as Error).message}`);
    } finally {
      setPhotoBusy(false);
    }
  };

  const feed: ({ at: number } & ({ m: Message } | { p: Photo }))[] = [
    ...s.state.messages.map((m) => ({ at: m.at, m })),
    ...s.state.photos.map((p) => ({ at: p.at, p })),
  ].sort((a, b) => a.at - b.at);
  const end = useRef<HTMLLIElement>(null);
  const sending = s.pending.flatMap((p) =>
    p.arrived
      ? []
      : p.action.type === 'message.send'
        ? [{ id: p.actionId, text: p.action.text, lost: p.lost, at: p.createdAt }]
        : p.action.type === 'photo.share'
          ? [{ id: p.actionId, text: `Photo ${p.action.caption}`, lost: p.lost, at: p.createdAt }]
          : [],
  );
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [feed.length, sending.length]);
  const refValue = draft.ref?.placeId
    ? `place:${draft.ref.placeId}`
    : draft.ref?.droneId
      ? `drone:${draft.ref.droneId}`
      : draft.ref?.point
        ? 'me'
        : '';

  return (
    <section aria-label="Messages" className="messages">
      <ul className="feed" aria-label="Message list">
        {feed.map((x) =>
          'm' in x ? (
            <MessageItem key={x.m.id} m={x.m} />
          ) : (
            <li key={x.p.mediaId}>
              <strong>{nameOf(s.state, x.p.sender)}</strong> <span className="hint">{clockTime(x.p.at)}</span>{' '}
              {x.p.caption}
              <PhotoView
                incidentId={session.get()?.incidentId ?? ''}
                mediaId={x.p.mediaId}
                alt={x.p.caption || 'Shared photo'}
              />
              <RefLink item={x.p} />
            </li>
          ),
        )}
        {sending.map((p) => (
          <li key={p.id} className={p.lost ? '' : 'sending'}>
            <strong>You</strong> {p.text}
            <div className="hint">
              {p.lost ? clockTime(p.at) : 'Not sent yet. It will go out when you are connected.'}
            </div>
          </li>
        ))}
        {feed.length + sending.length === 0 && <li className="hint">No messages yet.</li>}
        <li ref={end} className="feed-end" aria-hidden="true" />
      </ul>
      <form className="composer" onSubmit={send}>
        <div className="chips" role="group" aria-label="Send to">
          <span className="hint">To</span>
          <button
            type="button"
            className={to === 'all' ? 'chip on' : 'chip'}
            aria-pressed={to === 'all'}
            onClick={() => set({ to: 'all' })}
          >
            Everyone
          </button>
          {others.map((p) => {
            const on = to !== 'all' && to.includes(p.id);
            return (
              <button
                key={p.id}
                type="button"
                className={on ? 'chip on' : 'chip'}
                aria-pressed={on}
                onClick={() =>
                  set({ to: on ? (to as string[]).filter((x) => x !== p.id) : [...(to === 'all' ? [] : to), p.id] })
                }
              >
                {p.name}
              </button>
            );
          })}
        </div>
        <div className="links quick">
          {['On my way', 'Need help here', 'All clear'].map((t) => (
            <button key={t} type="button" onClick={() => set({ text: t, ref: mine ? { point: mine } : draft.ref })}>
              {t}
            </button>
          ))}
        </div>
        <textarea
          aria-label="Message"
          value={draft.text}
          onChange={(e) => set({ text: e.target.value })}
          maxLength={1000}
          rows={2}
          placeholder={
            to === 'all'
              ? 'Message everyone'
              : `Private to ${to.map((id) => nameOf(s.state, id)).join(', ') || '…choose someone'}`
          }
        />
        <Field label="About">
          <select
            value={refValue}
            onChange={(e) => {
              const [k, id] = e.target.value.split(':');
              set({
                ref:
                  k === 'place'
                    ? { placeId: id }
                    : k === 'drone'
                      ? { droneId: id }
                      : k === 'me' && mine
                        ? { point: mine }
                        : undefined,
              });
            }}
          >
            <option value="">Nothing in particular</option>
            {mine && <option value="me">Where I am now</option>}
            {places.map((p) => (
              <option key={p.id} value={`place:${p.id}`}>
                {p.label}
              </option>
            ))}
            {Object.keys(s.state.drones).map((d) => (
              <option key={d} value={`drone:${d}`}>
                {nameOf(s.state, d, s.source.names)}
              </option>
            ))}
          </select>
        </Field>
        <div className="row">
          <label className="check">
            <input type="checkbox" checked={draft.urgent} onChange={(e) => set({ urgent: e.target.checked })} /> Urgent
          </label>
          <label className="button">
            {photoBusy ? 'Sending photo…' : 'Share photo'}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              disabled={photoBusy}
              onClick={(e) => {
                if (!isGuest()) return;
                e.preventDefault();
                const input = e.currentTarget;
                asSomebody(() => input.click());
              }}
              onChange={(e) => void photo(e)}
            />
          </label>
          <button className="primary" disabled={!canSend}>
            Send
          </button>
        </div>
        {photoError && (
          <p className="error" role="alert">
            {photoError}
          </p>
        )}
      </form>
    </section>
  );
}

function RefLink({ item }: { item: Pick<Message, 'ref'> }) {
  const s = useLive();
  if (!item.ref) return null;
  const { placeId, droneId, point } = item.ref;
  const target = (placeId && s.state.places[placeId]?.points[0]) || point;
  const open = () => {
    if (target) {
      ui.focus(target);
      useUi.setState({ mapOnly: true });
    } else if (droneId) useUi.setState({ tab: 'drones', droneId });
  };
  return (
    <button type="button" className="link" onClick={open}>
      At {refText(s.state, item.ref, s.source.names)}
    </button>
  );
}

function MessageItem({ m }: { m: Message }) {
  const s = useLive();
  const name = (id: string) => nameOf(s.state, id);
  const missing = m.recipients.filter((id) => !m.received.includes(id));
  const count = (list: string[]) => m.recipients.filter((id) => list.includes(id)).length;
  return (
    <li className={m.urgent ? 'urgent' : ''}>
      <strong>{name(m.sender)}</strong>{' '}
      <span className="hint">
        to {m.to === 'all' ? 'everyone' : m.to.map(name).join(', ')}, {clockTime(m.at)}
        {m.urgent && ', Urgent'}
      </span>
      <p>{m.text}</p>
      <RefLink item={m} />
      {m.sender === s.me && m.recipients.length > 0 && (
        <div className="hint">
          Received {count(m.received)} of {m.recipients.length}, Seen {count(m.seen)} of {m.recipients.length}
          {missing.length > 0 && <span className="warn-text">, Not received: {missing.map(name).join(', ')}</span>}
        </div>
      )}
      {m.sender === s.me && m.recipients.length === 0 && <div className="hint">Nobody else was in the incident.</div>}
    </li>
  );
}

/** Cannot be missed: covers the top of the screen until it is acknowledged. */
export function UrgentBanner() {
  const s = useLive();
  const answered = new Set(
    s.pending.flatMap((p) =>
      p.action.type === 'message.ack' && p.action.level === 'seen' ? [p.action.messageId] : [],
    ),
  );
  const waiting = s.state.messages.filter(
    (m) => m.urgent && m.sender !== s.me && !m.seen.includes(s.me) && !answered.has(m.id),
  );
  const first = waiting[0];
  useEffect(() => {
    if (first) navigator.vibrate?.([300, 100, 300]);
  }, [first?.id]);
  if (!first) return null;
  return (
    <div className="urgent-banner" role="alert">
      <div>
        <strong>
          {nameOf(s.state, first.sender)}: {first.text}
        </strong>
        <div>
          {clockTime(first.at)}
          {first.ref && `, ${refText(s.state, first.ref, s.source.names)}`}
          {waiting.length > 1 && `, ${waiting.length - 1} more`}
        </div>
      </div>
      <button type="button" onClick={() => void act({ type: 'message.ack', messageId: first.id, level: 'seen' })}>
        Got it
      </button>
    </div>
  );
}

/** Puts a wrong name or type right without marking the spot again. */
function EditPlace({ place, done }: { place: Place; done: () => void }) {
  const [label, setLabel] = useState(place.label);
  const [category, setCategory] = useState(place.category);
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (label.trim() !== place.label || category !== place.category)
      void act({ type: 'place.update', placeId: place.id, label, category });
    done();
  };
  return (
    <form className="edit-place" aria-label={`Edit ${place.label}`} onSubmit={save}>
      <Field label="Type">
        <select value={category} onChange={(e) => setCategory(e.target.value as PlaceCategory)}>
          {PLACE_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABEL[c]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="What is it?">
        <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} required autoFocus />
      </Field>
      <div className="row">
        <button type="button" onClick={done}>
          Cancel
        </button>
        <button className="primary">Save for everyone</button>
      </div>
    </form>
  );
}

/** What a newcomer needs first. */
export function SummaryPanel() {
  const s = useLive();
  const placeId = useUi((u) => u.placeId);
  const [editing, setEditing] = useState<string | null>(null);
  const places = Object.values(s.state.places).filter((p) => !p.removed);
  const people = Object.values(s.state.people).filter((p) => p.leftAt === null);
  const orders = s.state.messages
    .filter((m) => m.urgent)
    .slice(-3)
    .reverse();
  const roles = new Map<string, number>();
  for (const p of people) {
    const r = p.guest ? 'watching' : p.role || 'No role';
    roles.set(r, (roles.get(r) ?? 0) + 1);
  }
  const key = s.state.events
    .filter((e) => !isRoutine(e))
    .slice(-6)
    .reverse();
  const iOwn = s.state.owner === s.me;
  return (
    <section aria-label="Summary">
      <h2>Right now</h2>
      <p>
        Started {clockTime(s.state.startedAt)}. Owner: <strong>{nameOf(s.state, s.state.owner)}</strong>.{' '}
        {people.length} {people.length === 1 ? 'person' : 'people'} (
        {[...roles].map(([r, n]) => `${n} ${r}`).join(', ')}).
      </p>
      {Object.keys(s.state.drones).map((d) => (
        <div key={d}>
          {nameOf(s.state, d, s.source.names)}: {readable(s.state.drones[d].status ?? 'no status yet')}
          {warnings(s, d).map((w) => (
            <p key={w} className="warn">
              {w}
            </p>
          ))}
        </div>
      ))}
      {orders.length > 0 && <h3>Latest urgent messages</h3>}
      <ul className="plain">
        {orders.map((m) => (
          <li key={m.id}>
            {clockTime(m.at)} {nameOf(s.state, m.sender)}: {m.text}
          </li>
        ))}
      </ul>
      <h3>Marked places</h3>
      {places.length === 0 && <p className="hint">Nothing marked yet.</p>}
      <ul className="places" aria-label="Marked places">
        {places.map((p) => {
          const mayChange = iOwn || p.owner === s.me;
          return (
            <li key={p.id} className={p.id === placeId ? 'on' : ''}>
              <div>
                <strong>
                  <span className="symbol" dangerouslySetInnerHTML={{ __html: PLACE_SYMBOL[p.category] }} />
                  {p.label}
                </strong>
                <div className="hint">
                  {CATEGORY_LABEL[p.category]} by {nameOf(s.state, p.owner)}, {clockTime(p.addedAt)}
                  {p.changedAt && `, changed ${clockTime(p.changedAt)}`}
                  {p.kind === 'point' && `, ${coords(p.points[0])}`}
                </div>
              </div>
              {editing === p.id && mayChange && <EditPlace place={p} done={() => setEditing(null)} />}
              <div className="links">
                <button
                  type="button"
                  onClick={() => {
                    ui.focus(p.points[0]);
                    useUi.setState({ mapOnly: true });
                  }}
                >
                  Show on map
                </button>
                <button type="button" onClick={() => ui.compose({ ref: { placeId: p.id } })}>
                  Message about this
                </button>
                {mayChange && editing !== p.id && (
                  <button type="button" onClick={() => setEditing(p.id)}>
                    Edit
                  </button>
                )}
                {mayChange && (
                  <button
                    type="button"
                    onClick={() => ui.mode({ type: 'draw', kind: p.kind, points: [], placeId: p.id })}
                  >
                    {p.kind === 'area' ? 'Change boundary' : 'Move'}
                  </button>
                )}
                {mayChange && (
                  <button
                    type="button"
                    onClick={() =>
                      window.confirm(`Remove “${p.label}” for everyone?`) &&
                      void act({ type: 'place.remove', placeId: p.id })
                    }
                  >
                    Remove
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <h3>Latest</h3>
      <ul className="plain">
        {key.map((e) => (
          <li key={e.id}>
            {clockTime(e.at)} {describe(e, s.state, s.source.names)}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function LogPanel() {
  const s = useLive();
  return (
    <section aria-label="What happened">
      <h2>What happened so far</h2>
      <ol className="plain log">
        {s.state.events
          .filter((e) => !isRoutine(e))
          .map((e) => (
            <li key={e.id}>
              <time>{clockTime(e.at)}</time> {describe(e, s.state, s.source.names)}
            </li>
          ))}
      </ol>
    </section>
  );
}

/** Phone photos are several MB; a weak network needs far less. */
async function shrink(file: File): Promise<Blob> {
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) return file;
  const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((done) => canvas.toBlob((b) => done(b ?? file), 'image/jpeg', 0.75));
}
