// The template's home app in a browser, against a copy of the template that `npm run test:template`
// built, on wrangler dev or the Node server, connected to a fake Home Assistant.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { devices, expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { FakeHomeAssistant } from '../test/fake-home-assistant.js';
import { furnish } from './household.js';
import { freePort, SITE, startServer, stopServer, TARGET, type Server } from './instance.js';

const SETUP_CODE = 'TEMPLATE-E2E-SETUP-0001';
const NOTIFY_SECRET = 'notify-secret-for-the-template-e2e-0123456789';

let ha: FakeHomeAssistant;
let server: Server;
let baseUrl = '';
/** Alice's admin page from the setup, kept open for admin calls in later tests. */
let admin: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  ha = await new FakeHomeAssistant().start();
  furnish(ha);
  const port = await freePort();
  baseUrl = `http://localhost:${port}`;
  const persist = join(SITE, TARGET === 'node' ? '.data/e2e-home' : '.wrangler/e2e-home');
  rmSync(persist, { recursive: true, force: true });
  server = await startServer(port, persist, {
    SETUP_CODE,
    HOMEASSISTANT_URL: ha.url,
    HOMEASSISTANT_TOKEN: ha.token,
    HOMEASSISTANT_NOTIFY_SECRET: NOTIFY_SECRET,
  });
});

test.afterAll(async () => {
  if (admin) await admin.context().close();
  if (server) await stopServer(server);
  if (ha) await ha.stop();
});

async function withPasskeys(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

function phone(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
}

const tile = (page: Page, entity: string): Locator => page.locator(`article.tile[data-entity="${entity}"]`);

async function joinWith(page: Page, invite: string): Promise<void> {
  await page.goto(invite);
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page).toHaveURL(`${baseUrl}/apps/home/`);
  await expect(page.locator('body[data-ready="true"]')).toHaveCount(1);
}

/** Drags a slide-to-confirm knob to the end of its track, as a finger would. */
async function slide(page: Page, control: Locator): Promise<void> {
  const knob = control.locator('.slide-knob');
  const track = await control.boundingBox();
  const box = await knob.boundingBox();
  if (!track || !box) throw new Error('the slide is not visible');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width - 4, y, { steps: 12 });
  await page.mouse.up();
}

/** An admin API call from Alice's admin page, with the step-up the setup gave it. */
function adminSend(method: string, path: string, body?: unknown): Promise<any> {
  return admin.evaluate(
    async ({ method, path, body }) => {
      const headers = {
        'X-HK-Stepup': sessionStorage.getItem('hk.stepup')!,
        'X-HK-Admin-Page': document.querySelector('meta[name="hk-admin-page"]')!.getAttribute('content')!,
        'Content-Type': 'application/json',
      };
      const res = await fetch(`/api/admin${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
      return res.json();
    },
    { method, path, body },
  );
}

let aliceInvite = '';
/** The role with the home group, for people added in later tests. */
let familyRole = '';
let bobInvite = '';

test('setup, then roles and invites in the admin section', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext();
  admin = await context.newPage();
  await withPasskeys(context, admin);
  await admin.goto(baseUrl);
  await expect(admin).toHaveURL(`${baseUrl}/setup`);
  await admin.getByLabel('Setup code').fill(SETUP_CODE);
  await admin.getByRole('button', { name: 'Continue' }).click();
  await admin.getByLabel('Your name').fill('Alice');
  await admin.getByRole('button', { name: 'Create passkey' }).click();
  await expect(admin).toHaveURL(`${baseUrl}/admin/`);
  await expect(admin.getByRole('heading', { name: 'People', exact: true })).toBeVisible();

  // The admin section offers the module's permissions under its own name.
  await admin.getByRole('link', { name: 'Roles' }).click();
  await admin.getByRole('link', { name: 'New role' }).click();
  const create = admin.locator('main form');
  await expect(create.locator('[data-group="homeassistant"]').getByRole('checkbox')).toHaveCount(4);
  await expect(create.getByRole('checkbox', { name: /Home: locks and doors/ })).toBeVisible();

  const family = (await adminSend('POST', '/roles', { name: 'Family', permissions: ['homeassistant.home'] })).role.id;
  const locks = (await adminSend('POST', '/roles', { name: 'Locks and doors', permissions: ['homeassistant.home', 'homeassistant.home.secure'] })).role.id;
  const garden = (await adminSend('POST', '/roles', { name: 'Garden', permissions: ['homeassistant.garden'] })).role.id;
  const alice = (await adminSend('GET', '/state')).admin.id;
  const own = (await adminSend('GET', `/people/${alice}`)).roleIds as string[];
  await adminSend('PUT', `/people/${alice}/roles`, { roleIds: [...own, family, locks, garden] });
  const bob = (await adminSend('POST', '/people', { name: 'Bob' })).person.id;
  await adminSend('PUT', `/people/${bob}/roles`, { roleIds: [family] });
  const invites = { alice: (await adminSend('POST', `/people/${alice}/invites`, {})).url, bob: (await adminSend('POST', `/people/${bob}/invites`, {})).url };
  familyRole = family;
  aliceInvite = invites.alice;
  bobInvite = invites.bob;
});

test('Bob sees the labelled devices live and switches a light', async ({ browser }) => {
  test.setTimeout(60_000);
  const context = await phone(browser);
  const page = await context.newPage();
  await joinWith(page, bobInvite);
  await expect(page.locator('#dot')).toHaveAttribute('data-status', 'live');
  await expect(page.locator('#greeting')).toContainText('Bob');

  await expect(page.locator('h2.area-name')).toHaveText(['Garage', 'Hall', 'Kitchen', 'Living room', 'Other']);
  await expect(tile(page, 'light.kitchen').locator('.tile-name')).toHaveText('Kitchen light');
  await expect(tile(page, 'sensor.kitchen_temperature').locator('.tile-state')).toHaveText('21.3°C');
  await expect(tile(page, 'switch.boiler')).toHaveCount(0);
  // Bob has the home group only: the porch light is in both groups, the sprinkler only in the garden.
  await expect(tile(page, 'light.porch')).toHaveCount(1);
  await expect(tile(page, 'switch.sprinkler')).toHaveCount(0);

  const kitchen = tile(page, 'light.kitchen').getByRole('switch', { name: 'Kitchen light' });
  await expect(kitchen).toHaveAttribute('aria-checked', 'false');
  await kitchen.click();
  await expect.poll(() => ha.calls.map((c) => `${c.domain}.${c.service} ${String(c.body.entity_id)}`)).toContain('light.turn_on light.kitchen');
  await expect(kitchen).toHaveAttribute('aria-checked', 'true');
  await expect(tile(page, 'light.kitchen')).toHaveClass(/active/);
  await expect(page.locator('#summary')).toContainText('3 lights on');

  // A change made in Home Assistant itself shows too.
  ha.setState('sensor.power', { state: '1450', attributes: { friendly_name: 'Power use', unit_of_measurement: 'W', device_class: 'power' } });
  await expect(tile(page, 'sensor.power').locator('.tile-state')).toHaveText('1,450 W');

  // The thermostat: power, mode, fan and swing in its tile, each with the call Home Assistant expects.
  const climateCalls = () => ha.calls.filter((c) => c.domain === 'climate').map((c) => ({ service: c.service, ...c.body }));
  const thermostat = tile(page, 'climate.living_room');
  await expect(thermostat.locator('.tile-state')).toHaveText('Heating · Now 20.1°');
  const power = thermostat.getByRole('switch', { name: 'Thermostat' });
  await expect(power).toHaveAttribute('aria-checked', 'true');
  await power.click();
  await expect.poll(climateCalls).toContainEqual({ service: 'turn_off', entity_id: 'climate.living_room' });
  await expect(power).toHaveAttribute('aria-checked', 'false');
  await expect(thermostat.locator('.tile-state')).toHaveText('Off · Now 20.1°');
  await expect(thermostat.getByRole('button', { name: 'Warmer' })).toBeDisabled();
  await power.click();
  await expect.poll(climateCalls).toContainEqual({ service: 'turn_on', entity_id: 'climate.living_room' });
  await expect(power).toHaveAttribute('aria-checked', 'true');
  await expect(thermostat.getByRole('button', { name: 'Warmer' })).toBeEnabled();
  const mode = thermostat.getByRole('combobox', { name: 'Mode, Thermostat' });
  await expect(mode).toHaveValue('heat');
  await expect(mode.locator('option')).toHaveText(['Heat', 'Cool', 'Auto']);
  await mode.selectOption('cool');
  await expect.poll(climateCalls).toContainEqual({ service: 'set_hvac_mode', entity_id: 'climate.living_room', hvac_mode: 'cool' });
  await expect(thermostat.locator('.tile-state')).toHaveText('Cooling · Now 20.1°');
  const fan = thermostat.getByRole('combobox', { name: 'Fan, Thermostat' });
  await expect(fan).toHaveValue('auto');
  await expect(fan.locator('option')).toHaveText(['Auto', 'Low', 'High']);
  await fan.selectOption('low');
  await expect.poll(climateCalls).toContainEqual({ service: 'set_fan_mode', entity_id: 'climate.living_room', fan_mode: 'low' });
  await thermostat.getByRole('combobox', { name: 'Swing, Thermostat' }).selectOption('vertical');
  await expect.poll(climateCalls).toContainEqual({ service: 'set_swing_mode', entity_id: 'climate.living_room', swing_mode: 'vertical' });
  await expect(thermostat.getByRole('combobox', { name: /Horizontal swing/ })).toHaveCount(0);

  const heater = tile(page, 'climate.hall_heater');
  const heaterPower = heater.getByRole('switch', { name: 'Hall heater' });
  const heaterCalls = () => ha.calls.filter((c) => c.body.entity_id === 'climate.hall_heater').map((c) => ({ service: c.service, ...c.body }));
  await heaterPower.click();
  await expect(heaterPower).toHaveAttribute('aria-checked', 'false');
  await expect(heater.locator('.tile-state')).toHaveText('Off · Now 18.5°');
  await heaterPower.click();
  await expect(heaterPower).toHaveAttribute('aria-checked', 'true');
  // Back to heat, the mode it was in, not cool, the first one it lists.
  expect(heaterCalls()).toEqual([
    { service: 'set_hvac_mode', entity_id: 'climate.hall_heater', hvac_mode: 'off' },
    { service: 'set_hvac_mode', entity_id: 'climate.hall_heater', hvac_mode: 'heat' },
  ]);

  const programme = tile(page, 'select.dishwasher_programme').getByRole('combobox', { name: 'Dishwasher programme' });
  await expect(programme).toHaveValue('Eco');
  await programme.selectOption('Quick');
  await expect.poll(() => ha.calls.filter((c) => c.domain === 'select').map((c) => c.body)).toEqual([{ entity_id: 'select.dishwasher_programme', option: 'Quick' }]);

  // Bob has no permission for locks and doors: no slide, and the server refuses the action anyway.
  await expect(tile(page, 'lock.front_door').locator('.slide')).toHaveCount(0);
  await expect(tile(page, 'lock.front_door').locator('.tile-note')).toBeVisible();
  await expect(tile(page, 'cover.garage_door').locator('.slide')).toHaveCount(0);
  const refused = await page.evaluate(async () => {
    const res = await fetch('/api/homeassistant/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity: 'lock.front_door', action: 'unlock', requestId: crypto.randomUUID() }),
    });
    return { status: res.status, body: await res.json() };
  });
  expect(refused.status).toBe(403);
  expect(refused.body.reason).toBe('secure_permission');
  expect(ha.calls.some((c) => c.domain === 'lock')).toBe(false);

  // Every admin write closes the live connections. The board keeps its tiles, the same nodes,
  // while the values come back, and never flashes empty or loading.
  const tiles = await page.locator('article.tile').count();
  await page.evaluate(() => {
    const flags = window as unknown as { flashed: boolean };
    flags.flashed = false;
    (document.querySelector('article.tile[data-entity="light.kitchen"]') as HTMLElement).dataset.marked = 'yes';
    new MutationObserver(() => {
      if (document.querySelector('.board .empty, .board .loading, .banner:not([hidden])')) flags.flashed = true;
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  });
  let sockets = 0;
  page.on('websocket', () => sockets++);
  await adminSend('POST', '/roles', { name: 'Visitors', permissions: ['homeassistant.home'] });
  await expect.poll(() => sockets, { timeout: 10_000 }).toBe(1);
  await expect(page.locator('#dot')).toHaveAttribute('data-status', 'live');
  await page.waitForTimeout(2500);
  await expect(page.locator('article.tile')).toHaveCount(tiles);
  await expect(tile(page, 'light.kitchen')).toHaveAttribute('data-marked', 'yes');
  expect(await page.evaluate(() => (window as unknown as { flashed: boolean }).flashed)).toBe(false);
  await context.close();
});

test('Alice slides to unlock the front door', async ({ browser }) => {
  test.setTimeout(60_000);
  const context = await phone(browser);
  await context.grantPermissions(['notifications'], { origin: baseUrl });
  const page = await context.newPage();
  await joinWith(page, aliceInvite);
  await expect(page.locator('#dot')).toHaveAttribute('data-status', 'live');
  const door = tile(page, 'lock.front_door');
  await expect(door.locator('.tile-state')).toHaveText('Locked');

  // A tap on the knob does nothing.
  await door.locator('.slide-knob').click();
  await page.waitForTimeout(500);
  expect(ha.calls.some((c) => c.domain === 'lock')).toBe(false);

  await screenshot(page, 'home-375.png');
  await slide(page, door.locator('.slide'));
  await expect.poll(() => ha.calls.filter((c) => c.domain === 'lock').map((c) => c.service)).toEqual(['unlock']);
  await expect(door.locator('.tile-state')).toHaveText('Unlocked');
  await expect(page.locator('#summary')).toContainText('Front door: Unlocked');
  await door.getByRole('button', { name: 'Lock' }).click();
  await expect(door.locator('.tile-state')).toHaveText('Locked');

  // The secure action was logged with Alice's name.
  const log = await page.evaluate(async () => (await fetch('/api/homeassistant/log')).json());
  expect(log.entries[0]).toMatchObject({ entity: 'lock.front_door', action: 'unlock', result: 'ok', person: { name: 'Alice' } });

  await page.emulateMedia({ colorScheme: 'dark' });
  await screenshot(page, 'home-375-dark.png');

  // Alice has both groups. Without the garden label, the sprinkler goes; the porch light stays,
  // the same tile, because the home group still has it.
  await expect(tile(page, 'switch.sprinkler')).toHaveCount(1);
  await tile(page, 'light.porch').evaluate((node) => (node.dataset.marked = 'yes'));
  for (const entity of ha.entities) if (entity.labels) entity.labels = entity.labels.filter((label) => label !== 'garden');
  ha.registryChanged();
  await expect(tile(page, 'switch.sprinkler')).toHaveCount(0, { timeout: 15_000 });
  await expect(tile(page, 'light.porch')).toHaveAttribute('data-marked', 'yes');
  await context.close();
});

test('someone without a role sees the devices once the admin gives them one, without a reload', async ({ browser }) => {
  const context = await phone(browser);
  const page = await context.newPage();
  const person = (await adminSend('POST', '/people', { name: 'Dora' })).person.id;
  await joinWith(page, (await adminSend('POST', `/people/${person}/invites`, {})).url);
  await expect(page.getByText('You have no access to the devices yet.', { exact: false })).toBeVisible();
  await page.evaluate(() => ((window as { notReloaded?: boolean }).notReloaded = true));

  await adminSend('PUT', `/people/${person}/roles`, { roleIds: [familyRole] });
  // The module's connection to Home Assistant starts with the first subscriber, which takes a moment on wrangler dev.
  await expect(tile(page, 'light.kitchen')).toHaveCount(1, { timeout: 10_000 });
  await expect(page.locator('#dot')).toHaveAttribute('data-status', 'live');
  await expect(page.getByText('You have no access to the devices yet.', { exact: false })).toHaveCount(0);
  expect(await page.evaluate(() => (window as { notReloaded?: boolean }).notReloaded)).toBe(true);

  // And taking the role away again empties the board the same way.
  await adminSend('PUT', `/people/${person}/roles`, { roleIds: [] });
  await expect(page.getByText('You have no access to the devices yet.', { exact: false })).toBeVisible({ timeout: 5_000 });
  await expect(tile(page, 'light.kitchen')).toHaveCount(0);
  await context.close();
});

test('a device revoked while the home app is open keeps showing why', async ({ browser }) => {
  const context = await phone(browser);
  const page = await newcomer(context, 'Ezra');
  await expect(tile(page, 'light.kitchen')).toHaveCount(1, { timeout: 10_000 });
  await expect(page.locator('#dot')).toHaveAttribute('data-status', 'live');
  const person = await page.evaluate(async () => ((await (await fetch('/api/me')).json()) as { person: { id: string } }).person.id);
  const url = page.url();

  await adminSend('POST', `/people/${person}/sessions/revoke`, {});
  const noAccess = page.locator('[data-hk-no-access]');
  await expect(noAccess).toHaveCount(1, { timeout: 10_000 });
  await page.waitForTimeout(3_000);
  await expect(noAccess).toHaveCount(1);
  expect(page.url()).toBe(url);
  await context.close();
});

test('a device revoked while the home app is open keeps showing why, also when another tab already lost the cookie', async ({ browser }) => {
  const context = await phone(browser);
  const page = await newcomer(context, 'Fern');
  await expect(tile(page, 'light.kitchen')).toHaveCount(1, { timeout: 10_000 });
  await expect(page.locator('#dot')).toHaveAttribute('data-status', 'live');
  const person = await page.evaluate(async () => ((await (await fetch('/api/me')).json()) as { person: { id: string } }).person.id);
  const url = page.url();

  // Another tab of the same browser (Chrome and the installed app share cookies) asked first and got
  // the dead session's cookie removed, so this page's own requests no longer say revoked.
  await context.clearCookies();
  await adminSend('POST', `/people/${person}/sessions/revoke`, {});
  const noAccess = page.locator('[data-hk-no-access]');
  await expect(noAccess).toHaveCount(1, { timeout: 10_000 });
  await page.waitForTimeout(3_000);
  await expect(noAccess).toHaveCount(1);
  expect(page.url()).toBe(url);
  await context.close();
});

/** Someone new with the home group, joined in a fresh context: their first start of the app in this browser. */
async function newcomer(context: BrowserContext, name: string): Promise<Page> {
  const person = (await adminSend('POST', '/people', { name })).person.id;
  await adminSend('PUT', `/people/${person}/roles`, { roleIds: [familyRole] });
  const page = await context.newPage();
  await joinWith(page, (await adminSend('POST', `/people/${person}/invites`, {})).url);
  return page;
}

const offer = (page: Page): Locator => page.getByRole('dialog', { name: 'Keep Home one tap away' });
const installLine = (page: Page): Locator => page.locator('footer .install');

/**
 * Chrome's install offer, which a headless browser never sends: dispatched on every page of the
 * context, with a prompt() that counts its calls instead of showing a dialog.
 */
async function fakeInstallOffer(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: async () => {
          const counted = window as { prompted?: number };
          counted.prompted = (counted.prompted ?? 0) + 1;
        },
        userChoice: Promise.resolve({ outcome: 'dismissed', platform: 'web' }),
      });
      dispatchEvent(event);
      (window as { offerHeldBack?: boolean }).offerHeldBack = event.defaultPrevented;
    });
  });
}

test('the app offers to be added to the home screen once, then quietly', async ({ browser }) => {
  test.setTimeout(60_000);
  // On iPhone it can only be added by hand: the offer shows the steps, and closing it is remembered.
  const iphone = await browser.newContext({ ...devices['iPhone 13'] });
  const grandma = await newcomer(iphone, 'Grandma');
  await expect(offer(grandma)).toBeVisible();
  await expect(offer(grandma).getByRole('button', { name: 'Add to home screen' })).toBeFocused();
  await offer(grandma).getByRole('button', { name: 'Use in the browser' }).click();
  await expect(offer(grandma)).toHaveCount(0);
  await expect(grandma.locator('#greeting')).toBeFocused();
  await grandma.reload();
  await expect(grandma.locator('body[data-ready=true]')).toHaveCount(1);
  await grandma.waitForTimeout(500);
  await expect(offer(grandma)).toHaveCount(0);
  // Escape closes it too.
  await grandma.evaluate(() => localStorage.removeItem('home.installOffer'));
  await grandma.reload();
  await expect(offer(grandma)).toBeVisible();
  await grandma.keyboard.press('Escape');
  await expect(offer(grandma)).toHaveCount(0);
  // The line sits just above the notifications switch, and shows the steps too.
  await expect(installLine(grandma)).toBeVisible();
  await expect(grandma.locator('footer > *').nth(0)).toHaveClass(/install/);
  await expect(grandma.locator('footer > *').nth(1)).toHaveAttribute('data-push', /.+/);
  await installLine(grandma).getByRole('button', { name: 'Install' }).click();
  await expect(grandma.locator('[data-hk-install]')).toHaveCount(1);
  await iphone.close();

  // On Android Chrome the offer opens the browser's own dialog, and the browser's banner is held back.
  const android = await browser.newContext({ ...devices['Pixel 7'] });
  await fakeInstallOffer(android);
  const carol = await newcomer(android, 'Carol');
  expect(await carol.evaluate(() => (window as { offerHeldBack?: boolean }).offerHeldBack)).toBe(true);
  await offer(carol).getByRole('button', { name: 'Add to home screen' }).click();
  await expect(offer(carol)).toHaveCount(0);
  expect(await carol.evaluate(() => (window as { prompted?: number }).prompted)).toBe(1);
  await carol.reload();
  await expect(carol.locator('body[data-ready=true]')).toHaveCount(1);
  await expect(installLine(carol)).toBeVisible();
  await expect(offer(carol)).toHaveCount(0);
  await carol.evaluate(() => dispatchEvent(new Event('appinstalled')));
  await expect(installLine(carol)).toBeHidden();
  await android.close();

  // A computer gets no offer, only the line, which opens the browser's dialog.
  const desktop = await browser.newContext();
  await fakeInstallOffer(desktop);
  const dave = await newcomer(desktop, 'Dave');
  await expect(installLine(dave)).toContainText('Installed, Home opens in its own window.');
  await expect(offer(dave)).toHaveCount(0);
  await installLine(dave).getByRole('button', { name: 'Install' }).click();
  expect(await dave.evaluate(() => (window as { prompted?: number }).prompted)).toBe(1);
  await expect(installLine(dave)).toBeHidden();
  await desktop.close();
});

async function screenshot(page: Page, file: string): Promise<void> {
  const dir = process.env.HK_E2E_SCREENSHOT_DIR;
  if (!dir || TARGET !== 'cloudflare') return;
  mkdirSync(dir, { recursive: true });
  // Wait for the slides to settle and the fonts to load, so the picture shows the app at rest.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(dir, file), fullPage: true });
}
