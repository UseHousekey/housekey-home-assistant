// EXAMPLE app: one tile per device, with the controls its domain gets. A tile is built once and
// updated in place on every change, so a slider someone is dragging is never replaced under them.
import {
  binaryMeaning,
  brightnessPercent,
  capitalise,
  climateModes,
  climatePower,
  climateSettings,
  formatMeasurement,
  formatNumber,
  humanise,
  isActive,
  isDimmable,
  isUnavailable,
  isWide,
  kindOf,
  listOf,
  offers,
  runAction,
  stepTemperature,
  targetTemperature,
  volumePercent,
  type Call,
  type ClimateSetting,
  type Entity,
} from './devices';
import { icon, iconOf } from './icons';
import { locale, t, tOr, type Key } from './i18n';
import { slideToConfirm } from './slide';

export interface TileContext {
  /** True while the admin views the app as this person: controls are shown but disabled. */
  readOnly: boolean;
  /** Whether this person has the `.secure` permission of a group the entity is in. */
  canSecure(entity: Entity): boolean;
  /** Calls an action; shows its error itself and resolves either way. */
  call(entity: Entity, action: string, data?: Record<string, unknown>): Promise<void>;
}

export interface Tile {
  el: HTMLElement;
  /** Changes when the tile needs to be built again rather than updated. */
  signature: string;
  update(entity: Entity): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, label: string, content: Node | string, onClick: () => void): HTMLButtonElement {
  const b = el('button', className);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  if (typeof content === 'string') b.textContent = content;
  else b.append(content);
  b.addEventListener('click', onClick);
  return b;
}

/** A range input that keeps its own value while someone drags it. */
function range(label: string, min: number, max: number, onChange: (value: number) => void) {
  const input = el('input', 'range');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.setAttribute('aria-label', label);
  let holding = false;
  input.addEventListener('pointerdown', () => (holding = true));
  input.addEventListener('pointerup', () => (holding = false));
  input.addEventListener('pointercancel', () => (holding = false));
  input.addEventListener('input', () => input.style.setProperty('--value', `${((Number(input.value) - min) / (max - min)) * 100}%`));
  input.addEventListener('change', () => {
    holding = false;
    onChange(Number(input.value));
  });
  return {
    input,
    set(value: number) {
      if (holding) return;
      input.value = String(value);
      input.style.setProperty('--value', `${((value - min) / (max - min)) * 100}%`);
    },
  };
}

/**
 * A select that shows the device's value, except while someone has it open or a choice is about to be
 * sent: a live update then waits, so the choice isn't changed under them.
 */
function picker(label: string, options: readonly (readonly [string, string])[], onChange: (value: string) => void) {
  const select = el('select', 'pick-select');
  select.setAttribute('aria-label', label);
  for (const [value, text] of options) {
    const option = el('option', undefined, text);
    option.value = value;
    select.append(option);
  }
  let shown = '';
  const show = () => {
    select.value = shown;
    // A value the device doesn't list shows as an empty choice rather than the first one.
    if (select.value !== shown) select.selectedIndex = -1;
  };
  // Arrow keys on a closed select fire change at every step; send the value it rests on, not each one.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    if (select.value !== shown) onChange(select.value);
  };
  select.addEventListener('change', () => {
    clearTimeout(timer);
    timer = setTimeout(send, 600);
  });
  select.addEventListener('blur', () => {
    // A value sent just now stays shown until the device's new state arrives.
    if (timer !== undefined) send();
    else show();
  });
  return {
    select,
    set(value: string) {
      shown = value;
      if (document.activeElement !== select && timer === undefined) show();
    },
  };
}

/** A fan or swing value as words: the common ones Home Assistant defines translated, others as the device names them. */
export function settingText(setting: ClimateSetting, value: string): string {
  return tOr(`${setting === 'fan' ? 'fan' : 'swing'}.${value}`, capitalise(value));
}

/** The state as a person reads it: translated words, numbers with units. */
export function stateText(entity: Entity): string {
  const { state, domain, attributes } = entity;
  if (isUnavailable(entity)) return t(`state.${state}` as Key);
  if (domain === 'sensor' || domain === 'input_number' || domain === 'number') return formatMeasurement(entity, locale());
  if (domain === 'binary_sensor') {
    const meaning = binaryMeaning(entity);
    const on = state === 'on';
    if (meaning === 'open') return t(on ? 'state.open' : 'state.closed');
    if (meaning === 'detected') return t(on ? 'binary.detected' : 'binary.clear');
    if (meaning === 'wet') return t(on ? 'binary.wet' : 'binary.dry');
    if (meaning === 'problem') return t(on ? 'binary.problem' : 'binary.ok');
  }
  if (domain === 'light' && state === 'on' && isDimmable(entity)) return `${t('state.on')} · ${brightnessPercent(entity)}%`;
  if (domain === 'cover' && typeof attributes.current_position === 'number' && state === 'open' && attributes.current_position < 100) {
    return `${t('state.open')} · ${attributes.current_position}%`;
  }
  if (domain === 'media_player' && (state === 'playing' || state === 'paused')) {
    const title = typeof attributes.media_title === 'string' ? attributes.media_title : '';
    const artist = typeof attributes.media_artist === 'string' ? attributes.media_artist : '';
    if (title) return artist ? `${title} · ${artist}` : title;
  }
  if (domain === 'climate' || domain === 'water_heater') {
    const current = typeof attributes.current_temperature === 'number' ? attributes.current_temperature : null;
    const action = state !== 'off' && typeof attributes.hvac_action === 'string' && attributes.hvac_action !== 'idle' ? attributes.hvac_action : state;
    const words = tOr(`state.${action}`, humanise(action));
    return current === null ? words : `${words} · ${t('current', { value: `${formatNumber(current, locale())}°` })}`;
  }
  if (domain === 'weather' && typeof attributes.temperature === 'number') return `${tOr(`state.${state}`, humanise(state))} · ${formatNumber(attributes.temperature, locale())}°`;
  return tOr(`state.${state}`, humanise(state));
}

export function signatureOf(entity: Entity, ctx: TileContext): string {
  const a = entity.attributes;
  return [
    kindOf(entity),
    entity.actions.join(','),
    entity.secureActions.join(','),
    ctx.canSecure(entity),
    entity.domain === 'light' && isDimmable(entity),
    entity.domain === 'media_player' && volumePercent(entity) !== null,
    targetTemperature(entity) !== null,
    typeof a.code_format === 'string',
    a.supported_features ?? '',
    JSON.stringify(['hvac_modes', 'fan_modes', 'swing_modes', 'swing_horizontal_modes', 'options'].map((list) => listOf(entity, list))),
  ].join('|');
}

export function createTile(first: Entity, ctx: TileContext): Tile {
  let entity = first;
  const kind = kindOf(entity);
  const tile = el('article', `tile kind-${kind}`);
  tile.dataset.entity = entity.id;
  if (isWide(entity)) tile.classList.add('wide');
  const glyph = el('span', 'tile-icon');
  const name = el('h3', 'tile-name');
  const state = el('p', 'tile-state');
  const text = el('div', 'tile-text');
  text.append(name, state);
  const head = el('div', 'tile-head');
  head.append(glyph, text);
  const body = el('div', 'tile-body');
  tile.append(head, body);

  const updates: ((e: Entity) => void)[] = [];
  const controls: (HTMLButtonElement | HTMLInputElement | HTMLSelectElement)[] = [];
  let shownIcon = '';

  /** Runs an action with the tile marked busy until the call ends. */
  const act = async (action: string, data?: Record<string, unknown>) => {
    tile.classList.add('pending');
    try {
      await ctx.call(entity, action, data);
    } finally {
      tile.classList.remove('pending');
    }
  };
  const secure = (action: string) => entity.secureActions.includes(action);
  const allowed = (action: string) => offers(entity, action) && (!secure(action) || ctx.canSecure(entity));
  const track = <T extends HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(control: T): T => {
    controls.push(control);
    return control;
  };

  /** A control for one action: a button, or a slide when the action is secure. */
  const actionControl = (action: string, label: string, slideKey: Key, content: Node | string, className = 'chip', data?: () => Record<string, unknown> | undefined) => {
    if (!offers(entity, action)) return null;
    if (secure(action)) {
      if (!ctx.canSecure(entity)) return null;
      const slide = slideToConfirm(t(slideKey), () => act(action, data?.()));
      const knob = slide.el.querySelector('button')!;
      track(knob);
      return slide.el;
    }
    return track(button(className, label, content, () => void act(action, data?.())));
  };

  const needsSecure = () => el('p', 'tile-note', t('needsSecure'));

  /** A code field for a device that asks for one. */
  const codeField = () => {
    if (typeof entity.attributes.code_format !== 'string') return null;
    const input = el('input', 'code');
    input.type = 'password';
    input.autocomplete = 'off';
    input.inputMode = entity.attributes.code_format === 'number' ? 'numeric' : 'text';
    input.setAttribute('aria-label', t('code'));
    input.placeholder = t('code');
    return input;
  };
  /** Takes the code out of the field as the action is sent, so the next person on a shared tablet doesn't inherit it. */
  const takeCode = (input: HTMLInputElement | null) => () => {
    if (!input?.value) return undefined;
    const code = input.value;
    input.value = '';
    return { code };
  };

  const powerSwitch = () => {
    // A media player that is playing, paused or idle is on too.
    const isOn = (e: Entity) => (e.domain === 'media_player' ? e.state !== 'off' && e.state !== 'standby' : e.state === 'on');
    const onAction = offers(entity, 'turn_on') ? 'turn_on' : 'toggle';
    const offAction = offers(entity, 'turn_off') ? 'turn_off' : 'toggle';
    if (secure(onAction) || secure(offAction)) {
      if (!ctx.canSecure(entity)) {
        body.append(needsSecure());
        return;
      }
      const slide = slideToConfirm(t('slide.turnOn'), () => act(isOn(entity) ? offAction : onAction));
      track(slide.el.querySelector('button')!);
      body.append(slide.el);
      updates.push((e) => slide.setLabel(t(isOn(e) ? 'slide.turnOff' : 'slide.turnOn')));
      return;
    }
    const toggle = track(button('switch', entity.name, el('span', 'switch-thumb'), () => void act(isOn(entity) ? offAction : onAction)));
    toggle.setAttribute('role', 'switch');
    head.append(toggle);
    updates.push((e) => toggle.setAttribute('aria-checked', String(isOn(e))));
  };

  switch (kind) {
    case 'light':
    case 'toggle': {
      powerSwitch();
      if (kind === 'light' && isDimmable(entity) && allowed('turn_on') && !secure('turn_on')) {
        const slider = range(t('brightness'), 1, 100, (value) => void act('turn_on', { brightness_pct: value }));
        track(slider.input);
        body.append(slider.input);
        updates.push((e) => slider.set(brightnessPercent(e) || 1));
      }
      break;
    }
    case 'cover': {
      const row = el('div', 'row');
      const entrance = secure('open_cover') || secure('close_cover');
      if (entrance) {
        if (!ctx.canSecure(entity)) body.append(needsSecure());
        else {
          const slide = slideToConfirm(t('slide.open'), () => act(entity.state === 'open' || entity.state === 'opening' ? 'close_cover' : 'open_cover'));
          track(slide.el.querySelector('button')!);
          body.append(slide.el);
          updates.push((e) => slide.setLabel(t(e.state === 'open' || e.state === 'opening' ? 'slide.close' : 'slide.open')));
        }
        const stop = actionControl('stop_cover', t('stop'), 'slide.press', t('stop'));
        if (stop) row.append(stop);
      } else {
        for (const [action, label, glyph] of [
          ['open_cover', t('open'), '▲'],
          ['stop_cover', t('stop'), '■'],
          ['close_cover', t('close'), '▼'],
        ] as const) {
          const control = actionControl(action, label, 'slide.press', glyph, 'chip round');
          if (control) row.append(control);
        }
      }
      if (row.childElementCount) body.append(row);
      break;
    }
    case 'climate': {
      const usable = (call: Call) => allowed(call.action) && !secure(call.action);
      const isOff = (e: Entity) => e.domain === 'climate' && e.state === 'off';
      let lastMode: string | null = null;
      updates.push((e) => {
        if (climateModes(e).includes(e.state)) lastMode = e.state;
      });
      const power = climatePower(entity, lastMode);
      if (power && usable(power.on) && usable(power.off)) {
        const toggle = track(
          button('switch', entity.name, el('span', 'switch-thumb'), () => {
            const now = climatePower(entity, lastMode);
            const call = now && (isOff(entity) ? now.on : now.off);
            if (call) void act(call.action, call.data);
          }),
        );
        toggle.setAttribute('role', 'switch');
        head.append(toggle);
        updates.push((e) => toggle.setAttribute('aria-checked', String(!isOff(e) && !isUnavailable(e))));
      }
      const target = targetTemperature(entity);
      if (target && allowed('set_temperature') && !secure('set_temperature')) {
        const value = el('output', 'target');
        let pending = target.value;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const nudge = (direction: 1 | -1) => {
          const now = targetTemperature(entity);
          if (!now) return;
          pending = stepTemperature({ ...now, value: pending }, direction);
          value.textContent = `${formatNumber(pending, locale())}°`;
          clearTimeout(timer);
          // Several taps in a row send one call with the last value.
          timer = setTimeout(() => {
            timer = undefined;
            void act('set_temperature', { temperature: pending });
          }, 600);
        };
        const row = el('div', 'row thermostat');
        const cooler = track(button('chip round', t('cooler'), '−', () => nudge(-1)));
        const warmer = track(button('chip round', t('warmer'), '+', () => nudge(1)));
        row.append(cooler, value, warmer);
        body.append(row);
        updates.push((e) => {
          // Home Assistant keeps the target of a unit that is off, but changing it does nothing until it runs.
          const off = isOff(e);
          row.classList.toggle('off', off);
          if (off) cooler.disabled = warmer.disabled = true;
          const next = targetTemperature(e);
          if (!next || timer) return;
          pending = next.value;
          value.textContent = `${formatNumber(next.value, locale())}°`;
          value.setAttribute('aria-label', t('target', { value: value.textContent }));
        });
      }
      const picks = el('div', 'picks');
      const pick = (setting: Key, options: readonly (readonly [string, string])[], onChange: (value: string) => void, valueOf: (e: Entity) => string) => {
        const choice = picker(`${t(setting)}, ${entity.name}`, options, onChange);
        const box = el('label', 'pick');
        box.append(el('span', 'pick-label', t(setting)), track(choice.select));
        picks.append(box);
        updates.push((e) => choice.set(valueOf(e)));
      };
      const modes = climateModes(entity);
      if (modes.length > 1 && usable({ action: 'set_hvac_mode' })) {
        pick(
          'climate.mode',
          modes.map((mode) => [mode, tOr(`mode.${mode}`, humanise(mode))] as const),
          (mode) => void act('set_hvac_mode', { hvac_mode: mode }),
          // A unit that is off shows the mode it had; choosing one turns it on in that mode.
          (e) => (climateModes(e).includes(e.state) ? e.state : (lastMode ?? '')),
        );
      }
      for (const { setting, field, action, options } of climateSettings(entity)) {
        if (!usable({ action })) continue;
        pick(
          `climate.${setting}`,
          options.map((option) => [option, settingText(setting, option)] as const),
          (option) => void act(action, { [field]: option }),
          (e) => (typeof e.attributes[field] === 'string' ? (e.attributes[field] as string) : ''),
        );
      }
      if (picks.childElementCount) body.append(picks);
      break;
    }
    case 'select': {
      if (allowed('select_option') && !secure('select_option')) {
        const choice = picker(
          entity.name,
          listOf(entity, 'options').map((option) => [option, option] as const),
          (option) => void act('select_option', { option }),
        );
        body.append(track(choice.select));
        updates.push((e) => {
          choice.set(e.state);
          state.textContent = isUnavailable(e) ? stateText(e) : '';
        });
      } else {
        tile.classList.add('value');
        if (!ctx.canSecure(entity)) body.append(needsSecure());
      }
      break;
    }
    case 'media': {
      if (offers(entity, 'turn_on') && offers(entity, 'turn_off')) powerSwitch();
      const row = el('div', 'row');
      const playPause = offers(entity, 'media_play_pause') || (offers(entity, 'media_play') && offers(entity, 'media_pause'));
      const playOrPause = () => (offers(entity, 'media_play_pause') ? 'media_play_pause' : entity.state === 'playing' ? 'media_pause' : 'media_play');
      // One button can send any of the three, so it needs the slide when any of them is secure.
      const playSecure = ['media_play_pause', 'media_play', 'media_pause'].some(secure);
      if (playPause && playSecure && ctx.canSecure(entity)) {
        const slide = slideToConfirm(t('slide.play'), () => act(playOrPause()));
        track(slide.el.querySelector('button')!);
        body.append(slide.el);
        updates.push((e) => slide.setLabel(t(e.state === 'playing' ? 'slide.pause' : 'slide.play')));
      } else if (playPause && !playSecure) {
        const play = track(button('chip round', t('play'), icon('play'), () => void act(playOrPause())));
        row.append(play);
        updates.push((e) => {
          const playing = e.state === 'playing';
          play.replaceChildren(icon(playing ? 'pause' : 'play'));
          play.setAttribute('aria-label', t(playing ? 'pause' : 'play'));
        });
      }
      if (volumePercent(entity) !== null && allowed('volume_set') && !secure('volume_set')) {
        const slider = range(t('volume'), 0, 100, (value) => void act('volume_set', { volume_level: value / 100 }));
        track(slider.input);
        row.append(slider.input);
        updates.push((e) => slider.set(volumePercent(e) ?? 0));
      }
      if (row.childElementCount) body.append(row);
      break;
    }
    case 'lock': {
      const code = codeField();
      const withCode = takeCode(code);
      const unlock = actionControl('unlock', t('slide.unlock'), 'slide.unlock', '', 'chip', withCode);
      const lock = actionControl('lock', t('lock'), 'slide.press', t('lock'), 'chip wide-chip', withCode);
      if (offers(entity, 'unlock') && !unlock) body.append(needsSecure());
      if (code && (unlock || lock)) body.append(track(code));
      if (unlock) body.append(unlock);
      if (lock) body.append(lock);
      updates.push((e) => {
        const locked = e.state === 'locked' || e.state === 'jammed' || e.state === 'locking';
        if (unlock) unlock.hidden = !locked;
        if (lock) lock.hidden = locked && e.state !== 'jammed';
        if (code) code.hidden = !((unlock && !unlock.hidden) || (lock && !lock.hidden));
      });
      break;
    }
    case 'alarm': {
      const code = codeField();
      const withCode = takeCode(code);
      const disarm = actionControl('alarm_disarm', t('slide.disarm'), 'slide.disarm', '', 'chip', withCode);
      if (offers(entity, 'alarm_disarm') && !disarm) body.append(needsSecure());
      const row = el('div', 'row');
      for (const [action, label] of [
        ['alarm_arm_home', t('armHome')],
        ['alarm_arm_away', t('armAway')],
      ] as const) {
        const control = actionControl(action, label, 'slide.press', label, 'chip', withCode);
        if (control) row.append(control);
      }
      if (code && (disarm || row.childElementCount)) body.append(track(code));
      if (disarm) body.append(disarm);
      if (row.childElementCount) body.append(row);
      updates.push((e) => {
        const armed = e.state !== 'disarmed';
        if (disarm) disarm.hidden = !armed;
        row.hidden = armed;
        if (code) code.hidden = armed ? !disarm : row.childElementCount === 0;
      });
      break;
    }
    case 'run': {
      const action = runAction(entity);
      const label = entity.domain === 'scene' ? t('activate') : entity.domain === 'script' ? t('run') : t('press');
      const slideKey: Key = entity.domain === 'script' ? 'slide.run' : 'slide.press';
      const control = actionControl(action, label, slideKey, label, 'chip');
      if (control) body.append(control);
      else if (offers(entity, action)) body.append(needsSecure());
      updates.push((e) => {
        // A scene or script has no state to show beyond when it last ran.
        state.textContent = isUnavailable(e) ? stateText(e) : '';
      });
      break;
    }
    case 'value':
      tile.classList.add('value');
      break;
  }

  const update = (next: Entity) => {
    entity = next;
    name.textContent = next.name;
    state.textContent = stateText(next);
    const iconName = iconOf(next);
    if (iconName !== shownIcon) {
      glyph.replaceChildren(icon(iconName));
      shownIcon = iconName;
    }
    const unavailable = isUnavailable(next);
    tile.classList.toggle('active', !unavailable && isActive(next));
    tile.classList.toggle('unavailable', unavailable);
    for (const control of controls) control.disabled = unavailable || ctx.readOnly;
    for (const fn of updates) fn(next);
  };
  // Simple mode hides these: a tile that only says the person can't use it.
  if (controls.length === 0 && body.querySelector('.tile-note')) tile.classList.add('no-access');
  update(entity);
  return { el: tile, signature: signatureOf(entity, ctx), update };
}
