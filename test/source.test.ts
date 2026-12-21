import { joinAs } from '@housekey/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findEntity } from '../src/store.js';
import { fakeHomeAssistant, isForget, nextEntity, received, setUp, sleep, waitUntil, watchConnections, type Setup } from './support.js';

afterEach(() => {
  vi.restoreAllMocks();
});

async function subscribed(setup: Setup, permissions = ['homeassistant.home'], topics = ['homeassistant.home']) {
  const alice = await joinAs(setup.core, 'Alice', { permissions });
  const socket = await setup.core.live.connect(alice);
  socket.subscribe(...topics);
  return socket;
}

describe('the live source', () => {
  it('publishes the labelled entities with names, areas and actions', async () => {
    const setup = await setUp();
    const socket = await subscribed(setup);
    const light = await nextEntity(socket, 'light.kitchen', 0);
    expect(light).toEqual({
      id: 'light.kitchen',
      domain: 'light',
      name: 'Kitchen',
      area: 'Kitchen',
      state: 'on',
      changed: '2025-12-21T18:02:11.000Z',
      attributes: { brightness: 180, supported_color_modes: ['color_temp'] },
      actions: ['turn_on', 'turn_off', 'toggle'],
      secureActions: [],
    });
    const lock = await nextEntity(socket, 'lock.front_door', 0);
    expect(lock).toMatchObject({ area: 'Hall', actions: ['lock'], secureActions: ['unlock', 'open'] });
    const garage = await nextEntity(socket, 'cover.garage_door', 0);
    expect(garage.actions).toEqual(['stop_cover']);
    expect(garage.secureActions).toContain('open_cover');
    expect((await nextEntity(socket, 'sensor.power', 0)).area).toBeNull();
    // Not labelled, and the device label skips diagnostic entities.
    expect(received(socket, 'switch.boiler')).toEqual([]);
    expect(received(socket, 'sensor.front_door_battery')).toEqual([]);
    // Subscribed to exactly the labelled entities, never to every state change.
    expect(setup.ha.subscribedIds()).toEqual([['cover.garage_door', 'light.kitchen', 'lock.front_door', 'sensor.power']]);
    expect(setup.ha.received.some((m) => m.type === 'subscribe_events' && m.event_type === 'state_changed')).toBe(false);
    // The mapping that guards actions is stored, with device classes.
    expect(await findEntity(setup.core.db, 'cover.garage_door')).toEqual({ id: 'cover.garage_door', groups: ['home'], domain: 'cover', deviceClass: 'garage' });
    expect(await findEntity(setup.core.db, 'light.kitchen')).toMatchObject({ deviceClass: '' });
    expect(await findEntity(setup.core.db, 'switch.boiler')).toBeNull();
  });

  it('sends state changes and removals', async () => {
    const setup = await setUp();
    const socket = await subscribed(setup);
    await nextEntity(socket, 'light.kitchen');
    setup.ha.setState('light.kitchen', { state: 'off', attributes: { friendly_name: 'Kitchen', supported_color_modes: ['color_temp'] } });
    const off = await nextEntity(socket, 'light.kitchen');
    expect(off.state).toBe('off');
    expect(off.attributes).toEqual({ supported_color_modes: ['color_temp'] });
    expect(off.changed).not.toBe('2025-12-21T18:02:11.000Z');
    await nextEntity(socket, 'sensor.power', 0);
    setup.ha.removeState('sensor.power');
    await socket.waitFor((f) => isForget(f) && f.forget === 'sensor.power', 2_000);
  });

  it('coalesces to one message per entity per interval, the latest state winning', async () => {
    const setup = await setUp({ timings: { coalesceMs: 500 } });
    const socket = await subscribed(setup);
    await nextEntity(socket, 'sensor.power');
    await sleep(600);
    const before = received(socket, 'sensor.power').length;
    for (let watts = 1; watts <= 20; watts++) setup.ha.setState('sensor.power', { state: String(watts), attributes: { friendly_name: 'Power' } });
    await waitUntil(() => received(socket, 'sensor.power').at(-1)?.state === '20');
    await sleep(700);
    const messages = received(socket, 'sensor.power').slice(before);
    // The first change goes out at once, the other 19 wait for the interval and arrive as one.
    expect(messages.map((m) => m.state)).toEqual(['1', '20']);
  });

  it('puts an entity in every group whose label it has, and only those people see it', async () => {
    const setup = await setUp({
      options: { groups: { home: { label: 'housekey', name: 'Home' }, garden: { label: 'housekey_garden', name: 'Garden', entities: ['switch.boiler'] } } },
    });
    setup.ha.entities.push({ id: 'light.porch', labels: ['housekey', 'housekey_garden'] });
    setup.ha.states.set('light.porch', { state: 'off', attributes: { friendly_name: 'Porch' } });
    const both = await subscribed(setup, ['homeassistant.home', 'homeassistant.garden'], ['homeassistant.home', 'homeassistant.garden']);
    const bob = await joinAs(setup.core, 'Bob', { permissions: ['homeassistant.garden'] });
    const garden = await setup.core.live.connect(bob);
    garden.subscribe('homeassistant.garden', 'homeassistant.home');
    await waitUntil(() => received(both, 'light.porch').length === 2);
    expect(received(both, 'light.porch', 'homeassistant.home')).toHaveLength(1);
    expect(received(both, 'light.porch', 'homeassistant.garden')).toHaveLength(1);
    await nextEntity(garden, 'switch.boiler', 0);
    await nextEntity(garden, 'light.porch', 0);
    expect(received(garden, 'light.kitchen')).toEqual([]);
    expect(garden.frames).toContainEqual({ topic: 'homeassistant.home', error: 'forbidden' });
    expect(await findEntity(setup.core.db, 'light.porch')).toMatchObject({ groups: ['home', 'garden'] });
  });

  it('regroups after a registry change and forgets entities that left a group', async () => {
    const setup = await setUp();
    const socket = await subscribed(setup);
    await nextEntity(socket, 'light.kitchen');
    setup.ha.entities = setup.ha.entities.map((e) => (e.id === 'light.kitchen' ? { ...e, labels: [] } : e.id === 'switch.boiler' ? { ...e, labels: ['housekey'] } : e));
    setup.ha.registryChanged();
    await socket.waitFor((f) => isForget(f) && f.forget === 'light.kitchen', 3_000);
    await nextEntity(socket, 'switch.boiler', 0);
    expect(setup.ha.subscribedIds()).toEqual([['cover.garage_door', 'lock.front_door', 'sensor.power', 'switch.boiler']]);
    expect(await findEntity(setup.core.db, 'light.kitchen')).toBeNull();
    expect(await findEntity(setup.core.db, 'switch.boiler')).not.toBeNull();
    // Changes of the entity that left don't reach anyone any more.
    const count = received(socket, 'light.kitchen').length;
    setup.ha.setState('light.kitchen', { state: 'off', attributes: {} });
    await sleep(300);
    expect(received(socket, 'light.kitchen')).toHaveLength(count);
  });

  it('never lets an older registry read overwrite a newer one', async () => {
    const ha = await fakeHomeAssistant();
    // The first read takes longer than the wait after a change, so the change's read would overtake it.
    ha.delayOnce.set('config/area_registry/list', 300);
    const setup = await setUp({ ha });
    const socket = await subscribed(setup);
    await waitUntil(() => ha.received.filter((m) => m.type === 'subscribe_events').length === 3);
    await sleep(10);
    ha.entities = ha.entities.map((e) => (e.id === 'light.kitchen' ? { ...e, labels: [] } : e));
    ha.registryChanged();
    await socket.waitFor((f) => isForget(f) && f.forget === 'light.kitchen', 3_000);
    expect(await findEntity(setup.core.db, 'light.kitchen')).toBeNull();
    expect(ha.subscribedIds()).toEqual([['cover.garage_door', 'lock.front_door', 'sensor.power']]);
    await sleep(200);
    expect(await findEntity(setup.core.db, 'light.kitchen')).toBeNull();
    expect(ha.subscribedIds()).toHaveLength(1);
  });

  it('publishes every action of an entity a group marks as secure as a secure action', async () => {
    const setup = await setUp({ options: { groups: { home: { label: 'housekey', entities: ['switch.boiler'], secure: ['switch.boiler'], name: 'Home' } } } });
    const socket = await subscribed(setup);
    expect(await nextEntity(socket, 'switch.boiler', 0)).toMatchObject({ actions: [], secureActions: ['turn_on', 'turn_off', 'toggle'] });
    expect((await nextEntity(socket, 'light.kitchen', 0)).secureActions).toEqual([]);
  });

  it('starts again when Home Assistant sends no states, without forgetting what it published', async () => {
    const setup = await setUp({ timings: { snapshotMs: 200 } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const socket = await subscribed(setup);
    await nextEntity(socket, 'light.kitchen', 0);
    setup.ha.withholdStates = true;
    setup.ha.dropConnections();
    await waitUntil(() => !setup.core.live.running('homeassistant'));
    setup.core.clock.advance(1_000);
    await waitUntil(() => setup.ha.connections === 2);
    await sleep(400);
    expect(socket.frames.filter(isForget)).toEqual([]);
    expect(await findEntity(setup.core.db, 'cover.garage_door')).toMatchObject({ deviceClass: 'garage' });
    expect(setup.ha.subscribedIds()).toEqual([]);
  });

  it('waits after a registry change, so a burst of changes reads the registries once', async () => {
    const setup = await setUp({ timings: { debounceMs: 200 } });
    const socket = await subscribed(setup);
    await nextEntity(socket, 'light.kitchen');
    const reads = () => setup.ha.received.filter((m) => m.type === 'config/entity_registry/list_for_display').length;
    const before = reads();
    for (let i = 0; i < 5; i++) {
      setup.ha.registryChanged(i % 2 ? 'device_registry_updated' : 'area_registry_updated');
      await sleep(20);
    }
    await sleep(100);
    expect(reads()).toBe(before);
    await waitUntil(() => reads() === before + 1);
    await sleep(300);
    expect(reads()).toBe(before + 1);
  });

  it('follows a path prefix in the address', async () => {
    const ha = await fakeHomeAssistant('/ha');
    const setup = await setUp({ ha });
    const socket = await subscribed(setup);
    await nextEntity(socket, 'light.kitchen');
  });

  it('labels on entities only when the device and area registries are refused', async () => {
    const ha = await fakeHomeAssistant();
    ha.refused.add('config/device_registry/list').add('config/area_registry/list');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const setup = await setUp({ ha });
    const socket = await subscribed(setup);
    const light = await nextEntity(socket, 'light.kitchen');
    expect(light.area).toBe('kitchen');
    await sleep(100);
    expect(received(socket, 'lock.front_door')).toEqual([]);
    expect(warn.mock.calls.flat().join('\n')).toMatch(/labels on devices are not seen/);
  });

  it('logs a refused token and waits before trying again', async () => {
    const ha = await fakeHomeAssistant();
    ha.refuseToken = true;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const setup = await setUp({ ha, timings: { refusedWaitMs: 300 } });
    await subscribed(setup);
    await waitUntil(() => ha.connections === 1);
    await waitUntil(() => error.mock.calls.some((c) => String(c[0]).includes('Home Assistant refused the token')));
    // While it waits, the source keeps running and doesn't connect again.
    await sleep(150);
    expect(setup.core.live.running('homeassistant')).toBe(true);
    expect(ha.connections).toBe(1);
    // After the wait it returns; the framework starts it again after its own backoff.
    await waitUntil(() => !setup.core.live.running('homeassistant'));
    setup.core.clock.advance(1_000);
    await waitUntil(() => ha.connections === 2);
  });

  it('stops waiting at once when nobody is subscribed any more', async () => {
    const ha = await fakeHomeAssistant();
    ha.refuseToken = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const setup = await setUp({ ha, timings: { refusedWaitMs: 60_000 } });
    const socket = await subscribed(setup);
    await waitUntil(() => ha.connections === 1);
    await sleep(50);
    socket.close();
    setup.core.clock.advance(60_000);
    await waitUntil(() => !setup.core.live.running('homeassistant'), 1_000);
  });

  it('returns when Home Assistant closes the connection, and connects again', async () => {
    const setup = await setUp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const socket = await subscribed(setup);
    await nextEntity(socket, 'light.kitchen');
    setup.ha.dropConnections();
    await waitUntil(() => !setup.core.live.running('homeassistant'));
    setup.core.clock.advance(1_000);
    await waitUntil(() => setup.ha.open === 1);
    await waitUntil(() => setup.ha.subscribedIds().length === 1);
    const count = received(socket, 'light.kitchen').length;
    setup.ha.setState('light.kitchen', { state: 'off', attributes: {} });
    expect((await nextEntity(socket, 'light.kitchen', count)).state).toBe('off');
  });

  it('closes its connection when the source stops', async () => {
    const setup = await setUp();
    const socket = await subscribed(setup);
    await nextEntity(socket, 'light.kitchen');
    socket.close();
    setup.core.clock.advance(60_000);
    await waitUntil(() => setup.ha.open === 0);
  });

  it('refuses plain http to an address outside the home network without connecting', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const setup = await setUp({ secrets: { HOMEASSISTANT_URL: 'http://ha.example.com:8123' } });
    const opened = watchConnections();
    await subscribed(setup);
    await waitUntil(() => error.mock.calls.some((c) => String(c[0]).includes('plain http://')));
    await sleep(100);
    expect(opened.filter((url) => url.includes('ha.example.com'))).toEqual([]);
    expect(setup.core.live.running('homeassistant')).toBe(true);
  });
});
