import { config } from '../config';

/** Deliberate bugs (see lab.ts in the repository root). Only asked for when config.js says `lab: true`. */
let active = new Set<string>();
export const bug = (id: string): boolean => active.has(id);

export async function loadLab(): Promise<void> {
  if (!(window.__config as { lab?: boolean } | undefined)?.lab) return;
  try {
    const res = await fetch(`${config.apiUrl}/api/lab`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) active = new Set((await res.json()) as string[]);
  } catch {
    // No lab, no bugs.
  }
}
