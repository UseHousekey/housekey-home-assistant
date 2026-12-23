// Tests for the EXAMPLE home app's view of the entities (no browser needed).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  brightnessPercent,
  byArea,
  climateModes,
  climatePower,
  climateSettings,
  groupsOf,
  kindOf,
  formatMeasurement,
  offers,
  stepTemperature,
  summarise,
  targetTemperature,
  type Entity,
} from '../src/devices';
import { setLocale, t, type Key } from '../src/i18n';
import { settingText, stateText } from '../src/tiles';

function entity(id: string, fields: Partial<Entity> = {}): Entity {
  const domain = id.split('.')[0]!;
  return { id, domain, name: id, area: null, state: 'off', changed: '2026-12-21T18:00:00.000Z', attributes: {}, actions: [], secureActions: [], ...fields };
}

describe('home app', () => {
  it('finds the groups in the permissions', () => {
    expect(groupsOf(['homeassistant.home', 'homeassistant.home.secure', 'homeassistant.garden', 'notes.read', 'homeassistant'])).toEqual(['garden', 'home']);
  });

  it('groups by area, sorted, with devices without an area last', () => {
    const areas = byArea(
      [entity('light.b', { name: 'Ceiling', area: 'Kitchen' }), entity('sensor.x', { name: 'Power' }), entity('light.a', { name: 'Bench', area: 'Kitchen' }), entity('lock.f', { name: 'Front door', area: 'Hall' })],
      'en',
    );
    expect(areas.map((a) => [a.name, a.entities.map((e) => e.name)])).toEqual([
      ['Hall', ['Front door']],
      ['Kitchen', ['Bench', 'Ceiling']],
      [null, ['Power']],
    ]);
  });

  it('puts the half-width tiles of an area first, so they pair up without holes', () => {
    const [kitchen] = byArea(
      [entity('cover.blinds', { name: 'Blinds', area: 'Kitchen' }), entity('sensor.t', { name: 'Temperature', area: 'Kitchen' }), entity('light.a', { name: 'Ceiling', area: 'Kitchen' })],
      'en',
    );
    expect(kitchen!.entities.map((e) => e.name)).toEqual(['Ceiling', 'Temperature', 'Blinds']);
  });

  it('offers only the actions the device supports, when it says what it supports', () => {
    const cover = (supported_features?: number) => entity('cover.a', { actions: ['open_cover', 'close_cover', 'stop_cover', 'set_cover_position'], attributes: { supported_features } });
    expect(['open_cover', 'stop_cover', 'set_cover_position'].map((a) => offers(cover(), a))).toEqual([true, true, true]);
    expect(['open_cover', 'close_cover', 'stop_cover', 'set_cover_position'].map((a) => offers(cover(4), a))).toEqual([false, false, false, true]);
    expect(['open_cover', 'close_cover', 'stop_cover'].map((a) => offers(cover(1 | 2 | 8), a))).toEqual([true, true, true]);
    const player = (supported_features: number) => entity('media_player.a', { actions: ['media_play_pause', 'media_play', 'media_pause'], attributes: { supported_features } });
    expect(offers(player(1), 'media_play_pause')).toBe(false);
    expect(offers(player(1 | 16384), 'media_play_pause')).toBe(true);
    expect(offers(player(16384), 'media_play')).toBe(true);
    expect(offers(entity('lock.a', { secureActions: ['unlock'], attributes: { supported_features: 0 } }), 'unlock')).toBe(true);
    expect(offers(entity('light.a', { actions: [] }), 'turn_on')).toBe(false);
  });

  it('shows an unknown text key as itself instead of stopping the page', () => {
    expect(t('state.locked')).toBe('Locked');
    expect(t('state.open_partially' as Key)).toBe('state.open_partially');
  });

  it('picks the controls per domain', () => {
    expect(kindOf(entity('light.kitchen'))).toBe('light');
    expect(kindOf(entity('switch.kettle', { actions: ['turn_on', 'turn_off', 'toggle'] }))).toBe('toggle');
    expect(kindOf(entity('switch.read_only'))).toBe('value');
    expect(kindOf(entity('cover.garage'))).toBe('cover');
    expect(kindOf(entity('climate.living'))).toBe('climate');
    expect(kindOf(entity('media_player.kitchen'))).toBe('media');
    expect(kindOf(entity('lock.front'))).toBe('lock');
    expect(kindOf(entity('scene.evening'))).toBe('run');
    expect(kindOf(entity('sensor.power'))).toBe('value');
  });

  it('turns brightness and temperatures into what the controls show', () => {
    expect(brightnessPercent(entity('light.a', { state: 'on', attributes: { brightness: 255 } }))).toBe(100);
    expect(brightnessPercent(entity('light.a', { state: 'on', attributes: { brightness: 1 } }))).toBe(1);
    expect(brightnessPercent(entity('light.a', { state: 'off', attributes: { brightness: null } }))).toBe(0);
    const target = targetTemperature(entity('climate.a', { attributes: { temperature: 20.5, min_temp: 7, max_temp: 21, target_temp_step: 0.5 } }))!;
    expect(stepTemperature(target, 1)).toBe(21);
    expect(stepTemperature({ ...target, value: 21 }, 1)).toBe(21);
    expect(stepTemperature(target, -1)).toBe(20);
    expect(targetTemperature(entity('climate.b', { attributes: { target_temp_low: 18 } }))).toBeNull();
  });

  it('formats measurements in the locale with their unit', () => {
    expect(formatMeasurement(entity('sensor.t', { state: '21.46', attributes: { unit_of_measurement: '°C' } }), 'nl')).toBe('21,5°C');
    expect(formatMeasurement(entity('sensor.p', { state: '1312', attributes: { unit_of_measurement: 'W' } }), 'en')).toBe('1,312 W');
    expect(formatMeasurement(entity('sensor.s', { state: 'charging' }), 'en')).toBe('charging');
  });

  it('summarises lights on and open doors', () => {
    const summary = summarise([
      entity('light.a', { state: 'on' }),
      entity('light.b', { state: 'on' }),
      entity('lock.front', { state: 'unlocked' }),
      entity('cover.garage', { state: 'open', secureActions: ['open_cover', 'close_cover'] }),
      entity('cover.blinds', { state: 'open', actions: ['open_cover'] }),
    ]);
    expect(summary.lightsOn).toBe(2);
    expect(summary.attention.map((e) => e.id)).toEqual(['lock.front', 'cover.garage']);
  });

  describe('a climate device', () => {
    const CLIMATE_ACTIONS = ['set_temperature', 'set_hvac_mode', 'set_preset_mode', 'set_fan_mode', 'set_swing_mode', 'set_swing_horizontal_mode', 'turn_on', 'turn_off'];
    // setLocale sets the page's lang; these tests have no page.
    beforeAll(() => vi.stubGlobal('document', { documentElement: {} }));
    afterAll(() => {
      setLocale('en');
      vi.unstubAllGlobals();
    });
    const airco = (attributes: Record<string, unknown> = {}, state = 'cool') =>
      entity('climate.airco', { state, actions: CLIMATE_ACTIONS, attributes: { hvac_modes: ['off', 'cool', 'heat', 'dry'], supported_features: 1 | 8 | 32 | 128 | 256, ...attributes } });

    it('turns off and on with turn_off and turn_on when it supports them', () => {
      expect(climatePower(airco(), null)).toEqual({ off: { action: 'turn_off' }, on: { action: 'turn_on' } });
    });

    it('turns off by its mode without turn_off, and back on in the last mode it was seen in', () => {
      const old = airco({ supported_features: 1 }, 'off');
      expect(climatePower(old, 'heat')).toEqual({ off: { action: 'set_hvac_mode', data: { hvac_mode: 'off' } }, on: { action: 'set_hvac_mode', data: { hvac_mode: 'heat' } } });
      expect(climatePower(old, null)?.on).toEqual({ action: 'set_hvac_mode', data: { hvac_mode: 'cool' } });
      expect(climatePower(old, 'fan_only')?.on).toEqual({ action: 'set_hvac_mode', data: { hvac_mode: 'cool' } });
      expect(climatePower(airco({ supported_features: 1 | 256 }), 'heat')).toEqual({ off: { action: 'set_hvac_mode', data: { hvac_mode: 'off' } }, on: { action: 'turn_on' } });
    });

    it('has no power switch when it cannot be turned off', () => {
      expect(climatePower(airco({ supported_features: 1, hvac_modes: ['heat', 'cool'] }), null)).toBeNull();
      expect(climatePower(airco({ supported_features: 1, hvac_modes: ['off'] }), null)).toBeNull();
      expect(climatePower(entity('climate.a', { state: 'heat', actions: ['set_temperature'], attributes: { hvac_modes: ['off', 'heat'] } }), null)).toBeNull();
      expect(climatePower(entity('water_heater.a', { state: 'eco', actions: ['turn_on', 'turn_off'] }), null)).toBeNull();
    });

    it('offers the modes it lists, without off', () => {
      expect(climateModes(airco())).toEqual(['cool', 'heat', 'dry']);
      expect(climateModes(airco({ hvac_modes: ['off', 'heat', 42, ''] }))).toEqual(['heat']);
      expect(climateModes(airco({ hvac_modes: undefined }))).toEqual([]);
    });

    it('offers fan and swing only where it lists them and supports them', () => {
      expect(climateSettings(airco())).toEqual([]);
      const full = airco({ supported_features: 8 | 32 | 512, fan_modes: ['auto', 'low', 'high'], swing_modes: ['off', 'vertical'], swing_horizontal_modes: ['off', 'on'] });
      expect(climateSettings(full)).toEqual([
        { setting: 'fan', field: 'fan_mode', action: 'set_fan_mode', options: ['auto', 'low', 'high'] },
        { setting: 'swing', field: 'swing_mode', action: 'set_swing_mode', options: ['off', 'vertical'] },
        { setting: 'swingHorizontal', field: 'swing_horizontal_mode', action: 'set_swing_horizontal_mode', options: ['off', 'on'] },
      ]);
      const noSwing = airco({ supported_features: 8, fan_modes: ['auto', 'low'], swing_modes: ['off', 'vertical'], swing_horizontal_modes: ['off', 'on'] });
      expect(climateSettings(noSwing).map((s) => s.setting)).toEqual(['fan']);
      const unlisted = airco({ supported_features: 8 | 32 | 512, fan_modes: ['auto', 'low'] });
      expect(climateSettings(unlisted).map((s) => s.setting)).toEqual(['fan']);
      const oneChoice = airco({ supported_features: 8 | 32, fan_modes: ['auto'], swing_modes: ['off', 'on'] });
      expect(climateSettings(oneChoice).map((s) => s.setting)).toEqual(['swing']);
      const notAllowed = { ...full, actions: ['set_temperature', 'set_fan_mode'] };
      expect(climateSettings(notAllowed).map((s) => s.setting)).toEqual(['fan']);
    });

    it('shows the mode, or Off, with what it is doing', () => {
      setLocale('en');
      expect(stateText(airco({ current_temperature: 21.2, hvac_action: 'heating' }, 'heat'))).toBe('Heating · Now 21.2°');
      expect(stateText(airco({ current_temperature: 21.2, hvac_action: 'idle' }, 'dry'))).toBe('Dry · Now 21.2°');
      expect(stateText(airco({ current_temperature: 21.2, hvac_action: 'off' }, 'off'))).toBe('Off · Now 21.2°');
      expect(stateText(airco({ hvac_action: 'heating' }, 'off'))).toBe('Off');
    });

    it('names fan and swing values, translated where Home Assistant defines them', () => {
      setLocale('nl');
      expect(settingText('fan', 'low')).toBe('Laag');
      expect(settingText('swing', 'vertical')).toBe('Verticaal');
      expect(settingText('swingHorizontal', 'on')).toBe('Aan');
      expect(settingText('fan', 'quiet_mode')).toBe('Quiet_mode');
      setLocale('en');
      expect(settingText('fan', 'diffuse')).toBe('Diffuse');
      expect(settingText('swing', 'swing')).toBe('Swing');
    });
  });

  it('makes a select with options changeable, and one without them a value', () => {
    expect(kindOf(entity('select.fan_speed', { state: 'Auto', actions: ['select_option'], attributes: { options: ['Auto', 'Low', 'High'] } }))).toBe('select');
    expect(kindOf(entity('input_select.house_mode', { state: 'Home', actions: ['select_option'], attributes: { options: ['Home', 'Away'] } }))).toBe('select');
    expect(kindOf(entity('select.fan_speed', { state: 'Auto', actions: [], attributes: { options: ['Auto', 'Low'] } }))).toBe('value');
    expect(kindOf(entity('select.fan_speed', { state: 'Auto', actions: ['select_option'] }))).toBe('value');
  });
});
