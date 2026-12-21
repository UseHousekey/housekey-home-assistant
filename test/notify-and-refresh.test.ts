import { callSecretRoute, cookieHeader, joinAs, ORIGIN } from '@housekey/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findEntity } from '../src/store.js';
import { fakeHomeAssistant, jsonInit, NOTIFY_SECRET, setUp, waitUntil, watchConnections, type Setup } from './support.js';

afterEach(() => {
  vi.restoreAllMocks();
});

const notify = (setup: Setup, json: unknown, bearer: string | null = NOTIFY_SECRET) => callSecretRoute(setup.core, '/api/homeassistant/notify', { json, ...(bearer === null ? {} : { bearer }) });

async function household(setup: Setup) {
  const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
  const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
  const bob = await joinAs(setup.core, 'Bob', { permissions: ['homeassistant.garden'] });
  const phones = {
    alice: await setup.core.push.subscribe(alice),
    grandma: await setup.core.push.subscribe(grandma),
    bob: await setup.core.push.subscribe(bob),
  };
  const ids = new Map([
    [alice.personId, 'alice'],
    [grandma.personId, 'grandma'],
    [bob.personId, 'bob'],
  ]);
  const reached = () => setup.core.notified.at(-1)!.deliveries.map((d) => ids.get(d.personId)).sort();
  return { alice, phones, reached };
}

const twoGroups = { groups: { home: { label: 'housekey', name: 'Home' }, garden: { label: 'housekey_garden', name: 'Garden' } } };

describe('POST /api/homeassistant/notify', () => {
  it('sends to a group, a secure group, the groups of an entity, or everyone', async () => {
    const setup = await setUp({ options: twoGroups });
    await setup.core.jobs.run('homeassistant', 'refresh');
    const { phones, reached } = await household(setup);

    const res = await notify(setup, { message: 'The front door has been open for 10 minutes.', title: 'Front door', target: 'home' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: 2, dropped: 0 });
    expect(reached()).toEqual(['alice', 'grandma']);
    expect(await phones.alice.received()).toEqual([expect.objectContaining({ title: 'Front door', body: 'The front door has been open for 10 minutes.', tag: 'Front door', url: '/' })]);

    await notify(setup, { message: 'Unlocked', target: ['home.secure'] });
    expect(reached()).toEqual(['grandma']);
    expect(setup.core.notified.at(-1)!.notification).toMatchObject({ title: 'Home Assistant', tag: 'Unlocked' });

    await notify(setup, { message: 'Open', title: 'Garage', data: { entity: 'cover.garage_door', url: '/apps/home/' } });
    expect(reached()).toEqual(['alice', 'grandma']);
    expect(setup.core.notified.at(-1)!.notification).toMatchObject({ tag: 'cover.garage_door', url: '/apps/home/' });

    // Home Assistant's RESTful notify sends extra fields at the top level.
    await notify(setup, { message: 'Open', title: 'Garage', entity: 'cover.garage_door', tag: 'garage' });
    expect(setup.core.notified.at(-1)!.notification).toMatchObject({ tag: 'garage' });

    await notify(setup, { message: 'Storm warning', title: 'Weather' });
    expect(reached()).toEqual(['alice', 'bob', 'grandma']);

    await notify(setup, { message: 'Watering', target: ['garden', 'home.secure'] });
    expect(reached()).toEqual(['bob', 'grandma']);

    // What the README's rest_command sends when an automation leaves fields out.
    const empty = await notify(setup, { message: 'Doorbell', title: '', target: [], data: { entity: '', url: '' } });
    expect(empty.status).toBe(200);
    expect(reached()).toEqual(['alice', 'bob', 'grandma']);
    expect(setup.core.notified.at(-1)!.notification).toMatchObject({ title: 'Home Assistant', url: '/' });
  });

  it('answers 400 for an unknown group or entity, so a typo shows in Home Assistant’s log', async () => {
    const setup = await setUp();
    await setup.core.jobs.run('homeassistant', 'refresh');
    for (const [json, reason] of [
      [{ message: 'x', target: 'garden' }, 'unknown_target'],
      [{ message: 'x', target: ['home', 'home.secure.x'] }, 'unknown_target'],
      [{ message: 'x', target: 'home.admin' }, 'unknown_target'],
      [{ message: 'x', target: [42] }, 'unknown_target'],
      [{ message: 'x', data: { entity: 'switch.boiler' } }, 'unknown_entity'],
      [{ message: 'x', data: { entity: 'light.kitchen', url: 'https://elsewhere.example/' } }, 'url'],
      [{ title: 'No message' }, 'message'],
      ['text', 'not_an_object'],
    ] as const) {
      const res = await notify(setup, json);
      expect(res.status, JSON.stringify(json)).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'invalid_body', reason });
    }
    expect(setup.core.notified).toEqual([]);
  });

  it('shortens long texts to the notification limits', async () => {
    const setup = await setUp();
    await setup.core.jobs.run('homeassistant', 'refresh');
    const res = await notify(setup, { message: 'm'.repeat(5_000), title: 't'.repeat(500), target: 'home' });
    expect(res.status).toBe(200);
    expect(setup.core.notified.at(-1)!.notification).toMatchObject({ title: 't'.repeat(120), body: 'm'.repeat(1_000), tag: 't'.repeat(64) });
  });

  it('needs the secret, as a bearer value, with JSON', async () => {
    const setup = await setUp();
    expect((await notify(setup, { message: 'x' }, null)).status).toBe(401);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await notify(setup, { message: 'x' }, 'wrong-value-0123456789abcdef0123456789')).status).toBe(401);
    const text = await callSecretRoute(setup.core, '/api/homeassistant/notify', { bearer: NOTIFY_SECRET, headers: { 'Content-Type': 'text/plain' }, json: { message: 'x' } });
    expect(text.status).toBe(415);
    expect(setup.core.notified).toEqual([]);
  });

  it('answers 503 module_unconfigured without the secret, while everything else works', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const setup = await setUp({ secrets: { HOMEASSISTANT_NOTIFY_SECRET: '' } });
    const res = await notify(setup, { message: 'x' }, 'anything-at-all-0123456789abcdef0123');
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'module_unconfigured' });
    await setup.core.jobs.run('homeassistant', 'refresh');
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    const call = await setup.core.request('/api/homeassistant/call', jsonInit({ entity: 'light.kitchen', action: 'toggle' }, { ...cookieHeader(alice.token), Origin: ORIGIN }));
    expect(call.status).toBe(200);
  });
});

describe('the refresh job', () => {
  it('stores the mapping with device classes over a short connection', async () => {
    const setup = await setUp();
    const opened = watchConnections();
    await setup.core.jobs.run('homeassistant', 'refresh');
    expect(opened).toEqual([`${setup.ha.url.replace('http:', 'ws:')}/api/websocket`]);
    expect(await findEntity(setup.core.db, 'cover.garage_door')).toEqual({ id: 'cover.garage_door', groups: ['home'], domain: 'cover', deviceClass: 'garage' });
    expect(await findEntity(setup.core.db, 'lock.front_door')).toMatchObject({ groups: ['home'], deviceClass: '' });
    expect(await findEntity(setup.core.db, 'sensor.front_door_battery')).toBeNull();
    expect(setup.ha.connections).toBe(1);
    await waitUntil(() => setup.ha.open === 0);
  });

  it('forgets an entity whose label was removed, so actions on it stop at once', async () => {
    const setup = await setUp();
    await setup.core.jobs.run('homeassistant', 'refresh');
    setup.ha.entities = setup.ha.entities.map((e) => (e.id === 'light.kitchen' ? { ...e, labels: [] } : e));
    await setup.core.jobs.run('homeassistant', 'refresh');
    expect(await findEntity(setup.core.db, 'light.kitchen')).toBeNull();
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    const call = await setup.core.request('/api/homeassistant/call', jsonInit({ entity: 'light.kitchen', action: 'toggle' }, { ...cookieHeader(alice.token), Origin: ORIGIN }));
    expect(call.status).toBe(404);
  });

  it('runs every 10 minutes', async () => {
    const setup = await setUp();
    expect(await setup.core.jobs.tick()).toEqual(['homeassistant/refresh']);
    setup.core.clock.advance(9 * 60_000);
    expect(await setup.core.jobs.tick()).toEqual([]);
    setup.core.clock.advance(60_000);
    expect(await setup.core.jobs.tick()).toEqual(['homeassistant/refresh']);
    expect(setup.ha.connections).toBe(2);
  });

  it('logs a refused token, even when nobody uses the app', async () => {
    const ha = await fakeHomeAssistant();
    ha.refuseToken = true;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const setup = await setUp({ ha });
    await setup.core.jobs.run('homeassistant', 'refresh');
    expect(error.mock.calls.flat().join('\n')).toContain('Home Assistant refused the token');
  });

  it('refuses plain http outside the home network without connecting', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const setup = await setUp({ secrets: { HOMEASSISTANT_URL: 'http://ha.example.com:8123' } });
    const opened = watchConnections();
    await setup.core.jobs.run('homeassistant', 'refresh');
    expect(error.mock.calls.flat().join('\n')).toContain('plain http://');
    expect(opened).toEqual([]);
  });

  it('keeps the stored mapping when Home Assistant sends no states', async () => {
    const setup = await setUp({ timings: { snapshotMs: 200 } });
    await setup.core.jobs.run('homeassistant', 'refresh');
    setup.ha.withholdStates = true;
    setup.ha.entities = setup.ha.entities.map((e) => (e.id === 'light.kitchen' ? { ...e, labels: [] } : e));
    await expect(setup.core.jobs.run('homeassistant', 'refresh')).rejects.toThrow(/Home Assistant sent no states within/);
    expect(await findEntity(setup.core.db, 'cover.garage_door')).toMatchObject({ deviceClass: 'garage' });
    expect(await findEntity(setup.core.db, 'light.kitchen')).not.toBeNull();
  });
});
