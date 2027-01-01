/**
 * Tests the running product and gives a verdict.
 *   node run.mjs                 everything
 *   node run.mjs --grep "video"  only matching tests (anything Playwright accepts)
 * Exit code: 0 healthy, 1 broken, 2 could not test.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const API = process.env.API_URL ?? 'http://localhost:4000';
const out = process.env.RESULTS_DIR ?? `results/${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
const more = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (method, path, body) => {
  const r = await fetch(`${API}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.json();
};

process.chdir(here);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const began = Date.now();

// The same starting point every time: no faults, four parked drones, then Drone 1 flies far enough
// that its battery, height and place differ from the others.
try {
  const h = await call('GET', '/health');
  if (h.simulator !== 'connected' || h.video !== 'up') throw new Error(`not ready: ${JSON.stringify(h)}`);
  await call('DELETE', '/control/fault');
  for (const id of Object.keys((await call('GET', '/control/state')).drones))
    if (Number(id.replace(/\D/g, '')) > 4) await call('DELETE', `/control/drones/${id}`);
  await call('POST', '/control/sim', { action: 'reset' });
  await call('POST', '/control/sim', { action: 'start', speed: 10 });
  await call('POST', '/control/command', { deviceId: 'drone-1', type: 'takeoff' });
  while ((await call('GET', '/control/state')).drones['drone-1'].battery > 92) await wait(250);
  await call('POST', '/control/sim', { action: 'start', speed: 1 });
  await call('POST', '/control/video', { action: 'start' });
} catch (e) {
  console.error(`Cannot test: ${e.message}\nIs the product running? (docker compose up -d)`);
  process.exit(2);
}

const play = (project, workers) =>
  new Promise((done) => {
    const p = spawn(
      process.execPath,
      [
        'node_modules/@playwright/test/cli.js',
        'test',
        `--project=${project}`,
        `--workers=${workers}`,
        '--pass-with-no-tests',
        ...more,
      ],
      {
        stdio: 'inherit',
        env: { ...process.env, RESULTS_DIR: out, FORCE_COLOR: '0' },
      },
    );
    p.on('exit', done);
  });
await play('calm', process.env.WORKERS ?? 3);
await play('generated', 2);
await play('storm', 1);

const file = join(out, 'findings.json');
const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
const of = (o) => all.filter((f) => f.outcome === o);
const broken = of('broken');
const unsure = of('unsure');
const verdict = all.length === 0 ? 'NOT TESTED' : broken.length ? 'BROKEN' : 'HEALTHY';
const seconds = Math.round((Date.now() - began) / 1000);
writeFileSync(
  join(out, 'verdict.json'),
  JSON.stringify(
    {
      verdict,
      seconds,
      checked: all.length,
      broken: broken.map((f) => ({ test: f.test, rule: f.rule, why: f.why.split('\n')[0] })),
      unsure: unsure.map((f) => f.test),
    },
    null,
    1,
  ),
);

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const card = (
  f,
) => `<article><h2>${esc(f.rule)}</h2><p>Level ${f.level}, ${esc(f.area)}. Check: ${esc(f.test)} <code>${esc(f.file)}</code></p>
<h3>What was wrong</h3><pre>${esc(f.why)}</pre><h3>What people did</h3><pre>${esc(f.steps.join('\n'))}</pre>
<div class="screens">${f.screens
  .map((s) => {
    const [n, p] = s.split('|');
    return `<figure><img src="${p}" alt="${esc(n)}"><figcaption>${esc(n)}</figcaption></figure>`;
  })
  .join('')}</div>
<h3>Run it again</h3><pre>node run.mjs --grep "${esc(f.test.slice(0, 60))}"</pre></article>`;
writeFileSync(
  join(out, 'report.html'),
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${verdict}</title>
<style>body{font:16px/1.5 system-ui;max-width:1000px;margin:2rem auto;padding:0 1rem;color:#1b1f1d}h1{font-size:2.2rem}article{border-top:2px solid #b3261e;margin:2rem 0;padding-top:.5rem}article.u{border-color:#8a6100}pre{background:#f3f4f2;padding:.8rem;white-space:pre-wrap;font-size:13px}.screens{display:flex;gap:1rem;flex-wrap:wrap;align-items:flex-start}img{max-height:420px;max-width:100%;border:1px solid #ccc}figure{margin:0}td,th{text-align:left;padding:.3rem .8rem .3rem 0;vertical-align:top;border-bottom:1px solid #ddd}h2{margin:.3rem 0}h3{margin:1rem 0 .2rem;font-size:1rem}</style>
<h1>${verdict}</h1><p>${all.length} checks in ${seconds} s: ${of('kept').length} kept, ${broken.length} broken, ${unsure.length} unsure. A check counts as broken only if it failed twice, in two separate incidents.</p>
${broken.map(card).join('')}
${unsure.length ? `<h2>Unsure: failed once, then passed</h2>${unsure.map(card).join('').replaceAll('<article>', '<article class="u">')}` : ''}
<h2>Everything that was checked</h2><table><tr><th>Level</th><th>Area</th><th>Promise</th><th>Result</th></tr>
${[...all]
  .sort((a, b) => a.level.localeCompare(b.level))
  .map(
    (f) =>
      `<tr><td>${f.level}</td><td>${esc(f.area)}</td><td>${esc(f.rule)}${f.measured.map((m) => `<br><small>${esc(m)}</small>`).join('')}</td><td>${f.outcome}</td></tr>`,
  )
  .join('')}</table></html>`,
);

console.log(`\n${verdict}: ${of('kept').length} of ${all.length} promises kept, ${seconds} s`);
for (const f of broken) console.log(`  BROKEN  ${f.rule}\n          ${f.why.split('\n')[0]}`);
for (const f of unsure) console.log(`  unsure  ${f.test}`);
console.log(`Report: ${join(here, out, 'report.html')}`);
process.exit(verdict === 'HEALTHY' ? 0 : verdict === 'BROKEN' ? 1 : 2);
