import { io } from 'socket.io-client';
import { expect, promise, test } from '../../lib/people';
import { API, knock, world } from '../../lib/truth';

/** Can this session still open the live connection? */
const canListen = (token: string) =>
  new Promise<boolean>((done) => {
    const s = io(`${API}/incident`, { auth: { token, since: 0 }, forceNew: true, reconnection: false });
    const end = (ok: boolean) => (s.disconnect(), done(ok));
    s.on('snapshot', () => end(true));
    s.on('connect_error', () => end(false));
    s.on('disconnect', () => end(false));
    setTimeout(() => end(false), 4000);
  });

test(
  'Ending the incident ends everybody’s access',
  promise({
    level: 3,
    area: 'Security and access',
    rule: 'Once the owner ends it, no screen, link or saved session shows anything live.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    const meera = await scene.join('Meera');
    const saved = (await ravi.session())!;
    await meera.button('Leave').click();
    await expect(meera.page.getByRole('heading', { name: 'You left the incident' })).toBeVisible();
    await asha.open('People');
    await expect(asha.page.getByRole('list', { name: 'People who left' }).getByText(/Meera left at/)).toBeVisible();
    await asha.button('End incident').click();
    await expect(
      ravi.page.getByRole('heading', { name: 'This incident has ended' }),
      'Ravi’s screen must close',
    ).toBeVisible({ timeout: 4000 });
    await test.step('Ravi tries his old session and the old link', async () => {
      expect(await canListen(saved.sessionToken), 'the old session must not open the live connection').toBe(false);
      const auth = { authorization: `Bearer ${saved.sessionToken}`, 'content-type': 'application/sdp' };
      expect(
        (await knock('POST', `/incidents/${saved.incidentId}/whep/drone-1`, auth, 'v=0')).status,
        'the old session must not open video',
      ).toBe(403);
      await meera.page.goto('about:blank');
      await meera.page.goto(scene.link);
      await expect(meera.page.getByRole('alert')).toContainText('has ended');
      await ravi.page.reload();
      await expect(ravi.page.getByRole('heading', { name: 'You are not in an incident' })).toBeVisible();
    });
  },
);

test(
  'Strangers and members of other incidents are kept out',
  promise({
    level: 3,
    area: 'Security and access',
    rule: 'Access is decided by the server, not by what the page shows.',
  }),
  async ({ scene }) => {
    await scene.start();
    const ravi = await scene.join('Ravi');
    await expect(ravi.button('End incident'), 'a helper has no End button').toHaveCount(0);
    const mine = (await ravi.session())!;
    const auth = { authorization: `Bearer ${mine.sessionToken}`, 'content-type': 'application/json' };
    await test.step('Ravi asks the server to end the incident anyway', async () => {
      const s = io(`${API}/incident`, { auth: { token: mine.sessionToken, since: 0 }, forceNew: true });
      const r = await s
        .timeout(5000)
        .emitWithAck('act', { actionId: 'x'.repeat(32), action: { type: 'incident.end' } });
      s.disconnect();
      expect(r).toMatchObject({ ok: false, error: 'owner_only' });
    });
    await test.step('doors that must be locked', async () => {
      const other = '00000000-0000-0000-0000-000000000000';
      expect((await knock('GET', `/incidents/${mine.incidentId}/record`, auth)).status, 'the record, as a helper').toBe(
        401,
      );
      expect((await knock('GET', '/incidents')).status, 'the list of incidents, as a stranger').toBe(401);
      expect((await knock('GET', `/incidents/${other}/media/x`, auth)).status, 'another incident’s photo').toBe(403);
      expect(
        (
          await knock(
            'POST',
            '/join',
            { 'content-type': 'application/json' },
            '{"token":"guess","name":"X","requestId":"1"}',
          )
        ).status,
        'a guessed link',
      ).toBeGreaterThanOrEqual(400);
      expect(await canListen('guess'), 'a guessed session').toBe(false);
    });
    await test.step('a message full of code stays a message', async () => {
      await ravi.say('<img src=x onerror="document.title=\'hacked\'">');
      const asha = scene.people[0];
      await asha.open('Messages');
      await expect(asha.messages().getByText('onerror=')).toBeVisible();
      expect(await asha.page.title()).not.toBe('hacked');
    });
  },
);

test(
  'The record says who did what, in the order it happened',
  promise({
    level: 3,
    area: 'Audit and history',
    rule: 'The closed record matches what each person really did, and cannot be edited.',
  }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi');
    const meera = await scene.join('Meera');
    const did: [string, string][] = [];
    for (const [p, text] of [
      [asha, 'Water is off'],
      [ravi, 'East door is open'],
      [meera, 'Two people hurt'],
      [ravi, 'Ambulance is here'],
    ] as const) {
      await p.say(text);
      await expect(p.messages().getByText(text)).toBeVisible();
      await expect(p.messages().getByText('Not sent yet')).toHaveCount(0);
      did.push([p.name, text]);
    }
    await asha.say('Everybody out', { urgent: true });
    await expect(asha.messages().getByText('Not sent yet')).toHaveCount(0);
    await asha.button('End incident').click();
    await asha.page.getByRole('link', { name: /incidents and records/ }).click();
    await asha.page.getByRole('link', { name: scene.title }).click();
    await expect(asha.page.getByText('nothing has been changed')).toBeVisible();
    const lines = await asha.page.getByRole('list', { name: 'Timeline' }).getByRole('listitem').allInnerTexts();
    expect(lines.join('\n'), 'before he said who he is, he was a guest').toMatch(/Guest 1 connected|Guest 1 joined/);
    expect(
      lines.filter((l) => /Ravi (joined|connected)/.test(l)),
      'nobody has a name before they gave it',
    ).toEqual([]);
    expect(lines.join('\n'), 'an urgent order is marked as urgent').toContain('“Everybody out” (urgent)');
    const said = lines
      .filter((l) => !l.includes('(urgent)'))
      .filter((l) => l.includes(' to everyone: '))
      .map((l) => l.replace(/^[\d:]+\s+/, ''));
    expect(said, 'who said what, in order').toEqual(did.map(([n, t]) => `${n} to everyone: “${t}”`));
    await expect(
      asha.page.getByRole('button', { name: /edit|delete|remove|change/i }),
      'nothing can be edited',
    ).toHaveCount(0);
    await asha.page.getByLabel('Search the timeline').fill('ambulance');
    await expect(asha.page.getByRole('list', { name: 'Timeline' }).getByRole('listitem')).toHaveCount(1);
    for (const m of ['PUT', 'PATCH', 'DELETE'])
      expect(
        (await knock(m, `/incidents/${scene.id}/record`, { 'x-operator-key': 'operator' })).status,
        `${m} on the record`,
      ).toBe(404);
    expect((await world.record(scene.id)).intact).toBe(true);
  },
);
