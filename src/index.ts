import type { HousekeyModule } from '@housekey/core';
import { createHomeAssistant, DEFAULT_TIMINGS } from './module.js';
import type { HomeAssistantOptions } from './options.js';

export { ALLOWLIST } from './allowlist.js';
export type { HomeAssistantEntity } from './entity.js';
export type { HomeAssistantGroup, HomeAssistantOptions } from './options.js';

/**
 * The Home Assistant module (id `homeassistant`): the devices with a group's label, live on the topic
 * `homeassistant.<group>`, actions through `POST /api/homeassistant/call`, and notifications from
 * Home Assistant automations through `POST /api/homeassistant/notify`.
 *
 * ```ts
 * export const modules = [homeAssistant()]; // { groups: { home: { label: 'housekey', name: 'Home' } } }
 * ```
 *
 * Throws a `TypeError` naming every problem when the options are wrong.
 */
export function homeAssistant(options?: HomeAssistantOptions): HousekeyModule {
  return createHomeAssistant(options, DEFAULT_TIMINGS);
}
