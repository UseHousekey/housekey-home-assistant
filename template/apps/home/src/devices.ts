// EXAMPLE app: what the home app makes of the entities on the live topics. No DOM here, so the
// tests in ../test can check it.
import type { HomeAssistantEntity } from '@housekey/home-assistant';

export type Entity = HomeAssistantEntity;

/** How a tile looks and which controls it gets. */
export type Kind = 'light' | 'toggle' | 'cover' | 'climate' | 'media' | 'lock' | 'alarm' | 'run' | 'value';

const GROUP_PERMISSION = /^homeassistant\.([a-z][a-z0-9]*)$/;
const TOGGLES = new Set(['switch', 'input_boolean', 'fan', 'humidifier', 'siren']);
const RUNS = new Set(['scene', 'script', 'button', 'input_button']);

/** The module's groups this person may see: one per `homeassistant.<group>` permission. */
export function groupsOf(permissions: readonly string[]): string[] {
  return permissions.flatMap((p) => GROUP_PERMISSION.exec(p)?.[1] ?? []).sort();
}

const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * The `supported_features` bits Home Assistant needs for an action. The module offers what a domain
 * can do; a device that can do less (a cover that only takes a position) would refuse the rest.
 */
const FEATURES: Record<string, Record<string, number>> = {
  cover: { open_cover: 1, close_cover: 2, set_cover_position: 4, stop_cover: 8 },
  media_player: { media_pause: 1, volume_set: 4, turn_on: 128, turn_off: 256, media_play: 16384, media_play_pause: 1 | 16384 },
};

/** Whether the entity offers `action`, to anyone in the group or only with the secure permission, and the device supports it. */
export function offers(entity: Entity, action: string): boolean {
  if (!entity.actions.includes(action) && !entity.secureActions.includes(action)) return false;
  const needs = FEATURES[entity.domain]?.[action];
  const features = number(entity.attributes.supported_features);
  return needs === undefined || features === null || (features & needs) === needs;
}

export function kindOf(entity: Entity): Kind {
  const { domain } = entity;
  if (domain === 'light') return 'light';
  if (TOGGLES.has(domain)) return offers(entity, 'turn_on') || offers(entity, 'toggle') ? 'toggle' : 'value';
  if (domain === 'cover') return 'cover';
  if (domain === 'climate' || domain === 'water_heater') return 'climate';
  if (domain === 'media_player') return 'media';
  if (domain === 'lock') return 'lock';
  if (domain === 'alarm_control_panel') return 'alarm';
  if (RUNS.has(domain)) return 'run';
  return 'value';
}

const WIDE: ReadonlySet<Kind> = new Set(['cover', 'climate', 'media', 'lock', 'alarm']);

/** Wide tiles take a whole row on a phone; the rest sit two by two. */
export function isWide(entity: Entity): boolean {
  return WIDE.has(kindOf(entity));
}

/** The action a tap on a run tile sends. */
export function runAction(entity: Entity): string {
  return entity.domain === 'button' || entity.domain === 'input_button' ? 'press' : 'turn_on';
}

export function isUnavailable(entity: Entity): boolean {
  return entity.state === 'unavailable' || entity.state === 'unknown';
}

const ACTIVE = new Set(['on', 'open', 'opening', 'closing', 'unlocked', 'unlocking', 'playing', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only']);

/** Whether the tile shows as active (a light on, a door open, music playing). */
export function isActive(entity: Entity): boolean {
  if (entity.domain === 'alarm_control_panel') return entity.state.startsWith('armed') || entity.state === 'triggered';
  if (entity.domain === 'media_player') return entity.state === 'playing';
  return ACTIVE.has(entity.state);
}

/** A light that can dim: it reports a brightness, or supports a colour mode other than plain on/off. */
export function isDimmable(entity: Entity): boolean {
  const modes = entity.attributes.supported_color_modes;
  return number(entity.attributes.brightness) !== null || (Array.isArray(modes) && modes.some((m) => m !== 'onoff'));
}

/** Brightness as a percentage (1–100), or 0 when the light is off. */
export function brightnessPercent(entity: Entity): number {
  const brightness = number(entity.attributes.brightness);
  if (entity.state !== 'on' || brightness === null) return entity.state === 'on' ? 100 : 0;
  return Math.max(1, Math.round((brightness / 255) * 100));
}

/** Volume as a percentage, or null when the player doesn't report one. */
export function volumePercent(entity: Entity): number | null {
  const level = number(entity.attributes.volume_level);
  return level === null ? null : Math.round(level * 100);
}

export interface Target {
  value: number;
  min: number;
  max: number;
  step: number;
}

/** The temperature a thermostat aims for, with its limits; null when it has no single target. */
export function targetTemperature(entity: Entity): Target | null {
  const a = entity.attributes;
  const value = number(a.temperature);
  if (value === null) return null;
  const step = number(a.target_temp_step) ?? (a.temperature_unit === '°F' || a.unit_of_measurement === '°F' ? 1 : 0.5);
  return { value, min: number(a.min_temp) ?? 7, max: number(a.max_temp) ?? 35, step };
}

/** The target one step up or down, within the thermostat's limits. */
export function stepTemperature(target: Target, direction: 1 | -1): number {
  const next = Math.round((target.value + direction * target.step) / target.step) * target.step;
  return Math.min(target.max, Math.max(target.min, Number(next.toFixed(2))));
}

export interface Area {
  /** The area's name, or null for devices without an area. */
  name: string | null;
  entities: Entity[];
}

/** The entities by area: areas by name with "no area" last; in an area the half-width tiles first, so they pair up, each part by name. */
export function byArea(entities: Iterable<Entity>, locale: string): Area[] {
  const areas = new Map<string | null, Entity[]>();
  for (const entity of entities) {
    const list = areas.get(entity.area) ?? [];
    list.push(entity);
    areas.set(entity.area, list);
  }
  const compare = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' }).compare;
  return [...areas]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : compare(a, b)))
    .map(([name, list]) => ({ name, entities: list.sort((x, y) => Number(isWide(x)) - Number(isWide(y)) || compare(x.name, y.name) || compare(x.id, y.id)) }));
}

/** A number as the person's locale writes it, with at most `digits` decimals. */
export function formatNumber(value: number, locale: string, digits = 1): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
}

/** A sensor's state as text: numbers in the locale with their unit, other texts as they are. */
export function formatMeasurement(entity: Entity, locale: string): string {
  const unit = typeof entity.attributes.unit_of_measurement === 'string' ? entity.attributes.unit_of_measurement : '';
  const value = entity.state.trim() === '' ? NaN : Number(entity.state);
  if (!Number.isFinite(value)) return entity.state;
  const text = formatNumber(value, locale, Math.abs(value) >= 100 ? 0 : 1);
  if (!unit) return text;
  return unit === '%' || unit.startsWith('°') ? `${text}${unit}` : `${text} ${unit}`;
}

/** What a binary sensor's `on` and `off` mean, by its device class. */
export function binaryMeaning(entity: Entity): 'open' | 'detected' | 'wet' | 'problem' | 'plain' {
  const deviceClass = entity.attributes.device_class;
  if (deviceClass === 'door' || deviceClass === 'window' || deviceClass === 'garage_door' || deviceClass === 'opening') return 'open';
  if (deviceClass === 'motion' || deviceClass === 'occupancy' || deviceClass === 'presence' || deviceClass === 'sound' || deviceClass === 'vibration') return 'detected';
  if (deviceClass === 'moisture') return 'wet';
  if (deviceClass === 'problem' || deviceClass === 'safety' || deviceClass === 'smoke' || deviceClass === 'gas' || deviceClass === 'carbon_monoxide') return 'problem';
  return 'plain';
}

/** A state such as `not_home` or `heat_cool` as readable words, when there is no translation. */
export function humanise(state: string): string {
  const text = state.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export interface Summary {
  lightsOn: number;
  /** Locks that are not locked and entrance covers that are open: what someone may want to know first. */
  attention: Entity[];
}

export function summarise(entities: Iterable<Entity>): Summary {
  let lightsOn = 0;
  const attention: Entity[] = [];
  for (const entity of entities) {
    if (entity.domain === 'light' && entity.state === 'on') lightsOn++;
    else if (entity.domain === 'lock' && (entity.state === 'unlocked' || entity.state === 'open' || entity.state === 'jammed')) attention.push(entity);
    else if (entity.domain === 'cover' && entity.secureActions.includes('open_cover') && entity.state !== 'closed' && !isUnavailable(entity)) attention.push(entity);
  }
  return { lightsOn, attention };
}

/** A fresh id for one secure action; resent unchanged only when retrying that same action. */
export function newRequestId(): string {
  return crypto.randomUUID();
}
