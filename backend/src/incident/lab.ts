import { Router } from 'express';

/**
 * Deliberate bugs, used to prove that the tester works. Nothing here runs unless the
 * server is started with BUG_LAB=on and somebody then switches a bug on.
 */
const active = new Set<string>();
export const bug = (id: string): boolean => active.has(id);

export function labRouter(key: string): Router {
  const r = Router();
  r.get('/', (_req, res) => res.json([...active]));
  r.put('/', (req, res) => {
    if (req.get('x-lab-key') !== key) return res.status(401).json({ error: 'lab_key' });
    active.clear();
    for (const id of Array.isArray(req.body) ? req.body : []) active.add(String(id));
    return res.json({ ok: true });
  });
  return r;
}
