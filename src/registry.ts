import type { EntityInfo } from './entity.js';
import { ENTITY_ID, secureEntities, type Group } from './options.js';
import { CommandFailed, type HomeAssistantSocket } from './socket.js';

interface DisplayEntity {
  ei?: unknown;
  di?: unknown;
  ai?: unknown;
  lb?: unknown;
  ec?: unknown;
  hb?: unknown;
}

interface Device {
  id?: unknown;
  area_id?: unknown;
  labels?: unknown;
}

interface Area {
  area_id?: unknown;
  name?: unknown;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** A registry a non-admin user may not read is left out with a warning; labels then only work on entities. */
async function optional<T>(ha: HomeAssistantSocket, command: string, warned: Set<string>): Promise<T[]> {
  try {
    const result = await ha.command(command);
    return Array.isArray(result) ? (result as T[]) : [];
  } catch (error) {
    if (!(error instanceof CommandFailed)) throw error;
    if (!warned.has(command)) {
      warned.add(command);
      console.warn(`homeassistant: Home Assistant refused ${command} (${error.code}), so ${command.includes('device') ? 'labels on devices are not seen; put them on the entities' : 'areas have no names'}`);
    }
    return [];
  }
}

/**
 * Reads the entity, device and area registries and works out which entities belong to which groups. A
 * label on a device takes its entities that are not hidden and have no entity category (so not its
 * configuration and diagnostic entities, such as a restart button); a label on an entity takes that
 * entity whatever it is. Entities listed in a group's `entities` belong to it even when the registry
 * doesn't know them (entities made in YAML without a unique id).
 */
export async function readMapping(ha: HomeAssistantSocket, groups: readonly Group[], warned: Set<string>): Promise<Map<string, EntityInfo>> {
  const display = (await ha.command('config/entity_registry/list_for_display')) as { entities?: unknown } | null;
  const entities = Array.isArray(display?.entities) ? (display.entities as DisplayEntity[]) : [];
  const devices = await optional<Device>(ha, 'config/device_registry/list', warned);
  const areas = await optional<Area>(ha, 'config/area_registry/list', warned);

  const areaNames = new Map<string, string>();
  for (const area of areas) {
    const id = text(area.area_id);
    if (id) areaNames.set(id, text(area.name) ?? id);
  }
  const deviceInfo = new Map<string, { area: string | null; labels: string[] }>();
  for (const device of devices) {
    const id = text(device.id);
    if (id) deviceInfo.set(id, { area: text(device.area_id), labels: strings(device.labels) });
  }
  const areaName = (id: string | null) => (id === null ? null : (areaNames.get(id) ?? id));

  const secure = secureEntities(groups);
  const mapping = new Map<string, EntityInfo>();
  const seen = new Set<string>();
  for (const entity of entities) {
    const id = text(entity.ei);
    if (!id || !ENTITY_ID.test(id)) continue;
    seen.add(id);
    const device = deviceInfo.get(text(entity.di) ?? '');
    const own = strings(entity.lb);
    const fromDevice = entity.ec === undefined || entity.ec === null ? (entity.hb === true ? [] : (device?.labels ?? [])) : [];
    const memberOf = groups.filter((g) => g.entities.has(id) || (g.label !== undefined && (own.includes(g.label) || fromDevice.includes(g.label)))).map((g) => g.id);
    if (memberOf.length > 0) mapping.set(id, { groups: memberOf, area: areaName(text(entity.ai) ?? device?.area ?? null), secure: secure.has(id) });
  }
  for (const group of groups) {
    for (const id of group.entities) {
      if (seen.has(id)) continue;
      const info = mapping.get(id) ?? { groups: [], area: null, secure: secure.has(id) };
      info.groups.push(group.id);
      mapping.set(id, info);
    }
  }
  return mapping;
}
