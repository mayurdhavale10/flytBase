/**
 * A page that runs one blind round of the tester and shows what it found.
 *   node demo/show.mjs      then open http://localhost:4020
 * It only starts tester/hunt.mjs and reads its results. The hidden bug stays on the server until you open the envelope.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 4020;
const API = process.env.API_URL ?? 'http://localhost:4000';
const here = fileURLToPath(new URL('.', import.meta.url));
const tester = resolve(here, '../tester');
const results = join(tester, 'results');
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.png': 'image/png' };

/** @type {{ status: 'idle' | 'running' | 'done' | 'failed', [k: string]: unknown }} */
let run = { status: 'idle' };
let secret = null;
let child = null;

const clearBugs = () =>
  fetch(`${API}/api/lab`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-lab-key': process.env.LAB_KEY ?? 'lab' },
    body: '[]',
  }).catch(() => {});

async function start() {
  const h = await fetch(`${API}/api/health`, { signal: AbortSignal.timeout(4000) })
    .then((r) => r.json())
    .catch(() => null);
  if (h?.simulator !== 'connected' || h.video !== 'up')
    return (run = { status: 'failed', why: 'The app is not running. Start Docker, wait a minute and try again.' });
  secret = null;
  run = { status: 'running', startedAt: Date.now(), seal: null };
  const before = new Set(readdirSync(results));
  const p = spawn(process.execPath, ['hunt.mjs', '--one'], { cwd: tester, windowsHide: true });
  child = p;
  let text = '';
  p.stdout.on('data', (d) => {
    text += d;
    run.seal ??= text.match(/Sealed envelope (\w+)/)?.[1] ?? null;
  });
  p.stderr.on('data', (d) => (text += d));
  p.on('error', (e) => (run = { status: 'failed', why: e.message }));
  p.on('exit', () => {
    if (child !== p) return; // stopped by hand
    child = null;
    try {
      const dir = readdirSync(results).find((d) => d.startsWith('hunt-') && !before.has(d));
      const [b] = read(join(results, dir, 'scoreboard.json'));
      const round = `${dir}/round-01`;
      const found = read(join(results, round, 'findings.json')).filter((f) => f.outcome === 'broken');
      const name = text.match(/Envelope: (.+)/)?.[1].replace(/^[\w-]+\. /, '') ?? b.secret;
      secret = { id: b.secret, name, nonce: b.nonce, right: b.right };
      run = {
        status: 'done',
        seal: b.seal,
        verdict: b.verdict,
        seconds: b.seconds,
        checked: b.checked,
        report: `/results/${round}/report.html`,
        found: found.map((f) => ({
          rule: f.rule,
          level: f.level,
          area: f.area,
          why: f.why.split('\n')[0].replace(/^Error: /, ''),
          steps: f.steps,
          screens: f.screens.map((s) => s.split('|')).map(([who, file]) => ({ who, src: `/results/${round}/${file}` })),
        })),
      };
    } catch {
      void clearBugs();
      run = { status: 'failed', why: text.trim().split('\n').slice(-3).join('\n') || 'The tester stopped early.' };
    }
  });
}

/** Ends the round with all its browsers, and leaves the product as it was: no bug, no faults. */
async function stop() {
  const p = child;
  child = null;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true });
  else p.kill();
  await clearBugs();
  await fetch(`${API}/api/control/fault`, { method: 'DELETE' }).catch(() => {});
  run = { status: 'idle' };
}

/** The newest trial that hid every bug once. */
function trial() {
  for (const d of readdirSync(results)
    .filter((x) => x.startsWith('hunt-'))
    .sort()
    .reverse()) {
    const f = join(results, d, 'scoreboard.json');
    const b = existsSync(f) ? read(f) : [];
    if (b.length < 17) continue;
    const names = Object.fromEntries(
      [...readFileSync(join(results, d, 'scoreboard.md'), 'utf8').matchAll(/^\| (\d+) \| (.*?) \|/gm)].map((m) => [
        m[1],
        m[2],
      ]),
    );
    return b.map((r) => ({
      hidden: names[r.round],
      verdict: r.verdict,
      right: r.right,
      healthy: r.secret === 'none',
      seconds: r.seconds,
    }));
  }
  return [];
}

createServer(async (req, res) => {
  const json = (v, code = 200) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
  // Only this page may use it: no other website, and no other machine.
  if (!/^(localhost|127\.0\.0\.1):\d+$/.test(req.headers.host ?? '')) return json({}, 403);
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (req.method === 'POST') {
    if (req.headers['x-show'] !== '1') return json({}, 403);
    if (path === '/start' && run.status !== 'running') await start();
    if (path === '/stop' && child) await stop();
    if (path === '/open' && run.status === 'done') run = { ...run, secret };
    return json(run);
  }
  if (path === '/')
    return createReadStream(join(here, 'show.html')).pipe(res.writeHead(200, { 'content-type': TYPES['.html'] }));
  if (path === '/state') return json({ ...run, now: Date.now() });
  if (path === '/trial') return json(trial());
  const file = resolve(results, `.${path.replace(/^\/results/, '')}`);
  if (path.startsWith('/results/') && file.startsWith(results + sep) && TYPES[extname(file)] && existsSync(file))
    return createReadStream(file).pipe(res.writeHead(200, { 'content-type': TYPES[extname(file)] }));
  json({}, 404);
}).listen(PORT, '127.0.0.1', async () => {
  await clearBugs();
  console.log(`Open http://localhost:${PORT}  (Ctrl+C stops it)`);
});
