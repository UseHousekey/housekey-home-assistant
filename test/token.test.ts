import { sql } from '@housekey/core/drizzle';
import { callSecretRoute, cookieHeader, joinAs, ORIGIN } from '@housekey/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeHomeAssistant, jsonInit, NOTIFY_SECRET, received, nextEntity, setUp, sleep, waitUntil } from './support.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** Everything the console got, as one text. */
function captureConsole(): () => string {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  return () => spies.flatMap((spy) => spy.mock.calls.map((args) => args.map((a) => (a instanceof Error ? `${a.message} ${a.stack ?? ''} ${String(a.cause ?? '')}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '))).join('\n');
}

describe('the Home Assistant token', () => {
  it('never appears in a response, a published message, a notification or a log', async () => {
    const logs = captureConsole();
    const ha = await fakeHomeAssistant();
    const token = ha.token;
    ha.states.set('camera.door', {
      state: 'idle',
      attributes: { friendly_name: 'Door', access_token: token, entity_picture: `/api/camera_proxy/camera.door?token=${token}`, note: `Bearer ${token}` },
    });
    ha.entities.push({ id: 'camera.door', labels: ['housekey'] });
    const setup = await setUp({ ha });
    const bodies: string[] = [];
    const keep = async (response: Response) => {
      bodies.push(await response.clone().text(), JSON.stringify([...response.headers]));
      return response;
    };

    await setup.core.jobs.run('homeassistant', 'refresh');
    const grandma = await joinAs(setup.core, 'Grandma', { permissions: ['homeassistant.home', 'homeassistant.home.secure'] });
    const phone = await setup.core.push.subscribe(grandma);
    const socket = await setup.core.live.connect(grandma);
    socket.subscribe('homeassistant.home');
    const camera = await nextEntity(socket, 'camera.door', 0);
    expect(camera.attributes).toEqual({});

    const post = (body: unknown) => setup.core.request('/api/homeassistant/call', jsonInit(body, { ...cookieHeader(grandma.token), Origin: ORIGIN })).then(keep);
    await post({ entity: 'light.kitchen', action: 'turn_on', data: { brightness: 10 } });
    await post({ entity: 'lock.front_door', action: 'unlock', requestId: crypto.randomUUID() });
    await post({ entity: 'light.kitchen', action: 'bogus' });
    ha.serviceAnswer = () => ({ status: 500 });
    await post({ entity: 'light.kitchen', action: 'toggle' });
    ha.serviceAnswer = () => ({ status: 200, delayMs: 1_000 });
    await post({ entity: 'light.kitchen', action: 'toggle' });
    await keep(await setup.core.request('/api/homeassistant/log', { headers: cookieHeader(grandma.token) }));
    await keep(await callSecretRoute(setup.core, '/api/homeassistant/notify', { bearer: NOTIFY_SECRET, json: { message: 'The front door is open.', title: 'Door', data: { entity: 'lock.front_door' } } }));

    // Home Assistant refuses the token: the route, the job and the source log it without the value.
    ha.refuseToken = true;
    const wrong = await setUp({ ha, secrets: { HOMEASSISTANT_TOKEN: 'a-revoked-token-9f8e7d6c5b4a' } });
    await wrong.core.jobs.run('homeassistant', 'refresh');
    const bob = await joinAs(wrong.core, 'Bob', { permissions: ['homeassistant.home'] });
    await wrong.core.db.orm.run(insertKitchen);
    const refused = await wrong.core.request('/api/homeassistant/call', jsonInit({ entity: 'light.kitchen', action: 'toggle' }, { ...cookieHeader(bob.token), Origin: ORIGIN })).then(keep);
    expect(await refused.json()).toMatchObject({ error: 'homeassistant_unavailable', reason: 'token_refused' });
    const bobSocket = await wrong.core.live.connect(bob);
    bobSocket.subscribe('homeassistant.home');
    await waitUntil(() => logs().includes('Home Assistant refused the token. Make a new'));
    await sleep(50);

    const published = [...socket.frames, ...bobSocket.frames, ...setup.core.published, ...wrong.core.published];
    const notifications = [...setup.core.notified, ...(await phone.received())];
    for (const [what, text] of [
      ['responses', bodies.join('\n')],
      ['published messages', JSON.stringify(published)],
      ['notifications', JSON.stringify(notifications)],
      ['logs', logs()],
    ] as const) {
      expect(text.length, what).toBeGreaterThan(0);
      expect(text, what).not.toContain(token);
      expect(text, what).not.toContain('a-revoked-token-9f8e7d6c5b4a');
    }
    expect(received(socket, 'light.kitchen').length).toBeGreaterThan(0);
  });

  it('is not sent anywhere but the auth message and the service calls', async () => {
    const setup = await setUp();
    await setup.core.jobs.run('homeassistant', 'refresh');
    const withToken = setup.ha.received.filter((m) => JSON.stringify(m).includes(setup.ha.token));
    expect(withToken).toEqual([{ type: 'auth', access_token: setup.ha.token }]);
  });

  it('a user name and password in the address are refused without being logged', async () => {
    const logs = captureConsole();
    const ha = await fakeHomeAssistant();
    const setup = await setUp({ ha, secrets: { HOMEASSISTANT_URL: ha.url.replace('http://', 'http://owner:hunter2-password@') } });
    await setup.core.jobs.run('homeassistant', 'refresh');
    const alice = await joinAs(setup.core, 'Alice', { permissions: ['homeassistant.home'] });
    await setup.core.db.orm.run(insertKitchen);
    const res = await setup.core.request('/api/homeassistant/call', jsonInit({ entity: 'light.kitchen', action: 'toggle' }, { ...cookieHeader(alice.token), Origin: ORIGIN }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'module_unconfigured' });
    expect(logs()).toContain('must not contain a user name or password');
    expect(logs()).not.toContain('hunter2');
    expect(ha.connections).toBe(0);
  });
});

const insertKitchen = sql`INSERT INTO homeassistant_entity (entity_id, group_ids, domain, device_class) VALUES ('light.kitchen', 'home', 'light', '')`;
