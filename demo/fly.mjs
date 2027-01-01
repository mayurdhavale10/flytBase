/**
 * For demos only: keeps one drone flying close to its dock, so it does not leave the map.
 * The simulator can only fly straight ahead or come back, so this turns it round after a while.
 * It uses the same control API as the control panel. The incident app itself never controls drones.
 *
 *   node demo/fly.mjs                  Drone 1, up to 250 m out, for 10 minutes
 *   node demo/fly.mjs drone-2 400 5    Drone 2, up to 400 m out, for 5 minutes
 *
 * Stop with Ctrl+C: the drone flies back and lands.
 */
const [id = 'drone-1', far = '250', minutes = '10'] = process.argv.slice(2);
const API = `${process.env.API_URL ?? 'http://localhost:4000'}/api/control`;
const post = (path, body) =>
  fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const order = async (type) => {
  const r = await (await post('/command', { deviceId: id, type })).json();
  console.log(r.ok ? (type === 'takeoff' ? 'Taking off' : 'Coming back') : `Order refused: ${r.error}`);
};
const look = async () => {
  const s = await (await fetch(`${API}/state`)).json();
  if (!s.drones[id]) throw new Error(`There is no ${id}. Try: ${Object.keys(s.drones).join(', ')}`);
  return { ...s.drones[id], running: s.running };
};
const metres = (a, b) =>
  Math.hypot(
    (a.latitude - b.latitude) * 111_195,
    (a.longitude - b.longitude) * 111_195 * Math.cos((a.latitude * Math.PI) / 180),
  );

let stop = false;
process.on('SIGINT', () => (stop = true));
const end = Date.now() + Number(minutes) * 60_000;

let d = await look();
if (d.status !== 'standby') {
  console.log(`${id} is already flying. Press Reset and then Start in the control panel first.`);
  process.exit(1);
}
if (!d.running) await post('/sim', { action: 'start' });
const dock = d;
console.log(`${id} will stay within about ${far} m of its dock. Ctrl+C to stop.`);
for (;;) {
  d = await look();
  const over = stop || Date.now() > end || d.battery < 25;
  if (d.status === 'standby') {
    if (over) break;
    await order('takeoff');
  } else if ((d.status === 'in_flight' || d.status === 'taking_off') && (over || metres(d, dock) >= Number(far))) {
    await order('land');
  }
  await new Promise((r) => setTimeout(r, 1000));
}
console.log('Landed.');
