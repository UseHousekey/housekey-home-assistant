// Tests for the EXAMPLE home app's view of the entities (no browser needed).
import { describe, expect, it } from 'vitest';
import { brightnessPercent, byArea, groupsOf, kindOf, formatMeasurement, offers, stepTemperature, summarise, targetTemperature, type Entity } from '../src/devices';
import { t, type Key } from '../src/i18n';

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
});
