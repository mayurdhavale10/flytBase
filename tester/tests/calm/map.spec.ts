import { touchMap } from '../../lib/map';
import { expect, near, promise, test } from '../../lib/people';
import { world, type Geo } from '../../lib/truth';

test(
  'A marked place appears for everyone, quickly, on the exact spot that was touched',
  promise({
    level: 2,
    area: 'Map and location',
    rule: 'Within 3 seconds everybody sees the same place, within 8 m of the spot that was touched.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    const spot = await ravi.mark('Gas cylinder', () => touchMap(ravi.page, 0.3, 0.7));
    const pin = asha.page.getByRole('button', { name: 'Hazard: Gas cylinder' });
    await expect(pin, 'Asha must see it within 3 seconds').toBeAttached({ timeout: 3000 });
    const key = (await pin.getAttribute('data-marker'))!;
    await asha.expectPin(key, () => spot, 8, 'the gas cylinder');
    await ravi.expectPin(key, () => spot, 8, 'the gas cylinder');

    await test.step('Asha draws an area, then changes its boundary', async () => {
      await asha.button('Mark an area').click();
      for (const [x, y] of [
        [0.5, 0.2],
        [0.75, 0.2],
        [0.75, 0.6],
      ])
        await touchMap(asha.page, x, y);
      await asha.page.getByLabel('What is it?').fill('North closed');
      await asha.button('Add for everyone').click();
      const area = ravi.page.locator('path[data-area]');
      await expect(area).toHaveCount(1, { timeout: 3000 });
      const before = await area.getAttribute('d');
      await asha.open('Summary');
      await asha.button('Change boundary').click();
      for (const [x, y] of [
        [0.5, 0.15],
        [0.8, 0.15],
        [0.8, 0.7],
        [0.5, 0.7],
      ])
        await touchMap(asha.page, x, y);
      await asha.button('Save change').click();
      await expect(area, 'Ravi must see the new boundary').not.toHaveAttribute('d', before!, { timeout: 3000 });
      await expect(area, 'and only the new one').toHaveCount(1);
    });
  },
);

test(
  'Drones are drawn where the simulator says they are',
  promise({
    level: 2,
    area: 'Map and location',
    rule: 'A parked drone is within 8 m of its true position, a flying one within 30 m.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    for (const id of ['drone-2', 'drone-3', 'drone-1']) {
      const flying = (await world.drone(id)).status !== 'standby';
      await asha.chooseDrone(id.replace('drone-', 'Drone '));
      await expect(async () => {
        await asha.button('Show on map').click();
        await asha.settle();
        await asha.expectPin(`drone:${id}`, () => world.drone(id), flying ? 30 : 8, id);
      }).toPass({ timeout: 20_000 });
    }
  },
);

test(
  'People are drawn where they are, and move when they move',
  promise({
    level: 2,
    area: 'Map and location',
    rule: 'Everybody sees a walking person move, within 5 seconds and 10 m.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const site = await world.drone('drone-2');
    const ravi = await scene.join('Ravi', 'phone', { at: near(site, 60, 40) });
    const key = `person:${(await ravi.session())!.participantId}`;
    await asha.open('People');
    await asha.page
      .getByRole('list', { name: 'People in the incident' })
      .getByRole('button', { name: 'Show on map' })
      .first()
      .click();
    await asha.settle();
    await asha.expectPin(key, () => near(site, 60, 40), 10, 'Ravi');
    await test.step('Ravi walks 90 m', () => ravi.ctx.setGeolocation(near(site, -20, 0)));
    await asha.expectPin(key, () => near(site, -20, 0), 10, 'Ravi after walking');
    await expect(asha.pin(key)).toHaveAttribute('aria-label', 'Ravi, Live');
  },
);

test(
  'When two people change things at the same moment, everyone ends with the same picture',
  promise({ level: 3, area: 'Real-time and multi-user', rule: 'After edits that collide, all screens agree.' }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi', 'tablet');
    const meera = await scene.join('Meera');
    await ravi.mark('Water point', () => touchMap(ravi.page, 0.6, 0.35));
    const pin = asha.page.getByRole('button', { name: 'Hazard: Water point' });
    await expect(pin).toBeAttached();
    const key = (await pin.getAttribute('data-marker'))!;
    const moves = [];
    for (const [p, x] of [
      [asha, 0.6],
      [ravi, 0.8],
    ] as const) {
      await p.open('Summary');
      await p.page
        .getByRole('list', { name: 'Marked places' })
        .getByRole('button', { name: 'Move', exact: true })
        .click();
      await p.settle();
      moves.push(await touchMap(p.page, x, 0.6));
    }
    await test.step('Asha and Ravi save different positions at the same moment', () =>
      Promise.all([asha.button('Save change').click(), ravi.button('Save change').click()]));
    await asha.page.waitForTimeout(1500);
    const written = async (p: typeof asha) => {
      await p.open('Summary');
      return (await p.page.getByRole('list', { name: 'Marked places' }).innerText()).match(
        /-?\d+\.\d{5}, -?\d+\.\d{5}/,
      )?.[0];
    };
    const all = [await written(asha), await written(ravi), await written(meera)];
    expect(new Set(all).size, `the position shown to Asha, Ravi and Meera: ${all.join(' | ')}`).toBe(1);
    await asha.expectPin(
      key,
      () => {
        const [a, b] = all[0]!.split(', ').map(Number);
        return { latitude: a, longitude: b };
      },
      8,
      'the water point',
    );
    expect(moves.length).toBe(2);
  },
);

test(
  'When the incident moves, everyone sees where it is now and where it was',
  promise({
    level: 2,
    area: 'Map and location',
    rule: 'The new place shows within 3 seconds, and the old one stays marked with the time it ended.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi', 'tablet');
    const places = [(await world.record(scene.id)).events[0].data.location as Geo];
    for (const [x, y] of [
      [0.7, 0.35],
      [0.3, 0.6],
    ]) {
      await test.step('Asha moves the incident', async () => {
        await asha.button('Move incident').click();
        await asha.settle();
        places.push(await touchMap(asha.page, x, y));
        await expect(ravi.pin(`incident-was:${places.length - 2}`), 'the old place must stay on the map').toBeVisible({
          timeout: 3000,
        });
      });
    }
    const meera = await scene.join('Meera', 'laptop');
    for (const p of [asha, ravi, meera]) {
      await p.settle();
      await p.expectPin('incident', () => places[2], 8, 'the incident');
      await p.expectPin('incident-was:0', () => places[0], 8, 'its first place');
      await p.expectPin('incident-was:1', () => places[1], 8, 'its second place');
      await expect(p.page.locator('[data-area="incident-path"]'), 'a line joins them').toBeAttached();
    }
  },
);

test(
  'Marking a place works with a shaky hand, and the page says what is missing',
  promise({
    level: 3,
    area: 'Usability',
    rule: 'A tap that slips a little still counts, and the page says what is still missing.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const map = (await asha.page.locator('.incident-map-canvas').boundingBox())!;
    const shakyTap = async (x: number, y: number) => {
      const [px, py] = [map.x + map.width * x, map.y + map.height * y];
      await asha.page.mouse.move(px, py);
      await asha.page.mouse.down();
      await asha.page.mouse.move(px + 7, py + 5, { steps: 3 });
      await asha.page.mouse.up();
    };
    await asha.button('Mark a place').click();
    await asha.page.getByLabel('What is it?').fill('Gas cylinder');
    await expect(asha.page.getByText('Tap the spot here')).toBeVisible();
    await expect(asha.button('Add for everyone'), 'no button before it can work').toHaveCount(0);
    await shakyTap(0.6, 0.5);
    await asha.button('Add for everyone').click();
    await expect(asha.page.getByRole('button', { name: 'Hazard: Gas cylinder' })).toBeVisible();

    await asha.button('Mark an area').click();
    await asha.page.getByLabel('What is it?').fill('North side closed');
    for (const [i, text] of ['Tap 3 more corners', 'Tap 2 more corners', 'Tap 1 more corner'].entries()) {
      await expect(asha.page.getByText(text, { exact: true })).toBeVisible();
      await shakyTap([0.55, 0.7, 0.62][i], [0.6, 0.6, 0.8][i]);
    }
    await asha.button('Add for everyone').click();
    await expect(asha.page.getByRole('button', { name: 'No-go area: North side closed' })).toBeVisible();
  },
);

test(
  'A wrong name or type can be corrected, and the history keeps both',
  promise({
    level: 2,
    area: 'Map and location',
    rule: 'The person who marked it, or the owner, can put it right for everyone; the mistake stays in the history.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi', 'tablet');
    const where = await asha.mark('Gas clyinder', () => touchMap(asha.page, 0.7, 0.4));
    const list = (p: typeof asha) => p.page.getByRole('list', { name: 'Marked places' });
    await expect(list(ravi).getByText('Gas clyinder')).toBeVisible();
    await expect(ravi.button('Edit'), 'Ravi did not make it, so he cannot change it').toHaveCount(0);
    await asha.open('Summary');
    await asha.button('Edit').click();
    await asha.page.getByLabel('What is it?').fill('Gas cylinder');
    await asha.page.getByLabel('Type').selectOption({ label: 'No-go area' });
    await asha.button('Save for everyone').click();
    await expect(ravi.page.getByRole('button', { name: 'No-go area: Gas cylinder' })).toBeVisible();
    await expect(list(ravi).getByText('Gas clyinder')).toHaveCount(0);
    const { placeId } = (await world.record(scene.id)).events.find((e) => e.type === 'place.added')!.data;
    await ravi.expectPin(`place:${placeId}`, () => where, 8, 'the corrected place');
    await ravi.open('History');
    const history = ravi.page.getByRole('region', { name: 'What happened' });
    await expect(history.getByText(/marked hazard “Gas clyinder”/)).toBeVisible();
    await expect(history.getByText(/corrected a marked place to no-go area “Gas cylinder”/)).toBeVisible();
  },
);

test(
  'The phone stays awake, and says so when the others could not see its position',
  promise({
    level: 3,
    area: 'Map and location',
    rule: 'The screen does not go dark by itself, and a gap in the shared position is never hidden from its owner.',
  }),
  async ({ scene }) => {
    await scene.start();
    const site = (await world.record(scene.id)).events[0].data.location as Geo;
    const ravi = await scene.arrive('Ravi', 'phone', site);
    await ravi.page.addInitScript(() => {
      const w = window as unknown as { awake: number };
      w.awake = 0;
      const real = navigator.wakeLock.request.bind(navigator.wakeLock);
      navigator.wakeLock.request = (t) => {
        w.awake++;
        return real(t);
      };
    });
    await ravi.page.goto(scene.link);
    await ravi.button('Say who you are').click();
    await ravi.button('Fire').click();
    await expect
      .poll(() => ravi.page.evaluate(() => (window as unknown as { awake: number }).awake))
      .toBeGreaterThan(0);
    await expect(ravi.pin(`person:${(await ravi.session())!.participantId}`)).toBeVisible();
    await test.step('his position stops for 12 seconds, as in a hidden page', async () => {
      await ravi.ctx.setGeolocation(null);
      await ravi.page.waitForTimeout(12_000);
      await ravi.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    });
    await expect(ravi.page.getByText(/the others saw no new position from you for 00:00:1\d/)).toBeVisible();
  },
);
