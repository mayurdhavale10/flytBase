import { expect, promise, test } from '../../lib/people';

test(
  'An urgent order reaches everyone, and the sender can see who has read it',
  promise({ level: 1, area: 'Functional', rule: 'Urgent messages interrupt; receipts count real people.' }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    const meera = await scene.join('Meera', 'tablet');
    await asha.say('Pull back now', { urgent: true });
    for (const p of [ravi, meera])
      await expect(
        p.page.getByRole('alert').getByText('Asha: Pull back now'),
        `${p.name} must be interrupted`,
      ).toBeVisible({ timeout: 3000 });
    await expect(asha.messages().getByText('Received 2 of 2, Seen 0 of 2')).toBeVisible();
    await ravi.button('Got it').click();
    await expect(asha.messages().getByText('Seen 1 of 2')).toBeVisible();
    await expect(ravi.page.getByRole('alert')).toHaveCount(0);
  },
);

test(
  'A private message reaches only the person it is for',
  promise({
    level: 3,
    area: 'Security and access',
    rule: 'Nobody else’s device ever receives it, not even hidden from view.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    const meera = await scene.join('Meera');
    const text = `Ravi only ${Math.random().toString(36).slice(2, 8)}`;
    scene.secrets.push({ text, only: ['Asha', 'Ravi'] });
    await asha.say(text, { to: ['Ravi'] });
    await ravi.open('Messages');
    await expect(ravi.messages().getByText(text)).toBeVisible();
    await meera.open('Messages');
    await asha.say('This one is for all');
    await expect(meera.messages().getByText('This one is for all')).toBeVisible();
    await expect(meera.page.getByText(text), 'Meera must not see it').toHaveCount(0);
    await test.step('Meera reloads the page', async () => {
      await meera.page.reload();
      await meera.open('History');
      await expect(meera.page.getByText(text)).toHaveCount(0);
    });
  },
);

test(
  'A message written in a dead spot says so, and arrives once when signal returns',
  promise({
    level: 3,
    area: 'Network and recovery',
    rule: 'Nothing looks sent until it is, nothing is lost, nothing arrives twice.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    await asha.say('Said before the dead spot');
    await ravi.open('Messages');
    await expect(ravi.messages().getByText('Said before the dead spot')).toHaveCount(1);
    await ravi.loseSignal();
    await expect(ravi.page.getByText('You are disconnected.'), 'Ravi must be told within 12 seconds').toBeVisible({
      timeout: 12_000,
    });
    await ravi.say('I am at the east gate');
    await expect(
      ravi
        .messages()
        .getByRole('listitem')
        .filter({ hasText: 'I am at the east gate' })
        .getByText(/Not sent yet/),
      'the message must be marked as not sent while there is no signal',
    ).toBeVisible();
    await asha.say('Said while Ravi was away');
    await ravi.open('Drones');
    await expect(ravi.videoBadge(), 'nothing may be called live without a connection').not.toHaveText('Live');
    await expect(ravi.badge('Battery')).toContainText('Disconnected');
    await ravi.regainSignal();
    await expect(asha.messages().getByText('I am at the east gate'), 'it must reach Asha').toHaveCount(1, {
      timeout: 15_000,
    });
    await ravi.open('Messages');
    await ravi.page.waitForTimeout(1000);
    for (const text of ['Said before the dead spot', 'Said while Ravi was away', 'I am at the east gate'])
      for (const p of [ravi, asha])
        await expect(p.messages().getByText(text), `${p.name} must have “${text}” exactly once`).toHaveCount(1);
  },
);

test(
  'A photo taken on a phone is seen by the others',
  promise({
    level: 1,
    area: 'Functional',
    rule: 'A shared photo opens for everybody in the incident and for nobody else.',
  }),
  async ({ scene }) => {
    const { knock } = await import('../../lib/truth');
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    await ravi.open('Messages');
    await ravi.page
      .locator('input[type=file]')
      .setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: await ravi.page.screenshot() });
    await asha.open('Messages');
    const img = asha.page.getByRole('img', { name: 'Shared photo' });
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(100);
    const { events } = await (await import('../../lib/truth')).world.record(scene.id);
    const media = events.find((e) => e.type === 'photo.shared')!.data.mediaId;
    expect((await knock('GET', `/incidents/${scene.id}/media/${media}`)).status, 'a stranger with the address').toBe(
      403,
    );
  },
);

test(
  'A page the browser put to sleep catches up by itself when it is opened again',
  promise({
    level: 3,
    area: 'Network and recovery',
    rule: 'Others see that the person is gone; on return the page reconnects within 10 seconds and shows what was missed.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    await ravi.open('Messages');
    const chrome = await ravi.ctx.newCDPSession(ravi.page);
    await test.step('Ravi’s browser suspends the page, as it can with one left in the background', async () => {
      // Chrome's own "frozen" command leaves the timers of a visible page running, so stop its script instead.
      await chrome.send('Debugger.enable');
      await chrome.send('Debugger.pause');
      await asha.open('People');
      await expect(
        asha.page.getByRole('list', { name: 'People in the incident' }).getByText(/Lost connection/),
        'Asha must see that Ravi is gone',
      ).toBeVisible({ timeout: 20_000 });
      await asha.say('Roof is coming down');
    });
    await chrome.send('Debugger.disable');
    await expect(ravi.messages().getByText('Roof is coming down')).toHaveCount(1, { timeout: 10_000 });
    await expect(ravi.page.getByText('You are disconnected.')).toHaveCount(0);
  },
);
