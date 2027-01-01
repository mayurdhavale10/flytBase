/**
 * Proves the tester. For each round it secretly switches one deliberate bug on (or none), runs the tester
 * in a separate process that is told nothing, files the tester's verdict, and only then opens the envelope.
 *   node hunt.mjs               every bug once plus 3 healthy rounds, in random order
 *   node hunt.mjs --one         a single random round, for a demo
 *   node hunt.mjs --only a,b    chosen rounds ("none" = healthy)
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const API = process.env.API_URL ?? 'http://localhost:4000';
const BUGS = {
  'join-twice': [1, 'Opening the link twice creates two people'],
  'send-covered': [1, 'On phones the tab bar covers the Send button'],
  'false-sent': [1, 'A message written offline looks sent but is lost'],
  'video-label-only': [2, 'Choosing another drone changes the name but not the picture'],
  'frozen-live': [2, 'A frozen video still says Live'],
  'stale-live': [2, 'Telemetry that stopped arriving still says Live'],
  'drone-offset': [2, 'Drones are drawn up to about 75 m from their true place'],
  'cross-telemetry': [2, 'The battery shown belongs to another drone'],
  'late-marker': [3, 'New places reach other people 8 seconds late'],
  'late-joiner-gap': [3, 'Latecomers miss earlier places and messages'],
  'reconnect-duplicates': [3, 'Messages appear twice after a reconnect'],
  'private-leak': [3, 'Private messages are delivered to everybody'],
  'end-keeps-access': [3, 'Old sessions still work after the incident ends'],
  'record-wrong-person': [3, 'The record credits messages to the wrong person'],
};
const set = async (ids) => {
  const r = await fetch(`${API}/api/lab`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-lab-key': process.env.LAB_KEY ?? 'lab' },
    body: JSON.stringify(ids),
  });
  if (!r.ok)
    throw new Error(
      `Bug lab is off (${r.status}). Start with: docker compose -f docker-compose.yml -f docker-compose.lab.yml up --build -d`,
    );
};

// The tester must work from behaviour alone: none of its files may mention the lab or any bug by name.
const files = (d) =>
  readdirSync(d).flatMap((f) => (statSync(`${d}/${f}`).isDirectory() ? files(`${d}/${f}`) : [`${d}/${f}`]));
for (const f of ['run.mjs', 'playwright.config.ts', ...files('lib'), ...files('tests')]) {
  const text = readFileSync(f, 'utf8');
  const told = ['api/lab', 'lab-key', ...Object.keys(BUGS)].find((w) => text.includes(w));
  if (told) throw new Error(`${f} mentions “${told}”. The tester must not know about the bugs.`);
}

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const arg = (n) => process.argv[process.argv.indexOf(n) + 1];
const rounds = process.argv.includes('--only')
  ? arg('--only').split(',')
  : process.argv.includes('--one')
    ? shuffle([...Object.keys(BUGS), 'none']).slice(0, 1)
    : shuffle([...Object.keys(BUGS), 'none', 'none', 'none']);

const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const dir = `results/hunt-${stamp}`;
mkdirSync(dir, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(LAB|BUG)/.test(k)));
const board = [];
try {
  for (const [i, secret] of rounds.entries()) {
    const nonce = randomUUID();
    const seal = createHash('sha256').update(`${secret}:${nonce}`).digest('hex');
    console.log(`\nRound ${i + 1} of ${rounds.length}. Sealed envelope ${seal.slice(0, 12)}. Testing…`);
    await set(secret === 'none' ? [] : [secret]);
    const out = `${dir}/round-${String(i + 1).padStart(2, '0')}`;
    const r = spawnSync(process.execPath, ['run.mjs'], { env: { ...env, RESULTS_DIR: out }, encoding: 'utf8', maxBuffer: 1e9 });
    writeFileSync(`${out}/log.txt`, r.stdout + r.stderr);
    const v = JSON.parse(readFileSync(`${out}/verdict.json`, 'utf8'));
    console.log(`  Tester says: ${v.verdict} (${v.seconds} s)`);
    for (const b of v.broken) console.log(`    ${b.rule}`);
    const right = v.verdict === (secret === 'none' ? 'HEALTHY' : 'BROKEN');
    console.log(`  Envelope: ${secret === 'none' ? 'no bug' : `${secret}. ${BUGS[secret][1]}`}`);
    board.push({ round: i + 1, secret, seal, nonce, right, ...v });
    writeFileSync(`${dir}/scoreboard.json`, JSON.stringify(board, null, 1));
  }
} finally {
  await set([]);
}
const row = (b) =>
  `| ${b.round} | ${b.secret === 'none' ? 'none' : `L${BUGS[b.secret][0]}: ${BUGS[b.secret][1]}`} | ${b.verdict} | ${b.broken.map((x) => x.rule).join('<br>') || '–'} | ${b.unsure.length} | ${b.seconds} s |`;
const bugs = board.filter((b) => b.secret !== 'none');
const calm = board.filter((b) => b.secret === 'none');
const sum = `${bugs.filter((b) => b.right).length} of ${bugs.length} bugs found, ${calm.filter((b) => !b.right).length} false alarms in ${calm.length} healthy rounds`;
writeFileSync(
  `${dir}/scoreboard.md`,
  `# ${sum}\n\n| Round | What was hidden | Tester said | Broken promises it reported | Unsure | Time |\n|---|---|---|---|---|---|\n${board.map(row).join('\n')}\n`,
);
console.log(`\n${sum}\nScoreboard: tester/${dir}/scoreboard.md`);
