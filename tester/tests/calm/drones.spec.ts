import { expect, promise, test } from '../../lib/people';
import { newSensor, world } from '../../lib/truth';
import { clipOf, grab, isMoving, recognise } from '../../lib/video';

test(
  'The video belongs to the drone that is named above it',
  promise({
    level: 2,
    area: 'Video',
    rule: 'After choosing another drone, both the name and the picture change to that drone.',
  }),
  async ({ scene }) => {
    await scene.start();
    const ravi = await scene.join('Ravi');
    for (const id of ['drone-1', 'drone-2', 'drone-3']) {
      const name = id.replace('drone-', 'Drone ');
      await test.step(`Ravi looks at ${name}`, async () => {
        await ravi.chooseDrone(name);
        await expect(ravi.page.getByRole('figure', { name: `${name} video` })).toBeVisible();
        await expect(ravi.videoBadge()).toHaveText('Live', { timeout: 20_000 });
        expect(await isMoving(ravi.page), `${name}'s picture must really be moving`).toBe(true);
        // Nine moments vote, because fast movement or a cut in the film can blur any one of them.
        const votes: number[] = [];
        for (let i = 0; i < 9; i++) {
          const p = await grab(ravi.page);
          const r = p && recognise(p);
          if (r && r.distance < r.next * 0.9) votes.push(r.clip);
          await ravi.page.waitForTimeout(250);
        }
        const winner = [1, 2, 3, 4].find((c) => votes.filter((v) => v === c).length >= 5);
        expect(
          winner,
          `pictures shown under the name ${name} must come from camera ${clipOf(id)} (recognised: ${votes.join(', ')})`,
        ).toBe(clipOf(id));
      });
    }
  },
);

test(
  'Battery and height belong to the chosen drone',
  promise({
    level: 2,
    area: 'Telemetry',
    rule: 'Every reading matches what the simulator says about that very drone.',
  }),
  async ({ scene }) => {
    await scene.start();
    const ravi = await scene.join('Ravi');
    const drones = await world.drones();
    expect(
      Math.abs(drones['drone-1'].battery - drones['drone-2'].battery),
      'the drones must differ for this check to mean anything',
    ).toBeGreaterThan(4);
    for (const id of ['drone-1', 'drone-2']) {
      await ravi.chooseDrone(id.replace('drone-', 'Drone '));
      for (const [group, label, key, slack] of [
        ['Battery', 'Battery', 'battery', 1.5],
        ['Position', 'Height above take-off', 'height', 4],
      ] as const)
        await expect
          .poll(
            async () => {
              const shown = await ravi.page
                .getByRole('group', { name: group, exact: true })
                .locator('dl > div')
                .filter({ has: ravi.page.getByText(label, { exact: true }) })
                .locator('dd')
                .innerText();
              return Math.abs(parseFloat(shown) - (await world.drone(id))[key]);
            },
            { message: `${id}: the ${label.toLowerCase()} on screen must match the simulator` },
          )
          .toBeLessThanOrEqual(slack);
    }
  },
);

test(
  'A kind of reading nobody planned for is still shown',
  promise({
    level: 2,
    area: 'API and data',
    rule: 'New sensor data appears by itself, readable, without a new version of the product.',
  }),
  async ({ scene }) => {
    await scene.start();
    const ravi = await scene.join('Ravi');
    await ravi.chooseDrone('Drone 4');
    const ppm = 100 + Math.floor(Math.random() * 800);
    await test.step(`Drone 4 starts reporting gas: ${ppm} ppm`, () =>
      newSensor('drone-4', 'gas_sensor', { carbon_monoxide_ppm: ppm, alarm: true }));
    const g = ravi.page.getByRole('group', { name: 'Gas sensor' });
    await expect(g.getByText(String(ppm), { exact: true })).toBeVisible();
    await expect(g.getByText('Carbon monoxide ppm')).toBeVisible();
  },
);
