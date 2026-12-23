import { validateModules } from '@housekey/core';
import { describe, expect, it } from 'vitest';
import { actionsOf, checkAction } from '../src/allowlist.js';
import { pathHint, readConfig, type Connection } from '../src/config.js';
import { applyDiff, cleanAttributes, entityMessage, MAX_ENTITY_BYTES } from '../src/entity.js';
import { homeAssistant } from '../src/index.js';

const TOKEN = 'secret-token-value';

describe('options', () => {
  it('defaults to one group, home, with the label housekey', () => {
    const module = homeAssistant();
    expect(module.id).toBe('homeassistant');
    expect(module.permissions.map((p) => p.id)).toEqual(['homeassistant.home', 'homeassistant.home.secure']);
    expect(module.live?.topics).toEqual([expect.objectContaining({ id: 'homeassistant.home', permission: 'homeassistant.home' })]);
    expect(module.secrets?.map((s) => [s.id, s.optional ?? false])).toEqual([
      ['HOMEASSISTANT_URL', false],
      ['HOMEASSISTANT_TOKEN', false],
      ['HOMEASSISTANT_NOTIFY_SECRET', true],
    ]);
    expect(module.jobs?.map((j) => [j.id, j.every])).toEqual([['refresh', 10]]);
    expect(() => validateModules([module])).not.toThrow();
  });

  it('makes permissions and a topic per group, with the group name', () => {
    const module = homeAssistant({
      groups: { home: { label: 'housekey', name: 'Home' }, garden: { entities: ['light.porch'], name: { en: 'Garden', nl: 'Tuin' } } },
    });
    expect(module.permissions.map((p) => p.id)).toEqual(['homeassistant.home', 'homeassistant.home.secure', 'homeassistant.garden', 'homeassistant.garden.secure']);
    expect(module.permissions[2]!.label).toEqual({ en: 'Garden: devices', nl: 'Tuin: apparaten' });
    expect(module.live?.topics.map((t) => t.id)).toEqual(['homeassistant.home', 'homeassistant.garden']);
    expect(() => validateModules([module])).not.toThrow();
  });

  it('names every problem with the options', () => {
    const wrong = () =>
      homeAssistant({
        groups: {
          Home: { label: 'housekey', name: 'Home' },
          garden: { label: 'Housekey Garden', name: '' },
          porch: { name: 'Porch' },
          shed: { entities: ['not an entity'], secure: 'switch.gate', name: 'Shed', colour: 'red' } as never,
        },
      });
    expect(wrong).toThrow(TypeError);
    const message = (() => {
      try {
        wrong();
      } catch (error) {
        return (error as Error).message;
      }
      return '';
    })();
    expect(message).toContain('group id "Home"');
    expect(message).toContain('groups.garden.label must be a Home Assistant label id');
    expect(message).toContain('groups.garden.name');
    expect(message).toContain('groups.porch needs a label, entities or both');
    expect(message).toContain('groups.shed.entities');
    expect(message).toContain('groups.shed.secure must be a list of entity ids');
    expect(message).toContain('groups.shed has an unknown option "colour"');
    expect(() => homeAssistant({ groups: {} })).toThrow(/at least one group/);
    expect(() => homeAssistant({ group: {} } as never)).toThrow(/unknown option "group"/);
    expect(() => homeAssistant({ groups: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`g${i}`, { label: 'x', name: 'X' }])) })).toThrow(/at most 16 groups/);
  });
});

describe('the address', () => {
  const config = (url: string) => readConfig({ HOMEASSISTANT_URL: url, HOMEASSISTANT_TOKEN: TOKEN });

  it('derives the WebSocket address, with a path prefix', () => {
    expect(config('https://ha.example.com')).toEqual({ base: 'https://ha.example.com', websocket: 'wss://ha.example.com/api/websocket', token: TOKEN });
    expect(config('https://ha.example.com:8443/')).toMatchObject({ base: 'https://ha.example.com:8443', websocket: 'wss://ha.example.com:8443/api/websocket' });
    expect(config('https://example.com/ha/')).toMatchObject({ base: 'https://example.com/ha', websocket: 'wss://example.com/ha/api/websocket' });
    expect(config('wss://ha.example.com/api/websocket')).toMatchObject({ base: 'https://ha.example.com', websocket: 'wss://ha.example.com/api/websocket' });
    expect(config(' https://ha.example.com/api ')).toMatchObject({ base: 'https://ha.example.com' });
  });

  it('accepts plain http only for private addresses and .local names', () => {
    for (const url of ['http://192.168.1.20:8123', 'http://10.0.0.2:8123', 'http://127.0.0.1:8123', 'http://[fd00::12]:8123', 'http://homeassistant.local:8123', 'ws://homeassistant.local:8123']) {
      expect(config(url), url).toMatchObject({ websocket: expect.stringMatching(/^ws:\/\//) });
    }
    for (const url of ['http://ha.example.com', 'http://203.0.113.5:8123', 'http://homeassistant', 'http://local', 'http://evil.local.example.com', 'ws://ha.example.com']) {
      expect(config(url), url).toEqual({ problem: expect.stringContaining('plain http://') });
    }
    expect((config('http://ha.example.com') as { problem: string }).problem).toMatch(/IP address, such as http:\/\/192\.168\.1\.20:8123$/);
  });

  it('points at a pasted page path when the connection fails', () => {
    expect(pathHint(config('https://ha.example.com/lovelace/0') as Connection)).toBe('; HOMEASSISTANT_URL ends in /lovelace/0: leave that out unless a proxy in front of Home Assistant needs it');
    expect(pathHint(config('https://ha.example.com/') as Connection)).toBe('');
  });

  it('refuses other addresses without repeating them', () => {
    const problems = ['ftp://ha.example.com', 'https://user:hunter2@ha.example.com', 'https://ha.example.com/?x=1', 'not a url', ''].map((url) => config(url));
    for (const problem of problems) expect(problem).toEqual({ problem: expect.any(String) });
    expect(JSON.stringify(problems)).not.toContain('hunter2');
    expect(readConfig({ HOMEASSISTANT_URL: 'https://ha.example.com', HOMEASSISTANT_TOKEN: ' ' })).toEqual({ problem: 'HOMEASSISTANT_TOKEN is empty' });
  });
});

describe('the allowlist', () => {
  it('allows the listed actions with typed data', () => {
    expect(checkAction('light', 'turn_on', { brightness: 200, rgb_color: [255, 0, 10], transition: 1.5 }, '', false)).toEqual({ secure: false, data: { brightness: 200, rgb_color: [255, 0, 10], transition: 1.5 } });
    expect(checkAction('light', 'toggle', undefined, null, false)).toEqual({ secure: false, data: {} });
    expect(checkAction('fan', 'set_percentage', { percentage: 50 }, '', false)).toMatchObject({ secure: false });
    expect(checkAction('climate', 'set_hvac_mode', { hvac_mode: 'heat' }, '', false)).toMatchObject({ secure: false });
    expect(checkAction('media_player', 'volume_set', { volume_level: 0.4 }, '', false)).toMatchObject({ secure: false });
    expect(checkAction('alarm_control_panel', 'alarm_disarm', { code: '1234' }, '', false)).toMatchObject({ secure: true, data: { code: '1234' } });
    expect(checkAction('scene', 'turn_on', {}, '', false)).toMatchObject({ secure: false });
    expect(checkAction('input_select', 'select_option', { option: 'Away' }, '', false)).toMatchObject({ secure: false });
  });

  it('allows the fan and swing modes of climate, each with its own field only', () => {
    expect(checkAction('climate', 'set_fan_mode', { fan_mode: 'low' }, '', false)).toEqual({ secure: false, data: { fan_mode: 'low' } });
    expect(checkAction('climate', 'set_swing_mode', { swing_mode: 'vertical' }, '', false)).toEqual({ secure: false, data: { swing_mode: 'vertical' } });
    expect(checkAction('climate', 'set_swing_horizontal_mode', { swing_horizontal_mode: 'on' }, '', false)).toEqual({ secure: false, data: { swing_horizontal_mode: 'on' } });
    expect(checkAction('climate', 'set_swing_mode', { swing_mode: 'on' }, '', true)).toMatchObject({ secure: true });
    const reason = (action: string, data?: unknown) => {
      const result = checkAction('climate', action, data, '', false);
      return 'reason' in result ? result.reason : 'allowed';
    };
    expect(reason('set_swing_mode', { swing_mode: 'on', entity_id: 'lock.front_door' })).toBe('unknown_key');
    expect(reason('set_swing_mode', { swing_horizontal_mode: 'on' })).toBe('unknown_key');
    expect(reason('set_swing_horizontal_mode', { swing_mode: 'on' })).toBe('unknown_key');
    expect(reason('set_swing_mode', {})).toBe('missing_key');
    expect(reason('set_swing_horizontal_mode')).toBe('missing_key');
    expect(reason('set_swing_mode', { swing_mode: '' })).toBe('invalid_value');
    expect(reason('set_swing_horizontal_mode', { swing_horizontal_mode: 'x'.repeat(256) })).toBe('invalid_value');
    expect(reason('set_swing_mode', { swing_mode: 3 })).toBe('invalid_value');
    expect(reason('set_aux_heat', { aux_heat: true })).toBe('unknown_action');
  });

  it('refuses everything else with a reason', () => {
    const reason = (domain: string, action: unknown, data?: unknown) => {
      const result = checkAction(domain, action, data, '', false);
      return 'reason' in result ? result.reason : 'allowed';
    };
    expect(reason('sensor', 'turn_on')).toBe('read_only');
    expect(reason('camera', 'snapshot')).toBe('read_only');
    expect(reason('todo', 'add_item')).toBe('read_only');
    expect(reason('light', 'flash')).toBe('unknown_action');
    expect(reason('light', 'toString')).toBe('unknown_action');
    expect(reason('light', 42)).toBe('unknown_action');
    expect(reason('light', 'turn_on', { entity_id: 'lock.front_door' })).toBe('unknown_key');
    expect(reason('light', 'turn_on', { brightness: 300 })).toBe('invalid_value');
    expect(reason('light', 'turn_on', { brightness: 20.5 })).toBe('invalid_value');
    expect(reason('light', 'turn_on', { brightness: '200' })).toBe('invalid_value');
    expect(reason('light', 'turn_on', { rgb_color: [255, 0] })).toBe('invalid_value');
    expect(reason('light', 'turn_on', [])).toBe('invalid_data');
    expect(reason('switch', 'turn_on', { brightness: 1 })).toBe('unknown_key');
    expect(reason('fan', 'set_percentage', {})).toBe('missing_key');
    expect(reason('fan', 'set_direction', { direction: 'up' })).toBe('invalid_value');
    expect(reason('script', 'turn_on', { variables: {} })).toBe('unknown_key');
    expect(reason('lock', 'unlock', { code: 1234 })).toBe('invalid_value');
    expect(reason('light', 'turn_on', JSON.parse('{"__proto__": {"x": 1}}'))).toBe('unknown_key');
  });

  it('makes locks, the alarm and covers that let someone in secure', () => {
    expect(actionsOf('lock', '', false)).toEqual({ actions: ['lock'], secureActions: ['unlock', 'open'] });
    expect(actionsOf('alarm_control_panel', '', false).secureActions).toEqual(['alarm_disarm']);
    for (const deviceClass of ['garage', 'gate', 'door', null]) {
      const { actions, secureActions } = actionsOf('cover', deviceClass, false);
      expect(actions).toEqual(['stop_cover']);
      expect(secureActions).toEqual(expect.arrayContaining(['open_cover', 'close_cover', 'set_cover_position']));
      expect(checkAction('cover', 'set_cover_position', { position: 100 }, deviceClass, false)).toMatchObject({ secure: true });
    }
    for (const deviceClass of ['blind', 'shutter', '']) {
      expect(actionsOf('cover', deviceClass, false).secureActions).toEqual([]);
      expect(checkAction('cover', 'open_cover', {}, deviceClass, false)).toMatchObject({ secure: false });
    }
    expect(actionsOf('sensor', '', false)).toEqual({ actions: [], secureActions: [] });
    expect(actionsOf('constructor', '', false)).toEqual({ actions: [], secureActions: [] });
  });

  it('makes every action of an entity a group marks as secure secure', () => {
    expect(actionsOf('switch', '', true)).toEqual({ actions: [], secureActions: ['turn_on', 'turn_off', 'toggle'] });
    expect(actionsOf('cover', 'blind', true).actions).toEqual([]);
    expect(checkAction('script', 'turn_on', undefined, '', true)).toMatchObject({ secure: true });
    expect(checkAction('button', 'press', undefined, '', false)).toMatchObject({ secure: false });
  });
});

describe('attributes', () => {
  it('leaves out names that can carry a credential, at any depth', () => {
    const cleaned = cleanAttributes(
      {
        friendly_name: 'Door camera',
        access_token: 'abc',
        entity_picture: '/api/camera_proxy/camera.door?token=abc',
        entity_picture_local: '/api/media_player_proxy/x?token=abc&cache=1',
        Refresh_Token: 'x',
        apiTokenExpiry: 3,
        brightness: 100,
        nested: { token: 'x', keep: 1, deeper: [{ id_token: 'y', ok: true }] },
      },
      TOKEN,
    );
    expect(cleaned).toEqual({ brightness: 100, nested: { keep: 1, deeper: [{ ok: true }] } });
  });

  it('leaves out texts that carry a token or the Home Assistant token itself', () => {
    const cleaned = cleanAttributes(
      { media_image: 'https://ha.example.com/api/x?width=3&token=abc', stream: '/api/hls/x?authSig=1', note: `see ${TOKEN}`, list: ['a', `x${TOKEN}`], title: 'Song' },
      TOKEN,
    );
    expect(cleaned).toEqual({ list: ['a'], title: 'Song' });
  });

  it('leaves out passwords, secrets, API keys and URLs with a user name and password', () => {
    const cleaned = cleanAttributes(
      {
        password: 'x',
        rtsp_Password: 'x',
        client_secret: 'x',
        api_key: 'x',
        ApiKey: 'x',
        still_image_url: 'rtsp://admin:hunter2@192.168.1.30/stream',
        source: ' http://bob@camera.local/x',
        email: 'alice@example.com',
        mailto: 'mailto:alice@example.com',
        stream: 'rtsp://192.168.1.30/stream?user=@x',
      },
      TOKEN,
    );
    expect(cleaned).toEqual({ email: 'alice@example.com', mailto: 'mailto:alice@example.com', stream: 'rtsp://192.168.1.30/stream?user=@x' });
  });

  it('keeps a published entity within 32 KB by leaving out the largest attributes', () => {
    const state = { s: 'on', a: { friendly_name: 'Big', huge: 'x'.repeat(40_000), small: 1, medium: 'y'.repeat(1_000) }, lc: 1 };
    const { entity, trimmed } = entityMessage('sensor.big', { groups: ['home'], area: null, secure: false }, state, TOKEN);
    expect(trimmed).toEqual(['huge']);
    expect(entity.attributes).toEqual({ small: 1, medium: 'y'.repeat(1_000) });
    expect(new TextEncoder().encode(JSON.stringify(entity)).byteLength).toBeLessThanOrEqual(MAX_ENTITY_BYTES);
  });

  it('applies changes in the compressed format', () => {
    const state = { s: 'on', a: { brightness: 100, effect: 'none' }, lc: 1 };
    expect(applyDiff(state, { '+': { s: 'off', lc: 2, a: { brightness: 0 } }, '-': { a: ['effect'] } })).toEqual({ s: 'off', a: { brightness: 0 }, lc: 2 });
    expect(applyDiff(state, { '+': { lu: 3, a: { color: 'red' } } })).toEqual({ s: 'on', a: { brightness: 100, effect: 'none', color: 'red' }, lc: 1, lu: 3 });
    expect(Object.getPrototypeOf(applyDiff(state, JSON.parse('{"+": {"a": {"__proto__": {"polluted": true}}}}')).a)).toBe(Object.prototype);
  });
});
