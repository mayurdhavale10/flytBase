import { io, type Socket } from 'socket.io-client';
import { expect, promise, test } from '../../lib/people';
import { API, knock, world } from '../../lib/truth';
import { isMoving } from '../../lib/video';

test.beforeEach(async () => void (await world.calm()));
test.afterEach(async () => void (await world.calm()));

test(
  'Old or late drone data is never called live',
  promise({
    level: 2,
    area: 'Telemetry',
    rule: 'Live, Delayed, Stale and Disconnected each appear when they are true, and Live returns afterwards.',
  }),
  async ({ scene }) => {
    await scene.start();
    const ravi = await scene.join('Ravi');
    await ravi.chooseDrone('Drone 1');
    const badge = ravi.badge('Position');
    await expect(badge).toHaveText('Live');
    await test.step('updates arrive 1.5 s late', async () => {
      await world.fault('socket-delay', { value: 1500 });
      await expect(badge).toContainText('Delayed');
      await world.calm();
      await expect(badge).toHaveText('Live');
    });
    await test.step('updates stop arriving', async () => {
      await world.fault('socket-drop', { value: 100 });
      await expect(badge, 'after 5 s without news it must say Stale').toContainText('Stale', { timeout: 9000 });
      await expect(ravi.pin('drone:drone-1')).toHaveAttribute('aria-label', 'Drone 1, Stale');
      await world.calm();
      await expect(badge).toHaveText('Live');
    });
    await test.step('the simulator goes away', async () => {
      await world.fault('sim-offline', { seconds: 4 });
      await expect(badge).toContainText('Disconnected');
      await expect(ravi.page.getByText('Drone data is disconnected.')).toBeVisible();
      await expect(badge).toHaveText('Live', { timeout: 15_000 });
    });
  },
);

test(
  'A frozen video is not called live',
  promise({
    level: 2,
    area: 'Video',
    rule: 'When the picture has stood still for 5 s the page says so, and recovers by itself.',
  }),
  async ({ scene }) => {
    await scene.start();
    const ravi = await scene.join('Ravi');
    await ravi.chooseDrone('Drone 1');
    await expect(ravi.videoBadge()).toHaveText('Live', { timeout: 20_000 });
    await test.step('Drone 1’s camera freezes', () =>
      world.fault('video-freeze', { deviceId: 'drone-1', seconds: 20 }));
    await expect
      .poll(() => isMoving(ravi.page, 800), { message: 'the picture must really stop for this check to mean anything' })
      .toBe(false);
    await expect(ravi.videoBadge(), 'the picture has stopped, so it must not say Live').not.toHaveText('Live', {
      timeout: 6500,
    });
    await world.calm();
    await expect(ravi.videoBadge()).toHaveText('Live', { timeout: 25_000 });
    expect(await isMoving(ravi.page)).toBe(true);
  },
);

test(
  'Everybody is thrown off at once and comes back without loss or repeats',
  promise({
    level: 3,
    area: 'Network and recovery',
    rule: 'After a server hiccup all screens recover by themselves and agree.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    await ravi.say('Before the hiccup');
    await expect(ravi.messages().getByText('Before the hiccup')).toHaveCount(1);
    await world.fault('socket-refuse', { seconds: 5 });
    await world.fault('socket-kick');
    await expect(ravi.page.getByText('You are disconnected.')).toBeVisible();
    await ravi.say('During the hiccup');
    await asha.open('Messages');
    await expect(asha.messages().getByText('During the hiccup')).toHaveCount(1, { timeout: 15_000 });
    for (const p of [asha, ravi]) {
      await expect(p.page.getByText('You are disconnected.')).toHaveCount(0);
      for (const t of ['Before the hiccup', 'During the hiccup'])
        await expect(p.messages().getByText(t), `${p.name} must have “${t}” exactly once`).toHaveCount(1);
    }
  },
);

test(
  'A drone launched during the incident can be added, and a removed one is not called live',
  promise({ level: 2, area: 'API and data', rule: 'The set of drones is not fixed at the start.' }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    const before = Object.keys(await world.drones());
    await world.addDrone();
    const id = Object.keys(await world.drones()).find((d) => !before.includes(d))!;
    const name = id.replace('drone-', 'Drone ');
    try {
      await asha.open('Drones');
      await asha.page.getByRole('button', { name: `Add ${name} to this incident` }).click({ timeout: 12_000 });
      await ravi.chooseDrone(name);
      await expect(ravi.badge('Position')).toHaveText('Live');
      await expect(ravi.page.getByRole('button', { name: /^Add Drone/ }), 'only the owner may add drones').toHaveCount(
        0,
      );
    } finally {
      await world.removeDrone(id);
    }
    await expect(ravi.badge('Position')).toContainText('Unavailable');
  },
);

test(
  'Twenty-five people at once do not slow it down',
  promise({
    level: 3,
    area: 'Performance',
    rule: 'With 25 people connected, a message shows on another screen within 1 second for 19 out of 20.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    const token = scene.link.split('#')[1];
    const crowd: Socket[] = [];
    await test.step('23 more people join and move about', async () => {
      for (let i = 0; i < 23; i++) {
        const r = await knock(
          'POST',
          '/join',
          { 'content-type': 'application/json' },
          JSON.stringify({ token, name: `Helper ${i}`, requestId: `helper-${i}-${scene.id}` }),
        );
        const s = io(`${API}/incident`, {
          auth: { token: JSON.parse(r.text).sessionToken, since: 0 },
          forceNew: true,
          transports: ['websocket'],
        });
        crowd.push(s);
      }
    });
    const walking = setInterval(
      () =>
        crowd.forEach((s, i) =>
          s.emit('position', {
            location: { latitude: 18.5613 + i / 1e4, longitude: 73.697 + Math.random() / 1e3 },
            accuracy: 5,
          }),
        ),
      1000,
    );
    try {
      await asha.open('People');
      await expect(asha.page.getByRole('heading', { name: '25 in the incident' })).toBeVisible();
      await ravi.open('Messages');
      const times: number[] = [];
      for (let i = 0; i < 20; i++) {
        const text = `Load ${i}.`;
        const t = Date.now();
        crowd[i].emit('act', {
          actionId: `load-${i}-${scene.id}`.padEnd(32, '0'),
          action: { type: 'message.send', text, to: 'all' },
        });
        await ravi.page.waitForFunction((t) => document.querySelector('.feed')?.textContent?.includes(t), text, {
          polling: 20,
        });
        times.push(Date.now() - t);
      }
      times.sort((a, b) => a - b);
      test.info().annotations.push({
        type: 'measured',
        description: `message to screen with 25 people: median ${times[10]} ms, 95% within ${times[18]} ms`,
      });
      expect(times[18], 'milliseconds until 95% of messages were on the other screen').toBeLessThan(1000);
    } finally {
      clearInterval(walking);
      crowd.forEach((s) => s.disconnect());
    }
  },
);

const MINUTES = Number(process.env.SOAK_MINUTES ?? 0.4);
test(
  `The page stays healthy during a long incident`,
  promise({
    level: 3,
    area: 'Long-running',
    rule: 'Memory and page size stop growing; the view is still live at the end.',
  }),
  async ({ scene }) => {
    test.setTimeout((MINUTES + 2) * 60_000);
    await scene.start();
    const ravi = await scene.join('Ravi');
    await ravi.chooseDrone('Drone 1');
    const cdp = await ravi.ctx.newCDPSession(ravi.page);
    const size = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      const { usedSize } = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number };
      return { mb: usedSize / 1e6, nodes: await ravi.page.evaluate(() => document.querySelectorAll('*').length) };
    };
    await ravi.page.waitForTimeout(MINUTES * 15_000);
    const a = await size();
    await ravi.page.waitForTimeout(MINUTES * 45_000);
    const b = await size();
    test.info().annotations.push({
      type: 'measured',
      description: `${MINUTES} min: memory ${a.mb.toFixed(1)} to ${b.mb.toFixed(1)} MB, page parts ${a.nodes} to ${b.nodes}`,
    });
    expect(b.mb - a.mb, 'memory growth in MB').toBeLessThan(15);
    expect(b.nodes - a.nodes, 'growth in page parts').toBeLessThan(300);
    await expect(ravi.badge('Position')).toHaveText('Live');
  },
);
