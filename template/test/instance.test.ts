// Checks that src/modules.ts gives a working instance: the module's options are valid and its
// permissions are there. Change the expected permissions when you change the groups.
import { describe, expect, it } from 'vitest';
import { adminApi, cookieHeader, joinAs, makeAdmin, makeCore, ORIGIN } from '@housekey/testing';
import { modules } from '../src/modules';

describe('this instance', () => {
  it('starts with the Home Assistant module and its permissions', async () => {
    const core = await makeCore({ modules });
    const admin = await makeAdmin(core);
    const res = await adminApi(core, admin, 'GET', '/state');
    expect(res.status).toBe(200);
    const permissions = JSON.stringify(await res.json());
    expect(permissions).toContain('homeassistant.home');
    expect(permissions).toContain('homeassistant.home.secure');
    core.live.close();
  });

  it('answers that Home Assistant is not connected while its secrets are missing', async () => {
    const core = await makeCore({ modules });
    const alice = await joinAs(core, 'Alice', { permissions: ['homeassistant.home'] });
    const res = await core.request('/api/homeassistant/call', {
      method: 'POST',
      headers: { ...cookieHeader(alice.token), Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity: 'light.kitchen', action: 'turn_on' }),
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('module_unconfigured');
    core.live.close();
  });
});
