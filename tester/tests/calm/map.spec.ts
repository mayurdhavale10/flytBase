import { touchMap } from '../../lib/map';
import { expect, near, promise, test } from '../../lib/people';
import { world } from '../../lib/truth';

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
