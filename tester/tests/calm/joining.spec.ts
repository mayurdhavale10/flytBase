import { expect, promise, test } from '../../lib/people';

test(
  'Opening the link twice makes one person, not two',
  promise({
    level: 1,
    area: 'End-to-end',
    rule: 'One person is shown once, to everybody, however often they open the link.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi', 'phone', { role: 'Fire', twice: true });
    await ravi.page.waitForTimeout(800);
    for (const p of [asha, ravi]) {
      await p.open('People');
      await expect(
        p.page.getByRole('list', { name: 'People in the incident' }).getByText('Ravi', { exact: true }),
        `${p.name} must see exactly one Ravi`,
      ).toHaveCount(1);
      await expect(p.page.getByRole('heading', { name: '2 in the incident' })).toBeVisible();
    }
  },
);

test(
  'Reloading, or closing the tab and opening the link again, keeps you the same person',
  promise({
    level: 3,
    area: 'State and persistence',
    rule: 'Coming back never makes a second you and never loses your place.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    await ravi.say('Before the reload');
    await expect(ravi.messages().getByText('Before the reload')).toHaveCount(1);
    await ravi.page.reload();
    await expect(ravi.button('Leave')).toBeVisible();
    await ravi.open('Messages');
    await expect(ravi.messages().getByText('Before the reload')).toHaveCount(1);

    await test.step('Ravi closes the tab and opens the link again', async () => {
      const tab = await ravi.ctx.newPage();
      await ravi.page.close();
      await tab.goto(scene.link);
      await expect(tab.getByRole('button', { name: 'Leave' })).toBeVisible();
    });
    await asha.open('People');
    await expect(asha.page.getByRole('heading', { name: '2 in the incident' })).toBeVisible();
    await expect(
      asha.page.getByRole('list', { name: 'People in the incident' }).getByText('Ravi', { exact: true }),
      'and he is still called Ravi',
    ).toHaveCount(1);
  },
);

test(
  'Somebody who joins late sees what they missed',
  promise({
    level: 3,
    area: 'Real-time and multi-user',
    rule: 'A latecomer sees the same places, orders and history as the people already there.',
  }),
  async ({ scene }) => {
    const { touchMap } = await import('../../lib/map');
    const asha = await scene.start();
    const ravi = await scene.join('Ravi', 'phone', { role: 'Fire' });
    await asha.mark('Gas cylinder', () => touchMap(asha.page, 0.7, 0.4));
    await asha.say('Nobody enters the north side', { urgent: true });
    await ravi.say('Hose is on the east wall');
    await expect(asha.messages().getByText('Hose is on the east wall')).toBeVisible();
    const meera = await scene.arrive('Meera', 'tablet');
    await test.step('Meera opens the link and only watches', async () => {
      await meera.page.goto(scene.link);
      await expect(meera.button('Leave')).toBeVisible();
    });
    await expect(
      meera.page.getByRole('list', { name: 'Marked places' }).getByText('Gas cylinder'),
      'the hazard marked before Meera joined must be in her list',
    ).toBeVisible();
    await expect(meera.page.getByRole('button', { name: 'Hazard: Gas cylinder' }), 'and on her map').toBeAttached();
    await expect(
      meera.page.getByRole('alert').getByText('Nobody enters the north side'),
      'a standing order interrupts a latecomer too',
    ).toBeVisible();
    await meera.button('Got it').click();
    await meera.open('Messages');
    await expect(meera.messages().getByText('Nobody enters the north side'), 'the standing order').toHaveCount(1);
    await expect(meera.messages().getByText('Hose is on the east wall')).toHaveCount(1);
    await meera.open('History');
    await expect(
      meera.page.getByRole('region', { name: 'What happened' }).getByText(/marked hazard “Gas cylinder”/),
    ).toBeVisible();
  },
);

test(
  'Two people can share one browser without becoming one person',
  promise({
    level: 3,
    area: 'State and persistence',
    rule: 'The app says who this device was, and lets somebody else join as themselves.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi', 'tablet', { role: 'Fire' });
    const tab = await ravi.ctx.newPage();
    await tab.goto(scene.link);
    await expect(tab.getByText('Welcome back. You are Ravi')).toBeVisible();
    await tab.getByRole('button', { name: 'I am somebody else' }).click();
    await expect(tab.getByText(/You are watching as Guest/)).toBeVisible();
    await tab.getByRole('button', { name: 'Say who you are' }).click();
    await tab.getByLabel(/Share my location/).uncheck();
    await tab.getByRole('button', { name: 'Police', exact: true }).click();
    await expect(tab.getByText('You are Police 1', { exact: true }), 'each window says whose it is').toBeVisible();
    await expect(ravi.page.getByText('You are Ravi, Fire', { exact: true })).toBeVisible();
    expect(await tab.title(), 'and so does its tab').toContain('Police 1');
    await asha.open('People');
    const people = asha.page.getByRole('list', { name: 'People in the incident' });
    await expect(people.getByText('Ravi', { exact: true })).toHaveCount(1);
    await expect(people.getByText('Police 1', { exact: true })).toHaveCount(1);
    await ravi.say('Still Ravi here');
    await asha.open('Messages');
    await expect(asha.messages().getByRole('listitem').filter({ hasText: 'Still Ravi here' })).toContainText('Ravi');
  },
);
