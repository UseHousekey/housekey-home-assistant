import { actionsOf } from './allowlist.js';

/** An entity as apps receive it on the live topics. */
export interface HomeAssistantEntity {
  /** The entity id, such as `light.kitchen`. */
  id: string;
  /** The part before the dot: `light`, `sensor`, `cover` … */
  domain: string;
  /** Home Assistant's friendly name, or the entity id. */
  name: string;
  /** The area's name, from the entity or its device; `null` when it has none. */
  area: string | null;
  /** Home Assistant's state: `on`, `off`, `21.5`, `unavailable` … */
  state: string;
  /** When the state last changed, as an ISO 8601 time. */
  changed: string;
  /** Home Assistant's attributes, without any that may carry a credential. */
  attributes: Record<string, unknown>;
  /** Actions anyone with the group's permission may call. */
  actions: string[];
  /** Actions that need the group's `.secure` permission and a `requestId`. */
  secureActions: string[];
}

/** One entity's state in Home Assistant's compressed form (`subscribe_entities`). */
export interface CompressedState {
  s: string;
  a: Record<string, unknown>;
  lc: number;
  lu?: number;
}

/** What the registries say about an entity that belongs to at least one group. */
export interface EntityInfo {
  groups: string[];
  area: string | null;
  /** A group marks it as secure: all its actions need the secure rules. */
  secure: boolean;
}

export const MAX_ENTITY_BYTES = 32 * 1024;

/**
 * Attribute names that can carry a credential: camera and media player pictures carry a token in their
 * URL, and some integrations show a password, secret or API key.
 */
function isDeniedName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith('entity_picture') || /token|password|passwd|secret|api_?key/.test(lower);
}

/**
 * A text that looks like a URL with a credential in it: a token in the query, such as
 * `/api/camera_proxy/camera.door?token=…`, or a user name and password, such as `rtsp://admin:pw@…`.
 */
function carriesToken(text: string): boolean {
  return /[?&#;](access_)?token=/i.test(text) || /\bauthsig=/i.test(text) || /^[a-z][a-z0-9+.-]*:\/\/[^/@\s]*@/i.test(text.trim());
}

function clean(value: unknown, secret: string, depth: number): unknown {
  if (typeof value === 'string') return carriesToken(value) || value.includes(secret) ? undefined : value;
  if (typeof value !== 'object' || value === null) return value;
  if (depth > 8) return undefined;
  if (Array.isArray(value)) return value.map((item) => clean(item, secret, depth + 1)).filter((item) => item !== undefined);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (isDeniedName(key) || key === '__proto__') continue;
    const kept = clean(item, secret, depth + 1);
    if (kept !== undefined) out[key] = kept;
  }
  return out;
}

/**
 * The attributes apps may see: without names that can carry a credential (at any depth), without texts
 * that look like a URL with a token or contain the Home Assistant token itself, and without
 * `friendly_name`, which is the entity's `name`.
 */
export function cleanAttributes(attributes: Record<string, unknown>, token: string): Record<string, unknown> {
  const { friendly_name: _name, ...rest } = attributes;
  return clean(rest, token || '\u0000', 0) as Record<string, unknown>;
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

/**
 * The published entity, at most 32 KB as JSON: the largest attributes are left out until it fits.
 * `trimmed` lists what was left out.
 */
export function entityMessage(id: string, info: EntityInfo, state: CompressedState, token: string): { entity: HomeAssistantEntity; trimmed: string[] } {
  const domain = id.slice(0, id.indexOf('.'));
  const friendly = state.a.friendly_name;
  const deviceClass = typeof state.a.device_class === 'string' ? state.a.device_class : '';
  const entity: HomeAssistantEntity = {
    id,
    domain,
    name: typeof friendly === 'string' && friendly.trim() !== '' && !friendly.includes(token) ? friendly : id,
    area: info.area,
    state: typeof state.s === 'string' && !state.s.includes(token) ? state.s : '',
    changed: Number.isFinite(state.lc) ? new Date(Math.round(state.lc * 1000)).toISOString() : '',
    attributes: cleanAttributes(state.a, token),
    ...actionsOf(domain, deviceClass, info.secure),
  };
  const trimmed: string[] = [];
  if (bytes(entity) > MAX_ENTITY_BYTES) {
    const bySize = Object.keys(entity.attributes).sort((a, b) => bytes(entity.attributes[b]) - bytes(entity.attributes[a]));
    for (const key of bySize) {
      delete entity.attributes[key];
      trimmed.push(key);
      if (bytes(entity) <= MAX_ENTITY_BYTES) break;
    }
    if (bytes(entity) > MAX_ENTITY_BYTES) entity.state = '';
  }
  return { entity, trimmed };
}

/** The device class a state reports: `''` when it has none. */
export function deviceClassOf(state: CompressedState | undefined): string | null {
  if (!state) return null;
  return typeof state.a.device_class === 'string' ? state.a.device_class : '';
}

/** Applies a `subscribe_entities` change (`{ "+": …, "-": … }`) to a kept state. */
export function applyDiff(state: CompressedState, diff: { '+'?: Partial<CompressedState>; '-'?: { a?: string[] } }): CompressedState {
  const next: CompressedState = { ...state, a: { ...state.a } };
  const plus = diff['+'];
  if (plus) {
    if (typeof plus.s === 'string') next.s = plus.s;
    if (typeof plus.lc === 'number') next.lc = plus.lc;
    if (typeof plus.lu === 'number') next.lu = plus.lu;
    if (plus.a && typeof plus.a === 'object') for (const [key, value] of Object.entries(plus.a)) if (key !== '__proto__') next.a[key] = value;
  }
  for (const name of diff['-']?.a ?? []) delete next.a[name];
  return next;
}
