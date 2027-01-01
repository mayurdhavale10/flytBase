/** Looks at the kit's original clips (not at the product) and remembers five small pictures per second of each. */
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const b = await chromium.launch({ channel: 'chrome' });
const page = await b.newPage();
const out = {};
for (let n = 1; n <= 4; n++) {
  const body = readFileSync(new URL(`../video/samples/sample-${n}.mp4`, import.meta.url));
  await page.route('http://clips.test/**', (r) =>
    r.request().url().endsWith('.mp4')
      ? r.fulfill({ body, contentType: 'video/mp4' })
      : r.fulfill({ body: '<video muted></video>', contentType: 'text/html' }),
  );
  await page.goto('http://clips.test/');
  out[n] = await page.evaluate(async (n) => {
    const blob = await (await fetch(`/${n}.mp4`)).blob();
    const v = document.querySelector('video');
    v.src = URL.createObjectURL(blob);
    await new Promise((ok, no) => ((v.onloadeddata = ok), (v.onerror = () => no(new Error('cannot play clip')))));
    const c = document.createElement('canvas');
    c.width = 16;
    c.height = 9;
    const g = c.getContext('2d', { willReadFrequently: true });
    const prints = [];
    for (let t = 0.1; t < v.duration; t += 0.2) {
      v.currentTime = t;
      await new Promise((ok) => (v.onseeked = ok));
      g.drawImage(v, 0, 0, 16, 9);
      const d = g.getImageData(0, 0, 16, 9).data;
      prints.push(Array.from({ length: 144 }, (_, i) => Math.round((d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3)));
    }
    return prints;
  }, n);
  await page.unroute('http://clips.test/**');
}
await b.close();
writeFileSync(new URL('./fingerprints.json', import.meta.url), JSON.stringify(out));

const diff = (a, b) => a.reduce((s, x, i) => s + Math.abs(x - b[i]), 0) / a.length;
for (const a of [1, 2, 3, 4])
  console.log(
    `clip ${a}: ${out[a].length} pictures; closest picture in another clip:`,
    Math.min(
      ...[1, 2, 3, 4].filter((b) => b !== a).flatMap((b) => out[a].flatMap((p) => out[b].map((q) => diff(p, q)))),
    ).toFixed(1),
    '; neighbouring pictures differ by up to',
    Math.max(...out[a].slice(1).map((p, i) => diff(p, out[a][i]))).toFixed(1),
  );
