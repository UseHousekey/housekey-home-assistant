import { FakeHomeAssistant, type FakeState, type ServiceCall } from '../test/fake-home-assistant.js';

const LABEL = ['housekey'];

/** A household for the template's home app: a few rooms with one of most kinds of device, in two groups. */
export function furnish(ha: FakeHomeAssistant): void {
  ha.areas = [
    { id: 'living_room', name: 'Living room' },
    { id: 'kitchen', name: 'Kitchen' },
    { id: 'hall', name: 'Hall' },
    { id: 'garage', name: 'Garage' },
  ];
  const add = (id: string, area: string | undefined, state: FakeState, labels: string[] | null = LABEL) => {
    ha.entities.push({ id, ...(labels ? { labels } : {}), ...(area ? { area } : {}) });
    ha.states.set(id, state);
  };
  const light = { supported_color_modes: ['brightness'], color_mode: 'brightness' };
  add('light.living_room', 'living_room', { state: 'on', attributes: { friendly_name: 'Ceiling light', brightness: 178, ...light } });
  add('light.floor_lamp', 'living_room', { state: 'on', attributes: { friendly_name: 'Floor lamp', brightness: 102, ...light } });
  add('media_player.living_room', 'living_room', {
    state: 'playing',
    attributes: { friendly_name: 'Speaker', media_title: 'Clair de lune', media_artist: 'Debussy', volume_level: 0.35, is_volume_muted: false },
  });
  add('climate.living_room', 'living_room', {
    state: 'heat',
    attributes: {
      friendly_name: 'Thermostat',
      temperature: 20.5,
      current_temperature: 20.1,
      min_temp: 7,
      max_temp: 30,
      target_temp_step: 0.5,
      hvac_modes: ['off', 'heat', 'cool', 'auto'],
      hvac_action: 'heating',
      fan_modes: ['auto', 'low', 'high'],
      fan_mode: 'auto',
      swing_modes: ['off', 'vertical'],
      swing_mode: 'off',
      // Target temperature, fan mode, swing mode, turn off and turn on.
      supported_features: 1 | 8 | 32 | 128 | 256,
    },
  });
  add('cover.living_room_blinds', 'living_room', { state: 'open', attributes: { friendly_name: 'Blinds', current_position: 60, device_class: 'blind' } });
  add('scene.movie_night', 'living_room', { state: '2026-12-20T20:15:00+00:00', attributes: { friendly_name: 'Movie night' } });
  add('light.kitchen', 'kitchen', { state: 'off', attributes: { friendly_name: 'Kitchen light', brightness: null, ...light } });
  add('switch.coffee_machine', 'kitchen', { state: 'off', attributes: { friendly_name: 'Coffee machine' } });
  add('select.dishwasher_programme', 'kitchen', { state: 'Eco', attributes: { friendly_name: 'Dishwasher programme', options: ['Eco', 'Quick', 'Intensive'] } });
  add('sensor.kitchen_temperature', 'kitchen', { state: '21.3', attributes: { friendly_name: 'Temperature', unit_of_measurement: '°C', device_class: 'temperature' } });
  // Without turn_off and turn_on: its switch goes through the mode, back to the one it was in.
  add('climate.hall_heater', 'hall', {
    state: 'heat',
    attributes: { friendly_name: 'Hall heater', temperature: 19, current_temperature: 18.5, hvac_modes: ['off', 'cool', 'heat'], hvac_action: 'heating', supported_features: 1 },
  });
  add('lock.front_door', 'hall', { state: 'locked', attributes: { friendly_name: 'Front door' } });
  add('binary_sensor.back_door', 'hall', { state: 'off', attributes: { friendly_name: 'Back door', device_class: 'door' } });
  add('cover.garage_door', 'garage', { state: 'closed', attributes: { friendly_name: 'Garage door', device_class: 'garage', current_position: 0 } });
  add('sensor.power', undefined, { state: '312', attributes: { friendly_name: 'Power use', unit_of_measurement: 'W', device_class: 'power' } });
  add('script.goodnight', undefined, { state: 'off', attributes: { friendly_name: 'Goodnight' } });
  add('switch.boiler', 'kitchen', { state: 'on', attributes: { friendly_name: 'Boiler' } }, null);
  // The second group, garden: the porch light is in both groups, the sprinkler only in the garden.
  add('light.porch', 'hall', { state: 'off', attributes: { friendly_name: 'Porch light', brightness: null, ...light } }, [...LABEL, 'garden']);
  add('switch.sprinkler', undefined, { state: 'off', attributes: { friendly_name: 'Sprinkler' } }, ['garden']);

  ha.serviceAnswer = (call) => {
    // Home Assistant changes the state a moment after the call, and the change arrives on the socket.
    setTimeout(() => apply(ha, call), 50);
    return { status: 200 };
  };
}

function apply(ha: FakeHomeAssistant, call: ServiceCall): void {
  const id = String(call.body.entity_id);
  const before = ha.states.get(id);
  if (!before) return;
  const attributes = { ...before.attributes };
  let state = before.state;
  const on = (value: boolean) => (state = value ? 'on' : 'off');
  switch (call.service) {
    case 'turn_on':
      if (call.domain === 'scene' || call.domain === 'script') return;
      if (call.domain === 'climate') {
        state = 'heat';
        attributes.hvac_action = 'heating';
        break;
      }
      on(true);
      if (typeof call.body.brightness_pct === 'number') attributes.brightness = Math.round((call.body.brightness_pct / 100) * 255);
      else if (call.domain === 'light' && attributes.brightness === null) attributes.brightness = 255;
      break;
    case 'turn_off':
      on(false);
      if (call.domain === 'climate') attributes.hvac_action = 'off';
      if (call.domain === 'light') attributes.brightness = null;
      break;
    case 'toggle':
      on(state !== 'on');
      break;
    case 'open_cover':
      state = 'open';
      attributes.current_position = 100;
      break;
    case 'close_cover':
      state = 'closed';
      attributes.current_position = 0;
      break;
    case 'unlock':
    case 'open':
      state = 'unlocked';
      break;
    case 'lock':
      state = 'locked';
      break;
    case 'set_temperature':
      attributes.temperature = call.body.temperature;
      break;
    case 'set_hvac_mode':
      state = String(call.body.hvac_mode);
      attributes.hvac_action = state === 'heat' ? 'heating' : state === 'cool' ? 'cooling' : state === 'off' ? 'off' : 'idle';
      break;
    case 'set_fan_mode':
      attributes.fan_mode = call.body.fan_mode;
      break;
    case 'set_swing_mode':
      attributes.swing_mode = call.body.swing_mode;
      break;
    case 'select_option':
      state = String(call.body.option);
      break;
    case 'media_play_pause':
      state = state === 'playing' ? 'paused' : 'playing';
      break;
    case 'volume_set':
      attributes.volume_level = call.body.volume_level;
      break;
    default:
      return;
  }
  ha.setState(id, { state, attributes });
}
