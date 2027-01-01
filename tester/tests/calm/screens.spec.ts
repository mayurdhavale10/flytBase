import AxeBuilder from '@axe-core/playwright';
import { expect, promise, test, type Device, type Person, type Tab } from '../../lib/people';

/** Every control in the section must be reachable with a finger: scroll to it, then see what is really on top. */
async function covered(p: Person): Promise<string[]> {
  return p.page.evaluate(() => {
    const bad: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(
      'button, select, textarea, input:not([type=file]), a[href]',
    )) {
      if (el.closest('.incident-map') || !el.checkVisibility({ visibilityProperty: true })) continue;
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!top || !(el.contains(top) || top.contains(el) || top.closest('label')?.contains(el)))
        bad.push(
          `“${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40)}” is behind ${top ? `“${(top.textContent ?? '').trim().slice(0, 30)}”` : 'the edge of the screen'}`,
        );
    }
    return bad;
  });
}

for (const device of ['smallPhone', 'phone', 'sideways', 'tablet', 'laptop'] as Device[])
  test(
    `Every control can be reached on a ${device} screen`,
    promise({
      level: 1,
      area: 'Visual and responsive',
      rule: 'On any screen size nothing covers a control and nothing runs off the side.',
    }),
    async ({ scene }) => {
      await scene.start();
      const ravi = await scene.join('Ravi', device);
      await scene.join('Meera', 'phone');
      for (const tab of ['Summary', 'Drones', 'People', 'Messages', 'History'] as Tab[])
        await test.step(`${tab} on ${device}`, async () => {
          await ravi.open(tab);
          await ravi.page.waitForTimeout(200);
          expect(await covered(ravi), `controls that cannot be tapped in ${tab}`).toEqual([]);
          const wide = await ravi.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          expect(wide, `${tab} must not scroll sideways`).toBeLessThanOrEqual(1);
        });
      await ravi.say('Can you read this?');
      await expect(ravi.messages().getByText('Can you read this?')).toBeVisible();
    },
  );

test(
  'People with poor sight or a keyboard can use every screen',
  promise({ level: 3, area: 'Accessibility', rule: 'No serious WCAG A or AA problem on any screen.' }),
  async ({ scene }) => {
    const asha = await scene.start();
    const ravi = await scene.join('Ravi', 'phone');
    const scan = async (p: Person, where: string) => {
      const r = await new AxeBuilder({ page: p.page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
      const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(
        bad.map((v) => `${v.help}: ${v.nodes[0].target}`),
        where,
      ).toEqual([]);
    };
    for (const tab of ['Summary', 'Drones', 'People', 'Messages', 'History'] as Tab[]) {
      await ravi.open(tab);
      await scan(ravi, `${tab} on a phone`);
    }
    await scan(asha, 'the owner’s laptop screen');
    const meera = await scene.arrive('Meera', 'phone');
    await meera.page.goto(scene.link);
    await expect(meera.page.getByRole('heading', { name: scene.title })).toBeVisible();
    await scan(meera, 'the join page');
    await test.step('Meera joins using only the keyboard', async () => {
      await expect(meera.page.getByLabel('Your name')).toBeFocused();
      await meera.page.keyboard.type('Meera');
      await meera.page.keyboard.press('Enter');
      await expect(meera.button('Leave')).toBeVisible();
    });
  },
);

test(
  'A stranger gets from the link to the live view in three actions',
  promise({
    level: 3,
    area: 'Usability',
    rule: 'Link, name, Join. No account, no install, and on arrival it says what is going on.',
  }),
  async ({ scene }) => {
    await scene.start();
    const ravi = await scene.arrive('Ravi', 'phone');
    const t = Date.now();
    await ravi.page.goto(scene.link);
    await expect(ravi.page.getByLabel('Your name'), 'the name box must be waiting for typing').toBeFocused();
    await ravi.page.keyboard.type('Ravi');
    await ravi.button('Join').click();
    await expect(ravi.page.getByRole('heading', { name: scene.title })).toBeVisible();
    await expect(ravi.page.getByRole('heading', { name: 'Right now' })).toBeVisible();
    await expect(ravi.page.getByText(/Owner:\s*Asha/)).toBeVisible();
    expect(Date.now() - t, 'milliseconds from opening the link to seeing the incident').toBeLessThan(8000);
  },
);
