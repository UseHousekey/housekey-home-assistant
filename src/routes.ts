import type { HkDb, ModuleContext, ModuleRouter, SecretRouteContext } from '@housekey/core';
import { checkAction } from './allowlist.js';
import { hostOf, readConfig, type Connection } from './config.js';
import { ENTITY_ID, secureEntities, type Group } from './options.js';
import { claimRequest, findEntity, logAction, readLog, releaseRequest, type Limits } from './store.js';

const LIMITS: Limits = { secure: 10, all: 60 };
export const CALL_TIMEOUT_MS = 12_000;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/;
const NOTIFY_TITLE = 'Home Assistant';

type Result = 'ok' | 'timeout' | 'unreachable' | 'token_refused' | 'refused' | 'failed';

/** The REST call, within `timeoutMs`. The answer's body is never passed on. */
async function callService(config: Connection, domain: string, action: string, entity: string, data: Record<string, unknown>, timeoutMs: number): Promise<{ result: Result; status?: number }> {
  let response: Response;
  try {
    response = await fetch(`${config.base}/api/services/${domain}/${action}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data, entity_id: entity }),
      // A redirect could take the token to another address.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = (error as Error).name;
    return { result: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable' };
  }
  await response.body?.cancel().catch(() => {});
  const status = response.status;
  if (response.ok) return { result: 'ok' };
  if (status === 401 || status === 403) return { result: 'token_refused', status };
  if (status >= 400 && status < 500) return { result: 'refused', status };
  if (status >= 500) return { result: 'failed', status };
  return { result: 'unreachable', status };
}

function answer(c: ModuleContext, call: { result: Result; status?: number }, config: Connection, what: string, timeoutMs: number): Response {
  switch (call.result) {
    case 'ok':
      return c.json({ ok: true });
    case 'timeout':
      return c.error(504, 'homeassistant_timeout', `Home Assistant did not answer within ${Math.round(timeoutMs / 1000)} seconds; the action may still have happened.`);
    case 'token_refused':
      console.error('homeassistant: Home Assistant refused the token for an action. Make a new long-lived access token for the Housekey user and set HOMEASSISTANT_TOKEN to it.');
      return c.error(502, 'homeassistant_unavailable', 'Home Assistant refused the token.', { reason: 'token_refused' });
    case 'refused':
      return c.error(502, 'homeassistant_unavailable', 'Home Assistant refused the action.', { reason: 'refused' });
    case 'failed':
      console.warn(`homeassistant: Home Assistant answered ${call.status} to ${what}; its own log says why`);
      return c.error(502, 'homeassistant_unavailable', 'Home Assistant could not carry out the action.', { reason: 'failed' });
    case 'unreachable':
      console.warn(`homeassistant: could not reach Home Assistant at ${hostOf(config)} for an action${call.status ? ` (it answered ${call.status})` : ''}`);
      return c.error(502, 'homeassistant_unavailable', 'Home Assistant could not be reached.', { reason: 'unreachable' });
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function unconfigured(c: SecretRouteContext, problem: string): Response {
  console.error(`homeassistant: ${problem}.`);
  return c.error(503, 'module_unconfigured', 'The Home Assistant address is not usable; the server log says why.');
}

/** What a person holds: the groups they may use, and those they may also use secure actions in. */
function access(c: ModuleContext, groups: readonly Group[]): { use: Set<string>; secure: Set<string> } {
  const held = new Set(c.person.permissions);
  const use = new Set(groups.filter((g) => held.has(g.permission)).map((g) => g.id));
  const secure = new Set(groups.filter((g) => use.has(g.id) && held.has(g.securePermission)).map((g) => g.id));
  return { use, secure };
}

async function knownEntity(db: HkDb, id: unknown) {
  return typeof id === 'string' && ENTITY_ID.test(id) ? findEntity(db, id) : null;
}

export function routes(r: ModuleRouter, groups: readonly Group[], timeoutMs: number): void {
  const marked = secureEntities(groups);
  r.post('/call', { permission: 'signed-in' }, async (c) => {
    const body = await c.readJson<unknown>({ maxBytes: 16 * 1024 });
    if (!isObject(body)) return c.error(400, 'invalid_body', 'Send { "entity": "light.kitchen", "action": "turn_on", "data": { … } }.', { reason: 'not_an_object' });
    const { use, secure } = access(c, groups);
    const entity = await knownEntity(c.db, body.entity);
    const inGroups = entity?.groups.filter((g) => use.has(g)) ?? [];
    if (!entity || inGroups.length === 0) return c.error(404, 'unknown_entity', 'No such device in your groups.');
    const check = checkAction(entity.domain, body.action, body.data, entity.deviceClass, marked.has(entity.id));
    if ('reason' in check) return c.error(400, 'invalid_body', check.message, { reason: check.reason });
    const action = body.action as string;
    const config = readConfig(c.secrets);
    if ('problem' in config) return unconfigured(c, config.problem);
    let requestId: string = crypto.randomUUID();
    if (check.secure) {
      if (!inGroups.some((g) => secure.has(g))) return c.error(403, 'forbidden', `${action} on ${entity.id} needs the group's .secure permission.`, { reason: 'secure_permission' });
      const given = body.requestId;
      if (typeof given !== 'string' || !REQUEST_ID.test(given)) {
        return c.error(400, 'invalid_body', 'A secure action needs a requestId: 8 to 128 letters, digits, - or _, such as crypto.randomUUID().', { reason: 'request_id' });
      }
      requestId = given;
    }
    // A code sent with a non-secure action, such as arming the alarm, is checked by Home Assistant, so
    // without the secure limit and log anyone in the group could try codes until one works.
    const guarded = check.secure || Object.hasOwn(check.data, 'code');
    const claim = await claimRequest(c.db, c.person.id, requestId, guarded, Date.now(), LIMITS);
    if (claim === 'repeated') {
      return c.error(409, 'duplicate_request', 'This requestId reached Home Assistant already, so nothing was done again. Show the state from the live topic; use a new requestId for a new action.');
    }
    if (claim === 'too_many') {
      const refused = c.error(429, 'rate_limited', `At most ${LIMITS.all} actions a minute, of which ${LIMITS.secure} secure ones or ones with a code.`);
      return new Response(refused.body, { status: 429, headers: [...refused.headers, ['Retry-After', '60']] });
    }
    const call = await callService(config, entity.domain, action, entity.id, check.data, timeoutMs);
    if (call.result !== 'ok' && call.result !== 'timeout') await releaseRequest(c.db, c.person.id, requestId, crypto.randomUUID());
    if (guarded) await logAction(c.db, { at: Date.now(), personId: c.person.id, entity, action, result: call.result });
    return answer(c, call, config, `${action} on ${entity.id}`, timeoutMs);
  });

  r.get('/log', { permission: 'signed-in' }, async (c) => {
    const { secure } = access(c, groups);
    if (secure.size === 0) return c.error(403, 'forbidden', 'The log is for people with a .secure permission.');
    return c.json({ entries: await readLog(c.db, secure) });
  });

  r.post('/notify', { secret: 'HOMEASSISTANT_NOTIFY_SECRET' }, async (c) => {
    const body = await c.readJson<unknown>({ maxBytes: 32 * 1024 });
    if (!isObject(body)) return c.error(400, 'invalid_body', 'Send { "message": "…", "title": "…", "target": ["home"] }.', { reason: 'not_an_object' });
    // Home Assistant's RESTful notify puts extra fields at the top level, a rest_command can nest them in
    // data; a template that has no value for a field renders it as an empty text.
    const data = isObject(body.data) ? body.data : {};
    const given = (value: unknown) => (value === '' || value === null ? undefined : value);
    const field = (name: string) => given(data[name]) ?? given(body[name]);
    const message = body.message;
    if (typeof message !== 'string' || message.trim() === '') return c.error(400, 'invalid_body', 'message must be a non-empty text.', { reason: 'message' });
    const titled = typeof body.title === 'string' && body.title.trim() !== '';
    const title = titled ? (body.title as string).trim() : NOTIFY_TITLE;

    const byId = new Map(groups.map((g) => [g.id, g]));
    const permissions = new Set<string>();
    const target = given(body.target) === undefined ? [] : Array.isArray(body.target) ? body.target : [body.target];
    for (const item of target) {
      const [id, secure, ...rest] = typeof item === 'string' ? item.trim().split('.') : [];
      const group = byId.get(id ?? '');
      if (!group || rest.length > 0 || (secure !== undefined && secure !== 'secure')) {
        return c.error(400, 'invalid_body', `Unknown target ${JSON.stringify(item)}; use a group id (${[...byId.keys()].join(', ')}), optionally with .secure.`, { reason: 'unknown_target' });
      }
      permissions.add(secure ? group.securePermission : group.permission);
    }
    const entityId = field('entity');
    const givenTag = field('tag');
    let tag = typeof givenTag === 'string' && givenTag.trim() !== '' ? givenTag : undefined;
    if (entityId !== undefined) {
      const entity = await knownEntity(c.db, entityId);
      if (!entity) return c.error(400, 'invalid_body', `Unknown entity ${JSON.stringify(entityId)}: it has no label or entities entry of a group.`, { reason: 'unknown_entity' });
      if (target.length === 0) for (const g of entity.groups) if (byId.has(g)) permissions.add(byId.get(g)!.permission);
      tag ??= entity.id;
    }
    if (target.length === 0 && entityId === undefined) for (const g of groups) permissions.add(g.permission);
    const url = field('url');
    if (url !== undefined && (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//') || url.length > 512)) {
      return c.error(400, 'invalid_body', 'data.url must be a path on this Housekey, such as /apps/home/.', { reason: 'url' });
    }
    try {
      const result = await c.notify({
        title: title.slice(0, 120),
        body: message.slice(0, 1000),
        ...(typeof url === 'string' ? { url } : {}),
        // Without a title every notification would share the default one, and so replace each other.
        tag: (tag ?? (titled ? title : message.trim())).slice(0, 64),
        to: { permissions: [...permissions] },
      });
      return c.json(result);
    } catch (error) {
      if (error instanceof TypeError) return c.error(400, 'invalid_body', `The notification was refused: ${error.message}`, { reason: 'notification' });
      throw error;
    }
  });
}
