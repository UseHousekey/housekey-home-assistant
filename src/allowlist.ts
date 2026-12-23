type Field =
  | { type: 'number'; min: number; max: number; integer?: boolean }
  | { type: 'boolean' }
  | { type: 'string'; max: number; values?: readonly string[] }
  | { type: 'numbers'; length: number; min: readonly number[]; max: readonly number[]; integer?: boolean };

interface ActionRule {
  fields?: Readonly<Record<string, Field>>;
  required?: readonly string[];
  /** Needs the group's `.secure` permission, a `requestId`, and is written to the log. */
  secure?: boolean;
}

type Domain = Readonly<Record<string, ActionRule>>;

const int = (min: number, max: number): Field => ({ type: 'number', min, max, integer: true });
const num = (min: number, max: number): Field => ({ type: 'number', min, max });
const str = (max = 255): Field => ({ type: 'string', max });
const bool: Field = { type: 'boolean' };
const transition = num(0, 300);
const code = str(64);
const plain: ActionRule = {};
const onOff: Domain = { turn_on: plain, turn_off: plain, toggle: plain };

const light: Domain = {
  turn_on: {
    fields: {
      brightness: int(0, 255),
      brightness_pct: num(0, 100),
      color_temp_kelvin: int(1000, 20000),
      rgb_color: { type: 'numbers', length: 3, min: [0, 0, 0], max: [255, 255, 255], integer: true },
      hs_color: { type: 'numbers', length: 2, min: [0, 0], max: [360, 100] },
      effect: str(),
      transition,
    },
  },
  turn_off: { fields: { transition } },
  toggle: { fields: { transition } },
};

const fan: Domain = {
  turn_on: { fields: { percentage: int(0, 100), preset_mode: str() } },
  turn_off: plain,
  toggle: plain,
  set_percentage: { fields: { percentage: int(0, 100) }, required: ['percentage'] },
  oscillate: { fields: { oscillating: bool }, required: ['oscillating'] },
  set_direction: { fields: { direction: { type: 'string', max: 16, values: ['forward', 'reverse'] } }, required: ['direction'] },
  set_preset_mode: { fields: { preset_mode: str() }, required: ['preset_mode'] },
};

const humidifier: Domain = {
  ...onOff,
  set_humidity: { fields: { humidity: int(0, 100) }, required: ['humidity'] },
  set_mode: { fields: { mode: str() }, required: ['mode'] },
};

const siren: Domain = {
  turn_on: { fields: { tone: str(), duration: int(0, 3600), volume_level: num(0, 1) } },
  turn_off: plain,
  toggle: plain,
};

const cover: Domain = {
  open_cover: plain,
  close_cover: plain,
  stop_cover: plain,
  set_cover_position: { fields: { position: int(0, 100) }, required: ['position'] },
  open_cover_tilt: plain,
  close_cover_tilt: plain,
  stop_cover_tilt: plain,
  set_cover_tilt_position: { fields: { tilt_position: int(0, 100) }, required: ['tilt_position'] },
};

const valve: Domain = {
  open_valve: plain,
  close_valve: plain,
  set_valve_position: { fields: { position: int(0, 100) }, required: ['position'] },
};

const temperature = num(-100, 1000);
const climate: Domain = {
  set_temperature: {
    fields: {
      temperature,
      target_temp_low: temperature,
      target_temp_high: temperature,
      hvac_mode: { type: 'string', max: 16, values: ['off', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only'] },
    },
  },
  set_hvac_mode: { fields: { hvac_mode: { type: 'string', max: 16, values: ['off', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only'] } }, required: ['hvac_mode'] },
  set_preset_mode: { fields: { preset_mode: str() }, required: ['preset_mode'] },
  set_fan_mode: { fields: { fan_mode: str() }, required: ['fan_mode'] },
  set_swing_mode: { fields: { swing_mode: str() }, required: ['swing_mode'] },
  set_swing_horizontal_mode: { fields: { swing_horizontal_mode: str() }, required: ['swing_horizontal_mode'] },
  turn_on: plain,
  turn_off: plain,
};

const waterHeater: Domain = {
  set_temperature: { fields: { temperature, operation_mode: str() }, required: ['temperature'] },
  set_operation_mode: { fields: { operation_mode: str() }, required: ['operation_mode'] },
  turn_on: plain,
  turn_off: plain,
};

const mediaPlayer: Domain = {
  media_play: plain,
  media_pause: plain,
  media_play_pause: plain,
  media_stop: plain,
  media_next_track: plain,
  media_previous_track: plain,
  volume_set: { fields: { volume_level: num(0, 1) }, required: ['volume_level'] },
  volume_mute: { fields: { is_volume_muted: bool }, required: ['is_volume_muted'] },
  select_source: { fields: { source: str() }, required: ['source'] },
  turn_on: plain,
  turn_off: plain,
};

const lock: Domain = {
  lock: { fields: { code } },
  unlock: { fields: { code }, secure: true },
  open: { fields: { code }, secure: true },
};

const alarm: Domain = {
  alarm_arm_home: { fields: { code } },
  alarm_arm_away: { fields: { code } },
  alarm_arm_night: { fields: { code } },
  alarm_disarm: { fields: { code }, secure: true },
};

const value: Domain = { set_value: { fields: { value: num(-1e9, 1e9) }, required: ['value'] } };
const option: Domain = { select_option: { fields: { option: str() }, required: ['option'] } };

/** What an app may ask Home Assistant to do, per domain. Domains not listed are read only. */
export const ALLOWLIST: Readonly<Record<string, Domain>> = {
  light,
  switch: onOff,
  input_boolean: onOff,
  fan,
  humidifier,
  siren,
  cover,
  valve,
  climate,
  water_heater: waterHeater,
  media_player: mediaPlayer,
  lock,
  alarm_control_panel: alarm,
  scene: { turn_on: { fields: { transition } } },
  script: { turn_on: plain },
  button: { press: plain },
  input_button: { press: plain },
  input_number: value,
  number: value,
  input_select: option,
  select: option,
  vacuum: { start: plain, pause: plain, stop: plain, return_to_base: plain },
  lawn_mower: { start_mowing: plain, pause: plain, dock: plain },
};

/** Device classes of covers that let someone in. */
const ENTRANCES = new Set(['garage', 'gate', 'door']);

/**
 * Whether an action is secure. Every action of an entity a group marks as secure is. A cover that lets
 * someone in (device class `garage`, `gate` or `door`), or whose device class isn't known yet
 * (`null`), needs the secure rules for everything but stopping: setting its position to 100 opens it as
 * well as `open_cover` does.
 */
function isSecure(domain: string, action: string, rule: ActionRule, deviceClass: string | null, marked: boolean): boolean {
  if (rule.secure || marked) return true;
  if (domain !== 'cover' || action === 'stop_cover') return false;
  return deviceClass === null || ENTRANCES.has(deviceClass);
}

/** The actions an entity offers, split by whether they are secure. */
export function actionsOf(domain: string, deviceClass: string | null, marked: boolean): { actions: string[]; secureActions: string[] } {
  const actions: string[] = [];
  const secureActions: string[] = [];
  for (const [action, rule] of Object.entries(Object.hasOwn(ALLOWLIST, domain) ? ALLOWLIST[domain]! : {})) {
    (isSecure(domain, action, rule, deviceClass, marked) ? secureActions : actions).push(action);
  }
  return { actions, secureActions };
}

export type ActionCheck = { secure: boolean; data: Record<string, unknown> } | { reason: string; message: string };

function fieldProblem(key: string, field: Field, value: unknown): string | undefined {
  switch (field.type) {
    case 'boolean':
      return typeof value === 'boolean' ? undefined : `${key} must be true or false`;
    case 'string':
      if (typeof value !== 'string' || value.length === 0 || value.length > field.max) return `${key} must be a text of 1 to ${field.max} characters`;
      if (field.values && !field.values.includes(value)) return `${key} must be one of ${field.values.join(', ')}`;
      return undefined;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < field.min || value > field.max || (field.integer && !Number.isInteger(value))) {
        return `${key} must be a ${field.integer ? 'whole number' : 'number'} from ${field.min} to ${field.max}`;
      }
      return undefined;
    case 'numbers': {
      const ok =
        Array.isArray(value) &&
        value.length === field.length &&
        value.every((n, i) => typeof n === 'number' && Number.isFinite(n) && n >= field.min[i]! && n <= field.max[i]! && (!field.integer || Number.isInteger(n)));
      return ok ? undefined : `${key} must be a list of ${field.length} numbers from [${field.min.join(', ')}] to [${field.max.join(', ')}]`;
    }
  }
}

/** Checks an action and its data against the allowlist. */
export function checkAction(domain: string, action: unknown, data: unknown, deviceClass: string | null, marked: boolean): ActionCheck {
  const domainRules = Object.hasOwn(ALLOWLIST, domain) ? ALLOWLIST[domain]! : undefined;
  if (!domainRules) return { reason: 'read_only', message: `${domain} entities are read only` };
  if (typeof action !== 'string' || !Object.hasOwn(domainRules, action)) {
    return { reason: 'unknown_action', message: `action must be one of ${Object.keys(domainRules).join(', ')}` };
  }
  const rule = domainRules[action]!;
  if (data !== undefined && (typeof data !== 'object' || data === null || Array.isArray(data))) return { reason: 'invalid_data', message: 'data must be an object' };
  const given = (data ?? {}) as Record<string, unknown>;
  const fields = rule.fields ?? {};
  for (const [key, value] of Object.entries(given)) {
    if (!Object.hasOwn(fields, key)) {
      const allowed = Object.keys(fields);
      return { reason: 'unknown_key', message: allowed.length ? `${action} takes only ${allowed.join(', ')} in data, not ${key}` : `${action} takes no data` };
    }
    const problem = fieldProblem(key, fields[key]!, value);
    if (problem) return { reason: 'invalid_value', message: problem };
  }
  for (const key of rule.required ?? []) if (!Object.hasOwn(given, key)) return { reason: 'missing_key', message: `${action} needs ${key} in data` };
  return { secure: isSecure(domain, action, rule, deviceClass, marked), data: { ...given } };
}
