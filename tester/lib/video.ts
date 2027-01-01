/** Judges the video by its pictures. What the page says about itself is a claim to check, not evidence. */
import { existsSync, readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';

export const W = 16;
export const H = 9;
type Print = number[];
const file = new URL('../fingerprints.json', import.meta.url);
/** clip number -> one small grey picture for every fifth of a second of the original file */
const KNOWN: Record<string, Print[]> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};

export const grab = (page: Page): Promise<Print | null> =>
  page.evaluate(
    ({ W, H }) => {
      const v = document.querySelector<HTMLVideoElement>('figure.video video');
      if (!v || !v.videoWidth) return null;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d')!;
      g.drawImage(v, 0, 0, W, H);
      const d = g.getImageData(0, 0, W, H).data;
      return Array.from({ length: W * H }, (_, i) => Math.round((d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3));
    },
    { W, H },
  );

export const difference = (a: Print, b: Print) => a.reduce((n, x, i) => n + Math.abs(x - b[i]), 0) / a.length;

/** The original clip this picture comes from, with how far it is from the best and the next best clip. */
export function recognise(p: Print): { clip: number; distance: number; next: number } {
  const best = Object.entries(KNOWN)
    .map(([clip, prints]) => ({ clip: Number(clip), distance: Math.min(...prints.map((k) => difference(k, p))) }))
    .sort((a, b) => a.distance - b.distance);
  return { ...best[0], next: best[1].distance };
}

/** The kit gives drone n the clip ((n-1) mod 4)+1; see the kit's docs. */
export const clipOf = (droneId: string) => ((Number(droneId.replace(/\D/g, '')) - 1) % 4) + 1;

/** True when the picture really changes. Looks at the full-size picture, where small movement shows. */
export const isMoving = (page: Page, ms = 1500): Promise<boolean> =>
  page.evaluate(async (ms) => {
    const look = () => {
      const v = document.querySelector<HTMLVideoElement>('figure.video video');
      if (!v || !v.videoWidth) return null;
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = 90;
      const g = c.getContext('2d')!;
      g.drawImage(v, 0, 0, 160, 90);
      return g.getImageData(0, 0, 160, 90).data;
    };
    const a = look();
    await new Promise((r) => setTimeout(r, ms));
    const b = look();
    if (!a || !b) return false;
    let changed = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 3) changed++;
    return changed > 20;
  }, ms);
