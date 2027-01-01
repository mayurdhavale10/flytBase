/** People who use the product through its screens, and a diary of what each one did. */
import {
  expect,
  test as base,
  type Browser,
  type BrowserContext,
  type Page,
  type WebSocketRoute,
} from '@playwright/test';
import { OPERATOR, metres, type Geo } from './truth';
import { pinPosition } from './map';

export const DEVICES = {
  laptop: { viewport: { width: 1366, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  smallPhone: { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  sideways: { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  tablet: { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true },
} as const;
export type Device = keyof typeof DEVICES;
export type Tab = 'Summary' | 'Drones' | 'People' | 'Messages' | 'History';

export class Person {
  /** Everything the server sent to this person's device, to check for things they should never get. */
  received = '';
  problems: string[] = [];
  offline = false;
  private sockets = new Set<WebSocketRoute>();

  constructor(
    readonly name: string,
    readonly ctx: BrowserContext,
    readonly page: Page,
  ) {}

  async setUp(): Promise<void> {
    this.page.on('pageerror', (e) => this.problems.push(e.message));
    this.page.on('dialog', (d) => void d.accept());
    this.page.on('response', (r) => {
      if (/\/socket\.io\/.*transport=polling/.test(r.url()))
        r.text().then(
          (t) => (this.received += t),
          () => undefined,
        );
    });
    // Stand between the page and the server, so one person's signal can be cut without touching anyone else.
    await this.page.routeWebSocket(/\/socket\.io\//, (ws) => {
      if (this.offline) return void ws.close();
      const server = ws.connectToServer();
      this.sockets.add(ws);
      ws.onMessage((m) => this.offline || server.send(m));
      server.onMessage((m) => {
        if (this.offline) return;
        this.received += m.toString();
        ws.send(m);
      });
    });
  }

  /** Walks into a dead spot: nothing gets in or out, and nobody tells the page. */
  async loseSignal(): Promise<void> {
    await base.step(`${this.name} loses signal`, async () => {
      this.offline = true;
      await this.ctx.setOffline(true);
    });
  }
  async regainSignal(): Promise<void> {
    await base.step(`${this.name} gets signal back`, async () => {
      for (const s of this.sockets) await s.close().catch(() => undefined);
      this.sockets.clear();
      this.offline = false;
      await this.ctx.setOffline(false);
    });
  }

  button = (name: string | RegExp) =>
    this.page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
  pin = (key: string) => this.page.locator(`[data-marker="${key}"]`);
  messages = () => this.page.getByRole('list', { name: 'Message list' });
  badge = (group: string) => this.page.getByRole('group', { name: group, exact: true }).locator('.fresh');
  videoBadge = () => this.page.locator('figure.video .fresh');

  async open(tab: Tab): Promise<void> {
    await this.page
      .getByRole('navigation', { name: 'Sections' })
      .getByRole('button', { name: new RegExp(`^${tab}`) })
      .click();
  }
  async chooseDrone(name: string): Promise<void> {
    await this.open('Drones');
    await this.page.getByRole('group', { name: 'Choose a drone' }).getByRole('button', { name, exact: true }).click();
  }
  async say(text: string, o: { to?: string[]; urgent?: boolean } = {}): Promise<void> {
    await base.step(
      `${this.name} ${o.to ? `tells only ${o.to.join(', ')}` : 'tells everyone'}: “${text}”${o.urgent ? ' (urgent)' : ''}`,
      async () => {
        await this.open('Messages');
        for (const n of o.to ?? [])
          await this.page.getByRole('group', { name: 'Send to' }).getByRole('button', { name: n, exact: true }).click();
        await this.page.getByLabel('Message', { exact: true }).fill(text);
        if (o.urgent) await this.page.getByLabel('Urgent', { exact: true }).check();
        await this.button('Send').click();
      },
    );
  }
  /** Marks a place by touching the map, and returns the real spot that was touched. */
  async mark(label: string, touch: () => Promise<Geo>, type = 'Hazard'): Promise<Geo> {
    return base.step(`${this.name} marks “${label}” on the map`, async () => {
      await this.button('Mark a place').click();
      await this.settle();
      const where = await touch();
      await this.page.getByLabel('Type').selectOption({ label: type });
      await this.page.getByLabel('What is it?').fill(label);
      await this.button('Add for everyone').click();
      return where;
    });
  }
  /** Waits until the map has stopped moving or resizing. */
  async settle(): Promise<void> {
    const shape = () =>
      this.page.evaluate(() => {
        const r = (s: string) => JSON.stringify(document.querySelector(s)?.getBoundingClientRect());
        return r('.incident-map-canvas') + r('img.leaflet-tile') + r('[data-marker="incident"]');
      });
    let before = await shape();
    for (let i = 0; i < 20; i++) {
      await this.page.waitForTimeout(150);
      const now = await shape();
      if (now === before) return;
      before = now;
    }
  }
  /** Checks that a pin is drawn on the right spot on Earth, going by the map picture underneath it. */
  async expectPin(key: string, where: () => Geo | Promise<Geo>, within: number, what: string): Promise<void> {
    await base.step(`${this.name}'s map shows ${what} in the right place`, async () => {
      let seen = 'nothing on the map';
      await expect
        .poll(
          async () => {
            const p = await pinPosition(this.page, key);
            if (!p) return Infinity;
            const d = metres(p, await where());
            seen = `${d.toFixed(0)} m away from the true position`;
            return d;
          },
          { message: `${what} must be within ${within} m of where it really is`, timeout: 8000 },
        )
        .toBeLessThanOrEqual(within)
        .catch((e: Error) => {
          e.message = `${what} is drawn in the wrong place on ${this.name}'s map: ${seen}.\n${e.message}`;
          throw e;
        });
    });
  }
  session = () =>
    this.page.evaluate(
      () =>
        JSON.parse(sessionStorage.getItem('incident-session') ?? 'null') as {
          incidentId: string;
          participantId: string;
          sessionToken: string;
          joinToken: string;
        } | null,
    );
}

export class Scene {
  people: Person[] = [];
  link = '';
  id = '';
  title = `Fire ${Math.random().toString(36).slice(2, 7)}`;
  /** Texts that only the named people may ever receive. */
  secrets: { text: string; only: string[] }[] = [];

  constructor(private readonly browser: Browser) {}

  async arrive(name: string, device: Device, at?: Geo): Promise<Person> {
    const ctx = await this.browser.newContext({
      ...DEVICES[device],
      ...(at ? { geolocation: at, permissions: ['geolocation'] } : {}),
    });
    const p = new Person(name, ctx, await ctx.newPage());
    await p.setUp();
    this.people.push(p);
    return p;
  }

  async start(name = 'Asha', device: Device = 'laptop'): Promise<Person> {
    return base.step(`${name} starts the incident “${this.title}” on a ${device}`, async () => {
      const p = await this.arrive(name, device);
      await p.page.goto('/incidents');
      await p.page.getByLabel('Operator key').fill(OPERATOR);
      await p.button('Continue').click();
      await p.page.getByLabel('What is happening?').fill(this.title);
      await p.page.getByLabel('Your name').fill(name);
      await p.button('Start incident').click();
      await expect(p.button('End incident')).toBeVisible();
      await p.button('Invite').click();
      this.link = await p.page.getByLabel(/Send this link/).inputValue();
      await p.button('Invite').click();
      this.id = (await p.session())!.incidentId;
      return p;
    });
  }

  async join(
    name: string,
    device: Device = 'phone',
    o: { role?: string; at?: Geo; twice?: boolean } = {},
  ): Promise<Person> {
    return base.step(
      `${name} opens the link on a ${device} and says who they are${o.twice ? ', then opens the link again' : ''}`,
      async () => {
        const p = await this.arrive(name, device, o.at);
        await p.page.goto(this.link);
        await expect(p.button('Leave'), 'opening the link is enough to be in').toBeVisible();
        await p.button('Say who you are').click();
        await p.page.getByLabel(/Your name/).fill(name);
        if (!o.at) await p.page.getByLabel(/Share my location/).uncheck();
        await p.button(o.role ?? 'Other').click();
        await expect(p.button('Say who you are')).toHaveCount(0);
        if (o.twice) {
          await p.page.goto(this.link);
          await expect(p.button('Leave')).toBeVisible();
        }
        return p;
      },
    );
  }

  /** True of every screen in every test, whatever the test was about. */
  async checkAlways(): Promise<void> {
    await base.step('Checks that always apply', async () => {
      for (const p of this.people) {
        if (p.page.isClosed()) continue;
        expect.soft(p.problems, `${p.name}'s page must not crash`).toEqual([]);
        const wide = await p.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        expect.soft(wide, `${p.name}'s page must not scroll sideways`).toBeLessThanOrEqual(1);
        const markers = await p.page.evaluate(() =>
          [...document.querySelectorAll('[data-marker]')].map((e) => e.getAttribute('data-marker')),
        );
        expect.soft(markers.length, `${p.name}'s map must not show anything twice`).toBe(new Set(markers).size);
        for (const s of this.secrets) {
          if (s.only.includes(p.name)) continue;
          expect
            .soft(p.received.includes(s.text), `${p.name}'s device must never receive the private message “${s.text}”`)
            .toBe(false);
        }
      }
    });
  }
}

type Details = { level: 1 | 2 | 3; area: string; rule: string };
/** Ties a test to the promise it checks, in words that can go straight into a report. */
export const promise = (d: Details) => ({
  tag: [`@L${d.level}`],
  annotation: [
    { type: 'level', description: String(d.level) },
    { type: 'area', description: d.area },
    { type: 'rule', description: d.rule },
  ],
});

export const test = base.extend<{ scene: Scene }>({
  scene: async ({ browser }, use, info) => {
    const scene = new Scene(browser);
    await use(scene);
    if (info.status === 'passed') await scene.checkAlways();
    if (info.status !== info.expectedStatus || info.errors.length)
      for (const p of scene.people)
        await p.page
          .screenshot({ timeout: 5000 })
          .then((body) => info.attach(`${p.name}'s screen`, { body, contentType: 'image/png' }))
          .catch(() => undefined);
    // Close incidents that the test left open, so the next run does not carry them along.
    const owner = scene.people[0];
    if (owner && scene.id && !owner.page.isClosed()) {
      const end = owner.page.getByRole('button', { name: 'End incident' });
      if (await end.isVisible().catch(() => false)) await end.click({ timeout: 2000 }).catch(() => undefined);
    }
    await Promise.all(scene.people.map((p) => p.ctx.close()));
  },
});
export { expect };
export const near = (g: Geo, north: number, east: number): Geo => ({
  latitude: g.latitude + north / 111_195,
  longitude: g.longitude + east / (111_195 * Math.cos((g.latitude * Math.PI) / 180)),
});
