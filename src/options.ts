import type { LocalText, ModulePermission } from '@housekey/core';

export const MODULE_ID = 'homeassistant';

/** A set of devices with its own permissions and live topic. */
export interface HomeAssistantGroup {
  /**
   * A Home Assistant label id: devices and entities with this label belong to the group. The id is the
   * slug of the label's name ("Housekey garden" has the id `housekey_garden`).
   */
  label?: string;
  /** Entity ids that belong to the group without a label, such as `light.porch`. */
  entities?: readonly string[];
  /**
   * Entity ids whose every action needs the group's `.secure` permission and a `requestId`, such as a
   * switch that opens the garage door or a script that unlocks the front door. Without this, only
   * unlocking, disarming the alarm and covers of an entrance are secure.
   */
  secure?: readonly string[];
  /** Shown to the admin next to the group's permissions. */
  name: LocalText;
}

export interface HomeAssistantOptions {
  /**
   * The groups by id (`^[a-z][a-z0-9]{0,15}$`). Each group `g` gets the permissions `homeassistant.g`
   * and `homeassistant.g.secure` and the live topic `homeassistant.g`. Default:
   * `{ home: { label: 'housekey', name: 'Home' } }`.
   */
  groups?: Readonly<Record<string, HomeAssistantGroup>>;
}

export interface Group {
  id: string;
  label: string | undefined;
  entities: ReadonlySet<string>;
  secure: ReadonlySet<string>;
  name: LocalText;
  topic: string;
  permission: string;
  securePermission: string;
}

const DEFAULT_GROUPS: Readonly<Record<string, HomeAssistantGroup>> = { home: { label: 'housekey', name: 'Home' } };
const MAX_GROUPS = 16;
const GROUP_ID = /^[a-z][a-z0-9]{0,15}$/;
const LABEL_ID = /^[a-z0-9_]{1,255}$/;
export const ENTITY_ID = /^[a-z0-9_]{1,64}\.[a-z0-9_]{1,255}$/;

function isLocalText(value: unknown): value is LocalText {
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return typeof (value as Record<string, unknown>).en === 'string' && entries.every(([, text]) => typeof text === 'string' && text.trim() !== '');
}

/** The checked groups; throws one error naming every problem. */
export function readOptions(options: HomeAssistantOptions | undefined): Group[] {
  const problems: string[] = [];
  if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
    throw new TypeError('homeAssistant(): the options must be an object, such as { groups: { home: { label: "housekey", name: "Home" } } }');
  }
  for (const key of Object.keys(options ?? {})) if (key !== 'groups') problems.push(`unknown option "${key}"`);
  const given = options?.groups ?? DEFAULT_GROUPS;
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    problems.push('groups must be an object with the group ids as keys');
  }
  const groups: Group[] = [];
  const entries = typeof given === 'object' && given !== null && !Array.isArray(given) ? Object.entries(given) : [];
  if (entries.length === 0 && problems.length === 0) problems.push('groups needs at least one group');
  if (entries.length > MAX_GROUPS) problems.push(`at most ${MAX_GROUPS} groups`);
  for (const [id, group] of entries) {
    const where = `groups.${id}`;
    if (!GROUP_ID.test(id)) problems.push(`group id "${id}" must be a lower-case letter followed by at most 15 lower-case letters or digits`);
    if (typeof group !== 'object' || group === null || Array.isArray(group)) {
      problems.push(`${where} must be an object such as { label: "housekey", name: "Home" }`);
      continue;
    }
    for (const key of Object.keys(group)) if (!['label', 'entities', 'secure', 'name'].includes(key)) problems.push(`${where} has an unknown option "${key}"`);
    if (!isLocalText(group.name)) problems.push(`${where}.name must be a non-empty text, or texts per language with at least "en"`);
    if (group.label !== undefined && (typeof group.label !== 'string' || !LABEL_ID.test(group.label))) {
      problems.push(`${where}.label must be a Home Assistant label id: lower-case letters, digits and _ (the label "Housekey garden" has the id housekey_garden)`);
    }
    const isIdList = (list: unknown) => list === undefined || (Array.isArray(list) && list.every((entity) => typeof entity === 'string' && ENTITY_ID.test(entity)));
    const listed = group.entities;
    if (!isIdList(listed)) problems.push(`${where}.entities must be a list of entity ids such as "light.porch"`);
    if (!isIdList(group.secure)) problems.push(`${where}.secure must be a list of entity ids such as "switch.garage_door"`);
    if (group.label === undefined && (listed === undefined || listed.length === 0)) problems.push(`${where} needs a label, entities or both`);
    groups.push({
      id,
      label: group.label,
      entities: new Set(Array.isArray(listed) ? listed : []),
      secure: new Set(Array.isArray(group.secure) ? group.secure : []),
      name: group.name,
      topic: `${MODULE_ID}.${id}`,
      permission: `${MODULE_ID}.${id}`,
      securePermission: `${MODULE_ID}.${id}.secure`,
    });
  }
  if (problems.length > 0) throw new TypeError(`homeAssistant(): ${problems.join('; ')}`);
  return groups;
}

/** The entities any group marks as secure; they are secure in every group, so a mistake fails closed. */
export function secureEntities(groups: readonly Group[]): ReadonlySet<string> {
  return new Set(groups.flatMap((g) => [...g.secure]));
}

function texts(name: LocalText): { en: string; nl: string } {
  if (typeof name === 'string') return { en: name, nl: name };
  return { en: name.en, nl: name.nl ?? name.en };
}

export function groupPermissions(group: Group): ModulePermission[] {
  const name = texts(group.name);
  const how = group.label ? ` (label ${group.label})` : '';
  return [
    {
      id: group.permission,
      label: { en: `${name.en}: devices`, nl: `${name.nl}: apparaten` },
      description: {
        en: `See and use the Home Assistant devices of ${name.en}${how}, and get its notifications.`,
        nl: `De Home Assistant-apparaten van ${name.nl}${how} zien en bedienen, en de meldingen ervan krijgen.`,
      },
    },
    {
      id: group.securePermission,
      label: { en: `${name.en}: locks and doors`, nl: `${name.nl}: sloten en deuren` },
      description: {
        en: `Unlock locks, open garage doors and gates, disarm the alarm and use the devices marked secure in ${name.en}, and see who did so. Needs the devices permission too.`,
        nl: `Sloten openen, garagedeuren en hekken openen, het alarm uitschakelen en de als beveiligd gemarkeerde apparaten bedienen in ${name.nl}, en zien wie dat deed. Heeft ook de apparatenrechten nodig.`,
      },
    },
  ];
}
