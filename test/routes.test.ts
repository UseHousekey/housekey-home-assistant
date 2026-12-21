import { sql } from '@housekey/core/drizzle';
import { cookieHeader, joinAs, ORIGIN, type TestPerson } from '@housekey/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { jsonInit, setUp, type Setup } from './support.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** An instance whose mapping the refresh job has filled. */
async function ready(options: Parameters<typeof setUp>[0] = {}): Promise<Setup> {
  const setup = await setUp(options);
  await setup.core.jobs.run('homeassistant', 'refresh');
  return setup;
}

function call(setup: Setup, person: TestPerson, body: unknown) {
  return setup.core.request('/api/homeassistant/call', jsonInit(body, { ...cookieHeader(person.token), Origin: ORIGIN }));
}

function log(setup: Setup, person: TestPerson) {
  return setup.core.request('/api/homeassistant/log', { headers: cookieHeader(person.token) });
}

describe('POST /api/homeassistant/call', () => {
  it('calls the service with the entity and the data', async () => {
    const setup = await ready();
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    const res = await call(setup, alice, { entity: 'light.kitchen', action: 'turn_on', data: { brightness: 200 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(setup.ha.calls).toEqual([{ domain: 'light', service: 'turn_on', body: { brightness: 200, entity_id: 'light.kitchen' }, authorization: `Bearer ${setup.ha.token}` }]);
    // Not secure, so not in the log.
    expect(await setup.core.db.orm.all(sqlCount)).toEqual([{ n: 0 }]);
  });

  it('answers unknown_entity for entities outside the person’s groups, unlabelled or made up', async () => {
    const setup = await ready({ options: { groups: { home: { label: 'housekey', name: 'Home' }, garden: { entities: ['switch.boiler'], name: 'Garden' } } } });
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    const nobody = await joinAs(setup.core, 'Nobody');
    for (const [person, entity] of [
      [alice, 'switch.boiler'],
      [alice, 'sensor.front_door_battery'],
      [alice, 'light.nowhere'],
      [alice, 42],
      [alice, '../light.kitchen'],
      [nobody, 'light.kitchen'],
    ] as const) {
      const res = await call(setup, person, { entity, action: 'turn_on' });
      expect(res.status, String(entity)).toBe(404);
      expect(await res.json()).toMatchObject({ error: 'unknown_entity' });
    }
    expect(setup.ha.calls).toEqual([]);
  });

  it('checks the action and its data against the allowlist', async () => {
    const setup = await ready();
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    const cases: [unknown, string][] = [
      [{ entity: 'sensor.power', action: 'turn_on' }, 'read_only'],
      [{ entity: 'light.kitchen', action: 'unlock' }, 'unknown_action'],
      [{ entity: 'light.kitchen', action: 'turn_on', data: { entity_id: 'lock.front_door' } }, 'unknown_key'],
      [{ entity: 'light.kitchen', action: 'turn_on', data: { brightness: 'max' } }, 'invalid_value'],
      [['light.kitchen'], 'not_an_object'],
    ];
    for (const [body, reason] of cases) {
      const res = await call(setup, alice, body);
      expect(res.status, reason).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'invalid_body', reason });
    }
    expect(setup.ha.calls).toEqual([]);
  });

  it('answers 502 and 504 when Home Assistant fails', async () => {
    const setup = await ready();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    const body = { entity: 'light.kitchen', action: 'toggle' };
    setup.ha.serviceAnswer = () => ({ status: 500 });
    expect(await (await call(setup, alice, body)).json()).toMatchObject({ error: 'homeassistant_unavailable', reason: 'failed', message: 'Home Assistant could not carry out the action.' });
    expect(warn).toHaveBeenLastCalledWith('homeassistant: Home Assistant answered 500 to toggle on light.kitchen; its own log says why');
    setup.ha.serviceAnswer = () => ({ status: 401 });
    expect(await (await call(setup, alice, body)).json()).toMatchObject({ error: 'homeassistant_unavailable', reason: 'token_refused' });
    setup.ha.serviceAnswer = () => ({ status: 400 });
    expect(await (await call(setup, alice, body)).json()).toMatchObject({ error: 'homeassistant_unavailable', reason: 'refused' });
    setup.ha.serviceAnswer = () => ({ status: 302, headers: { Location: 'https://elsewhere.example/' } });
    expect(await (await call(setup, alice, body)).json()).toMatchObject({ error: 'homeassistant_unavailable', reason: 'unreachable' });
    setup.ha.serviceAnswer = () => ({ status: 200, delayMs: 1_000 });
    const slow = await call(setup, alice, body);
    expect(slow.status).toBe(504);
    expect(await slow.json()).toMatchObject({ error: 'homeassistant_timeout' });
    await setup.ha.stop();
    const down = await call(setup, alice, body);
    expect(await down.json()).toMatchObject({ error: 'homeassistant_unavailable', reason: 'unreachable' });
    expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/^homeassistant: could not reach Home Assistant at 127\.0\.0\.1:\d+ for an action$/));
  });

  it('answers 503 for plain http outside the home network, without calling', async () => {
    const setup = await ready();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { core } = await setUp({ ha: setup.ha, secrets: { HOMEASSISTANT_URL: setup.ha.url.replace('127.0.0.1', 'ha.example.com') } });
    const alice = await joinAs(core, 'Alice', { permissions: ['homeassistant.home'] });
    // The mapping of the first instance went with its database; store one for this instance.
    await core.db.orm.run(insertKitchen);
    const res = await core.request('/api/homeassistant/call', jsonInit({ entity: 'light.kitchen', action: 'toggle' }, { ...cookieHeader(alice.token), Origin: ORIGIN }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'module_unconfigured' });
    expect(error.mock.calls.flat().join('\n')).toContain('plain http://');
    expect(setup.ha.calls).toEqual([]);
  });
});

describe('secure actions', () => {
  it('need the group’s .secure permission', async () => {
    const setup = await ready();
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    const onlySecure = await joinAs(setup.core, 'Odd', { permissions: ['homeassistant.home.secure'] });
    const res = await call(setup, alice, { entity: 'lock.front_door', action: 'unlock', requestId: crypto.randomUUID() });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'forbidden', reason: 'secure_permission' });
    expect((await call(setup, onlySecure, { entity: 'lock.front_door', action: 'unlock', requestId: crypto.randomUUID() })).status).toBe(404);
    // Locking is not secure.
    expect((await call(setup, alice, { entity: 'lock.front_door', action: 'lock' })).status).toBe(200);
    // A garage door is secure to open and close, not to stop.
    expect((await call(setup, alice, { entity: 'cover.garage_door', action: 'set_cover_position', data: { position: 100 }, requestId: crypto.randomUUID() })).status).toBe(403);
    expect((await call(setup, alice, { entity: 'cover.garage_door', action: 'stop_cover' })).status).toBe(200);
    expect(setup.ha.calls.map((c) => c.service)).toEqual(['lock', 'stop_cover']);
  });

  it('need a fresh requestId; a resent one does nothing', async () => {
    const setup = await ready();
    const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    const bob = await joinAs(setup.core, 'Bob', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    for (const requestId of [undefined, 'short', 'has spaces in it', 'x'.repeat(129)]) {
      const res = await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ reason: 'request_id' });
    }
    const requestId = crypto.randomUUID();
    expect((await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId })).status).toBe(200);
    const again = await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: 'duplicate_request' });
    // Another person's id space is their own.
    expect((await call(setup, bob, { entity: 'lock.front_door', action: 'unlock', requestId })).status).toBe(200);
    expect(setup.ha.calls).toHaveLength(2);
  });

  it('forget a requestId after 10 minutes', async () => {
    const setup = await ready();
    const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const requestId = crypto.randomUUID();
    expect((await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId })).status).toBe(200);
    vi.setSystemTime(Date.now() + 9 * 60_000);
    expect((await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId })).status).toBe(409);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    expect((await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId })).status).toBe(200);
  });

  it('allow 10 per person per minute', async () => {
    const setup = await ready();
    const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    const bob = await joinAs(setup.core, 'Bob', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    for (let i = 0; i < 10; i++) expect((await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId: crypto.randomUUID() })).status).toBe(200);
    const eleventh = await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId: crypto.randomUUID() });
    expect(eleventh.status).toBe(429);
    expect(eleventh.headers.get('Retry-After')).toBe('60');
    expect(await eleventh.json()).toMatchObject({ error: 'rate_limited' });
    expect((await call(setup, bob, { entity: 'lock.front_door', action: 'unlock', requestId: crypto.randomUUID() })).status).toBe(200);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId: crypto.randomUUID() })).status).toBe(200);
    expect(setup.ha.calls).toHaveLength(12);
  });

  it('are logged, and the log shows each person their secure groups only', async () => {
    const setup = await ready({
      options: { groups: { home: { label: 'housekey', name: 'Home' }, shed: { entities: ['lock.shed'], name: 'Shed' } } },
    });
    setup.ha.serviceAnswer = (c) => ({ status: c.body.entity_id === 'lock.shed' ? 500 : 200 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure', 'homeassistant.shed'] });
    const bob = await joinAs(setup.core, 'Bob', { permissions: ['homeassistant.shed', 'homeassistant.shed.secure'] });
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId: crypto.randomUUID() });
    await call(setup, grandma, { entity: 'light.kitchen', action: 'toggle' });
    await call(setup, bob, { entity: 'lock.shed', action: 'open', data: { code: '1234' }, requestId: crypto.randomUUID() });
    const grandmaLog = await (await log(setup, grandma)).json();
    expect(grandmaLog).toEqual({ entries: [{ at: expect.any(String), person: { id: grandma.personId, name: 'Grandma' }, entity: 'lock.front_door', action: 'unlock', result: 'ok' }] });
    const bobLog = await (await log(setup, bob)).json();
    expect(bobLog.entries).toEqual([expect.objectContaining({ entity: 'lock.shed', action: 'open', result: 'failed', person: { id: bob.personId, name: 'Bob' } })]);
    expect(JSON.stringify(bobLog)).not.toContain('1234');
    const refused = await log(setup, alice);
    expect(refused.status).toBe(403);
  });

  it('free a requestId when the action certainly failed, and keep it when it may have happened', async () => {
    const setup = await ready();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    const unlock = (requestId: string) => call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId });
    for (const status of [500, 401, 400]) {
      const requestId = crypto.randomUUID();
      setup.ha.serviceAnswer = () => ({ status });
      expect((await unlock(requestId)).status, String(status)).toBe(502);
      setup.ha.serviceAnswer = () => ({ status: 200 });
      expect((await unlock(requestId)).status, String(status)).toBe(200);
      expect((await unlock(requestId)).status, String(status)).toBe(409);
    }
    const slow = crypto.randomUUID();
    setup.ha.serviceAnswer = () => ({ status: 200, delayMs: 1_000 });
    expect((await unlock(slow)).status).toBe(504);
    setup.ha.serviceAnswer = () => ({ status: 200 });
    const repeated = await unlock(slow);
    expect(repeated.status).toBe(409);
    expect(await repeated.json()).toMatchObject({ error: 'duplicate_request', message: expect.stringContaining('reached Home Assistant already') });
    expect(setup.ha.calls).toHaveLength(7);
  });

  it('count a freed requestId towards the limit', async () => {
    const setup = await ready();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    setup.ha.serviceAnswer = () => ({ status: 500 });
    const requestId = crypto.randomUUID();
    for (let i = 0; i < 10; i++) expect((await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId })).status).toBe(502);
    expect((await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId })).status).toBe(429);
  });

  it('keep the latest 1,000 log rows', async () => {
    const setup = await ready();
    const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    await setup.core.db.orm.run(fillLog(grandma.personId, 1_000));
    await call(setup, grandma, { entity: 'lock.front_door', action: 'unlock', requestId: crypto.randomUUID() });
    const { entries } = await (await log(setup, grandma)).json();
    expect(entries).toHaveLength(1_000);
    expect(entries[0]).toMatchObject({ action: 'unlock', result: 'ok' });
    expect(entries.at(-1)).toMatchObject({ action: 'filler-2' });
  });
});

describe('actions that carry a code', () => {
  const withAlarm = { groups: { home: { label: 'housekey', entities: ['alarm_control_panel.house'], name: 'Home' } } };

  it('are limited and logged like secure actions, so nobody can try every code', async () => {
    const setup = await ready({ options: withAlarm });
    setup.ha.serviceAnswer = (c) => ({ status: c.body.code === undefined || c.body.code === '4711' ? 200 : 500 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const bob = await joinAs(setup.core, 'Bob', { permissions: ['homeassistant.home'] });
    const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    const statuses = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await call(setup, bob, { entity: 'alarm_control_panel.house', action: 'alarm_arm_away', data: { code: String(i).padStart(4, '0') } })).status);
    }
    expect(statuses).toEqual([...Array(10).fill(502), 429]);
    expect((await call(setup, bob, { entity: 'alarm_control_panel.house', action: 'alarm_arm_away' })).status).toBe(200);
    const { entries } = await (await log(setup, grandma)).json();
    expect(entries).toHaveLength(10);
    expect(entries[0]).toMatchObject({ entity: 'alarm_control_panel.house', action: 'alarm_arm_away', result: 'failed', person: { id: bob.personId, name: 'Bob' } });
    expect(JSON.stringify(entries)).not.toContain('0009');
  });
});

describe('the limit on all actions', () => {
  it('allows 60 per person per minute', async () => {
    const setup = await ready();
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    const bob = await joinAs(setup.core, 'Bob', { permissions: ['homeassistant.home'] });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    for (let i = 0; i < 60; i++) expect((await call(setup, alice, { entity: 'light.kitchen', action: 'toggle' })).status).toBe(200);
    const refused = await call(setup, alice, { entity: 'light.kitchen', action: 'toggle' });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('Retry-After')).toBe('60');
    expect((await call(setup, bob, { entity: 'light.kitchen', action: 'toggle' })).status).toBe(200);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await call(setup, alice, { entity: 'light.kitchen', action: 'toggle' })).status).toBe(200);
    expect(setup.ha.calls).toHaveLength(62);
  });
});

describe('entities a group marks as secure', () => {
  it('need the secure rules for every action', async () => {
    const setup = await ready({ options: { groups: { home: { label: 'housekey', entities: ['switch.boiler'], secure: ['switch.boiler'], name: 'Home' } } } });
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    const refused = await call(setup, alice, { entity: 'switch.boiler', action: 'turn_off', requestId: crypto.randomUUID() });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ reason: 'secure_permission' });
    expect(await (await call(setup, grandma, { entity: 'switch.boiler', action: 'turn_on' })).json()).toMatchObject({ reason: 'request_id' });
    expect((await call(setup, grandma, { entity: 'switch.boiler', action: 'turn_on', requestId: crypto.randomUUID() })).status).toBe(200);
    expect((await call(setup, alice, { entity: 'light.kitchen', action: 'toggle' })).status).toBe(200);
    const { entries } = await (await log(setup, grandma)).json();
    expect(entries).toEqual([expect.objectContaining({ entity: 'switch.boiler', action: 'turn_on', result: 'ok' })]);
  });
});

const sqlCount = sql`SELECT count(*) AS n FROM homeassistant_action`;
const insertKitchen = sql`INSERT INTO homeassistant_entity (entity_id, group_ids, domain, device_class) VALUES ('light.kitchen', 'home', 'light', '')`;
const fillLog = (personId: string, rows: number) =>
  sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${rows})
      INSERT INTO homeassistant_action (id, at, person_id, entity_id, group_ids, action, result)
      SELECT i, i, ${personId}, 'lock.front_door', 'home', 'filler-' || i, 'ok' FROM n`;
