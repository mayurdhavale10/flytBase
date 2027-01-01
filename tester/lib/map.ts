/**
 * Works out where a pin sits on Earth by looking at the map picture under it. Each tile's
 * address says which square of the world it shows, so no coordinate from the app is trusted.
 */
import type { Page } from '@playwright/test';
import type { Geo } from './truth';

const MAP = '.incident-map-canvas';

async function geoAt(page: Page, x: number, y: number): Promise<Geo> {
  const hit = await page.evaluate(
    ({ x, y, MAP }) => {
      const tiles = [...document.querySelectorAll<HTMLImageElement>(`${MAP} img.leaflet-tile`)].map((t) => {
        const url = new URL(t.src);
        const osm = url.pathname.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/);
        const q = url.pathname.split('&');
        const g = (k: string) => Number(q.find((p) => p.startsWith(`${k}=`))?.slice(2));
        const [z, tx, ty] = osm ? [osm[1], osm[2], osm[3]].map(Number) : [g('z'), g('x'), g('y')];
        return { z, tx, ty, r: t.getBoundingClientRect() };
      });
      const z = Math.max(...tiles.map((t) => t.z));
      const t = tiles.find((t) => t.z === z && x >= t.r.left && x < t.r.right && y >= t.r.top && y < t.r.bottom);
      return t ? { z, px: t.tx + (x - t.r.left) / t.r.width, py: t.ty + (y - t.r.top) / t.r.height } : null;
    },
    { x, y, MAP },
  );
  if (!hit) throw new Error(`No map picture at ${Math.round(x)},${Math.round(y)}`);
  const n = 2 ** hit.z;
  return {
    longitude: (hit.px / n) * 360 - 180,
    latitude: (Math.atan(Math.sinh(Math.PI * (1 - (2 * hit.py) / n))) * 180) / Math.PI,
  };
}

/** Where the pin is drawn, or null when it is not in the visible part of the map. */
export async function pinPosition(page: Page, key: string): Promise<Geo | null> {
  const pin = await page.evaluate(
    ({ key, MAP }) => {
      const el = document.querySelector(`[data-marker="${key}"]`);
      const map = document.querySelector(MAP);
      if (!el || !map) return null;
      const a = el.getBoundingClientRect();
      const m = map.getBoundingClientRect();
      const x = a.left + a.width / 2;
      const y = a.top + a.height / 2;
      return x > m.left && x < m.right && y > m.top && y < m.bottom ? { x, y } : null;
    },
    { key, MAP },
  );
  return pin && geoAt(page, pin.x, pin.y);
}

/** Puts a finger on the map at a fraction of its width and height; returns the spot on Earth that was touched. */
export async function touchMap(page: Page, fx: number, fy: number): Promise<Geo> {
  const b = (await page.locator(MAP).boundingBox())!;
  const x = Math.round(b.x + b.width * fx);
  const y = Math.round(b.y + b.height * fy);
  const where = await geoAt(page, x, y);
  const free = await page.evaluate(
    ([x, y, map]) => !!document.elementFromPoint(x as number, y as number)?.closest(map as string),
    [x, y, MAP],
  );
  if (!free) throw new Error(`Something covers the map at ${x},${y}`);
  await page.mouse.click(x, y);
  return where;
}
