import { useEffect, useRef, useState } from 'react';
import { joinAsSomebodyElse, session } from './api';
import { Field } from './bits';
import { act, isGuest, setSharing, useLive } from './live';
import { useUi } from './ui';

const ROLES = [
  'Fire',
  'Police',
  'Medical',
  'Utility or hazmat',
  'Site staff',
  'Drone operator',
  'Management',
  'Volunteer',
  'Other',
];

/** Does it now, or asks "Who are you?" first and then does it. */
export function asSomebody(then: () => void): void {
  if (isGuest()) useUi.setState({ asking: then });
  else then();
}

export function WhoAreYou() {
  const asking = useUi((u) => u.asking);
  return asking && <Sheet then={asking} />;
}

/** One tap on a big button is enough, because people wear gloves and are in a hurry. */
function Sheet({ then }: { then: () => void }) {
  const me = useLive((s) => s.state.people[s.me]);
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [share, setShare] = useState(() => isGuest() || !!session.get()?.shareLocation);
  useEffect(() => dialog.current?.showModal(), []);
  const close = () => useUi.setState({ asking: null });
  const choose = (role: string) => {
    void act({ type: 'identify', role, name: name.trim() || undefined });
    setSharing(share);
    close();
    then();
  };
  return (
    <dialog ref={dialog} className="who" aria-labelledby="who-title" onClose={close}>
      <h2 id="who-title">Who are you?</h2>
      <p>{me?.guest ? 'One tap is enough.' : `You are ${me?.name}.`} Others see it next to what you send and mark.</p>
      <div className="who-roles">
        {ROLES.map((r) => (
          <button key={r} type="button" onClick={() => choose(r)}>
            {r}
          </button>
        ))}
      </div>
      <label className="check">
        <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /> Share my location with
        everyone in this incident
      </label>
      <Field label="Your name (optional, before you tap)">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="name" />
      </Field>
      <p className="hint">
        Everything said and shared here is kept in the incident record, including private messages.
      </p>
      <div className="row">
        <button type="button" onClick={close}>
          Not now
        </button>
        {!me?.guest && (
          <button type="button" onClick={joinAsSomebodyElse}>
            Join as a different person
          </button>
        )}
      </div>
    </dialog>
  );
}
