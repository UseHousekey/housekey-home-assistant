// EXAMPLE app: the household's devices from Home Assistant, grouped by area, live. One app serves the
// whole household and adapts to the person from me(), see
// https://github.com/UseHousekey/housekey/blob/main/docs/app-contract.md#one-app-for-everyone
// and the module's guide: node_modules/@housekey/home-assistant/docs/build-your-own-app.md.
// All person and device data is rendered with textContent, never as HTML.
import { api, can, HousekeyError, install, live, me, onAppChange, onMeChange, pairing, push, signOut, type LiveStatus, type Me, type PushState } from '@housekey/client';
import { byArea, groupsOf, humanise, newRequestId, summarise, type Entity } from './devices';
import { setLocale, t, tOr, type Key } from './i18n';
import { addToHomeScreen, installable, offerNow, onDesktop, whileInstallable } from './install';
import { createTile, signatureOf, type Tile, type TileContext } from './tiles';
import './style.css';

const main = document.getElementById('main')!;
const footer = document.getElementById('footer')!;
const toast = document.getElementById('toast')!;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const KNOWN_ERRORS = new Set(['network', 'view_as_read_only', 'forbidden', 'unknown_entity', 'homeassistant_unavailable', 'homeassistant_timeout', 'module_unconfigured', 'push_unavailable']);

function errorText(err: unknown): string {
  if (!(err instanceof HousekeyError)) return t('error.other', { code: 'error' });
  if (err.code === 'rate_limited') return t('error.rate_limited', { seconds: err.retryAfter ?? 60 });
  return KNOWN_ERRORS.has(err.code) ? t(`error.${err.code}` as Key) : t('error.other', { code: err.code });
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showError(err: unknown): void {
  toast.textContent = errorText(err);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.hidden = true), 6000);
}

/**
 * Sends one action. A secure action gets a requestId, and the same id is sent again only when the
 * request may not have arrived (a network error) or Home Assistant was unreachable; a 409 means an
 * earlier try reached Home Assistant. A refusal is final, and every try costs a slot of the secure limit.
 */
async function call(entity: Entity, action: string, data?: Record<string, unknown>): Promise<void> {
  const secure = entity.secureActions.includes(action);
  const requestId = secure ? newRequestId() : undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      await api('homeassistant', '/call', { json: { entity: entity.id, action, ...(data ? { data } : {}), ...(requestId ? { requestId } : {}) } });
      return;
    } catch (err) {
      if (err instanceof HousekeyError && err.code === 'duplicate_request') return;
      const retry = secure && err instanceof HousekeyError && (err.status === 0 || (err.status === 502 && err.reason === 'unreachable')) && attempt < 2;
      if (!retry) {
        showError(err);
        return;
      }
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
}

function greeting(name: string): string {
  const hour = new Date().getHours();
  const part = hour < 6 ? 'night' : hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : hour < 23 ? 'evening' : 'night';
  return t(`greeting.${part}` as Key, { name });
}

/** The connection dot: live when every topic it may read is live; a topic that became forbidden only loses its devices. */
function connectionDot(groups: string[], onChange: (status: LiveStatus) => void) {
  const dot = document.getElementById('dot')!;
  const statuses = new Map<string, LiveStatus>(groups.map((g) => [g, 'connecting']));
  let shown: LiveStatus | undefined;
  const show = () => {
    const all = [...statuses.values()];
    const open = all.filter((s) => s !== 'forbidden');
    const status: LiveStatus = open.length === 0 ? 'forbidden' : open.every((s) => s === 'live') ? 'live' : open.includes('offline') ? 'offline' : 'connecting';
    dot.dataset.status = status;
    const label = t(`connection.${status}`);
    dot.title = label;
    dot.setAttribute('aria-label', label);
    if (status !== shown) onChange(status);
    shown = status;
  };
  return (group: string, status: LiveStatus) => {
    statuses.set(group, status);
    show();
  };
}

/**
 * How long a group gets to send its kept values again after a (re)connect. The server sends them one
 * by one with no end marker, so a device counts as gone only when it didn't come back within this time.
 */
const SETTLE_MS = 1500;
/** A connection that isn't back within this time is shown in words, not just by the dot. */
const OFFLINE_NOTICE_MS = 3000;

interface GroupState {
  entities: Map<string, Entity>;
  /** Devices held from before the last reset that haven't been sent again yet. */
  stale: Set<string>;
  /** Live for SETTLE_MS since the last reset, or forbidden: what it holds is complete. */
  settled: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/** The devices of every group, merged by entity id, laid out by area; `stop()` ends its live subscriptions. */
function deviceBoard(who: Me, groups: string[], readOnly: boolean): { box: HTMLElement; stop: () => void } {
  const board = el('div', 'board');
  const banner = el('p', 'banner');
  banner.hidden = true;
  banner.setAttribute('role', 'status');
  const summary = document.getElementById('summary')!;
  const perGroup = new Map<string, GroupState>(groups.map((g) => [g, { entities: new Map(), stale: new Set(), settled: false }]));
  const tiles = new Map<string, Tile>();
  const groupsByEntity = new Map<string, Set<string>>();
  const loading = el('p', 'muted loading', t('loading'));
  let layoutKey = '';

  const ctx: TileContext = {
    readOnly,
    canSecure: (entity) => [...(groupsByEntity.get(entity.id) ?? [])].some((g) => can(`homeassistant.${g}.secure`)),
    call,
  };

  const merged = () => {
    const out = new Map<string, Entity>();
    groupsByEntity.clear();
    for (const [group, { entities }] of perGroup) {
      for (const [id, entity] of entities) {
        out.set(id, entity);
        const set = groupsByEntity.get(id) ?? new Set();
        set.add(group);
        groupsByEntity.set(id, set);
      }
    }
    return out;
  };

  let scheduled = false;
  let stopped = false;
  const render = () => {
    scheduled = false;
    if (stopped) return;
    const entities = merged();
    for (const [id, tile] of tiles) {
      if (!entities.has(id)) {
        tile.el.remove();
        tiles.delete(id);
      }
    }
    for (const entity of entities.values()) {
      const tile = tiles.get(entity.id);
      if (tile && tile.signature === signatureOf(entity, ctx)) tile.update(entity);
      else {
        const next = createTile(entity, ctx);
        tile?.el.replaceWith(next.el);
        tiles.set(entity.id, next);
      }
    }
    document.body.dataset.devices = String(entities.size);
    if (entities.size === 0) {
      summary.textContent = '';
      layoutKey = '';
      if (![...perGroup.values()].every((g) => g.settled)) {
        board.replaceChildren(loading);
        return;
      }
      const hint = el('div', 'empty');
      hint.append(el('h2', undefined, t('emptyTitle')), el('p', undefined, t('emptyBody')));
      if (can('admin')) hint.append(el('p', 'muted', t('emptyAdmin')));
      board.replaceChildren(hint);
      return;
    }
    const areas = byArea(entities.values(), who.locale);
    const key = JSON.stringify(areas.map((a) => [a.name, a.entities.map((e) => e.id)]));
    if (key !== layoutKey) {
      layoutKey = key;
      board.replaceChildren(
        ...areas.map((area) => {
          const section = el('section', 'area');
          const grid = el('div', 'grid');
          grid.append(...area.entities.map((e) => tiles.get(e.id)!.el));
          section.append(el('h2', 'area-name', area.name ?? t('noArea')), grid);
          return section;
        }),
      );
    }
    const { lightsOn, attention } = summarise(entities.values());
    const lights = lightsOn === 0 ? t('summary.lightsNone') : lightsOn === 1 ? t('summary.lightsOne') : t('summary.lightsMany', { count: lightsOn });
    summary.textContent = [lights, ...attention.map((e) => `${e.name}: ${tOr(`state.${e.state}`, humanise(e.state))}`)].join(' · ');
  };
  // Many messages arrive together after a (re)connect: lay out once per frame.
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(render);
  };

  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const notice = (status: LiveStatus) => {
    clearTimeout(noticeTimer);
    const show = () => {
      banner.textContent = status === 'forbidden' ? t('connection.forbiddenNotice') : tiles.size > 0 ? t('connection.offline') : t('connection.waiting');
      banner.hidden = false;
      board.classList.add('offline');
    };
    if (status === 'live') {
      banner.hidden = true;
      board.classList.remove('offline');
    } else if (status === 'forbidden') show();
    else noticeTimer = setTimeout(show, OFFLINE_NOTICE_MS);
  };

  board.append(loading);
  const setStatus = connectionDot(groups, notice);
  const stops: (() => void)[] = [];
  for (const group of groups) {
    const state = perGroup.get(group)!;
    const settle = () => {
      for (const key of state.stale) state.entities.delete(key);
      state.stale.clear();
      state.settled = true;
      schedule();
    };
    const stop = live.subscribe(`homeassistant.${group}`, {
      reset: () => {
        state.stale = new Set(state.entities.keys());
        state.settled = false;
        clearTimeout(state.timer);
        state.timer = setTimeout(settle, SETTLE_MS);
      },
      message: (data, key) => {
        if (!key) return;
        state.entities.set(key, data as Entity);
        state.stale.delete(key);
        schedule();
      },
      forget: (key) => {
        state.entities.delete(key);
        state.stale.delete(key);
        schedule();
      },
      status: (status) => {
        setStatus(group, status);
        if (status === 'forbidden') {
          clearTimeout(state.timer);
          state.entities.clear();
          settle();
        }
      },
    });
    stops.push(() => {
      clearTimeout(state.timer);
      stop();
    });
  }
  const box = el('div', 'devices');
  box.append(banner, board);
  return {
    box,
    stop: () => {
      stopped = true;
      clearTimeout(noticeTimer);
      for (const stop of stops) stop();
    },
  };
}

function notificationsSwitch(readOnly: boolean): HTMLElement {
  const row = el('div', 'setting');
  const label = el('span', 'setting-label', t('notifications'));
  const toggle = el('button', 'switch');
  toggle.type = 'button';
  toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-label', t('notifications'));
  toggle.append(el('span', 'switch-thumb'));
  const note = el('p', 'muted small');
  note.hidden = true;
  row.append(label, toggle);
  const box = el('div', 'settings');
  box.append(row, note);

  const show = (state: PushState) => {
    toggle.setAttribute('aria-checked', String(state === 'on'));
    const explain = state === 'blocked' || state === 'install-first' || state === 'unsupported' ? state : null;
    toggle.disabled = readOnly || explain !== null;
    note.hidden = !explain;
    if (explain) note.textContent = t(`push.${explain}`);
    box.dataset.push = state;
  };
  toggle.addEventListener('click', () => {
    const on = toggle.getAttribute('aria-checked') === 'true';
    // push.enable() must be the first await of the tap: browsers ask only from a tap.
    const change = on ? push.disable() : push.enable();
    toggle.disabled = true;
    change.then(show, (err) => {
      showError(err);
      void push.state().then(show);
    });
  });
  void push.state().then(show);
  return box;
}

/** A shortcut only people with the admin permission see. The server still checks it on every admin call. */
function householdTile(): HTMLElement {
  const link = el('a', 'shortcut', t('householdTile'));
  link.href = '/admin/';
  const nav = el('nav', 'shortcuts');
  nav.setAttribute('aria-label', t('shortcuts'));
  nav.append(link);
  return nav;
}

/** The greeting names the page, so focus lands there when an install screen closes. */
function focusGreeting(): void {
  const greeting = document.getElementById('greeting')!;
  greeting.tabIndex = -1;
  greeting.focus();
}

/** Call straight from a tap. Focus goes back to `from` afterwards, or to the greeting when that is gone. */
function addFromTap(from?: HTMLElement): void {
  const refocus = () => (from?.isConnected && !from.closest('[hidden]') ? from.focus() : focusGreeting());
  addToHomeScreen().then(refocus, (err) => {
    showError(err);
    refocus();
  });
}

/** A browser that offers installing a little late may still bring up the offer this long after start, not later. */
const OFFER_WINDOW_MS = 5000;

/** Full screen, once per browser on a phone or tablet that can add the app; see offerNow(). */
function offerInstall(): void {
  // Not over another dialog, and not while someone is already using a control.
  if (document.querySelector('dialog[open], [data-hk-install]') || (document.activeElement && document.activeElement !== document.body)) return;
  if (!offerNow()) return;
  const heading = el('h2', undefined, t('install.heading'));
  heading.id = 'offer-heading';
  // The icon people will look for on their home screen; the heading already says what it is.
  const icon = el('img', 'offer-icon');
  icon.src = 'icon-512.png';
  icon.alt = '';
  const add = el('button', 'primary', t('install.add'));
  add.type = 'button';
  const browser = el('button', 'link', t('install.browser'));
  browser.type = 'button';
  const offer = el('dialog', 'offer');
  offer.setAttribute('aria-labelledby', heading.id);
  offer.append(icon, heading, el('p', undefined, t('install.why')), add, browser);
  let adding = false;
  add.addEventListener('click', () => {
    adding = true;
    // The framework's steps can't show above a modal dialog, so it closes first.
    offer.close();
    addFromTap();
  });
  browser.addEventListener('click', () => offer.close());
  const stop = install.onChange(() => installable() || offer.close());
  offer.addEventListener('close', () => {
    stop();
    offer.remove();
    if (!adding) focusGreeting();
  });
  document.body.append(offer);
  offer.showModal();
}

/** A quiet line above the notifications switch while this browser can add the app; `stops` gets what ends its watching. */
function installLine(stops: (() => void)[]): HTMLElement {
  const text = el('p', 'setting-label', t(onDesktop() ? 'install.desktopHint' : 'install.hint'));
  text.id = 'install-hint';
  const button = el('button', 'chip', t('install.button'));
  button.type = 'button';
  button.setAttribute('aria-describedby', text.id);
  button.addEventListener('click', () => addFromTap(button));
  const row = el('div', 'setting');
  row.append(text, button);
  const box = el('div', 'settings install');
  box.append(row);
  stops.push(whileInstallable((yes) => (box.hidden = !yes)));
  return box;
}

function pairingSection(): HTMLElement {
  const show = el('button', 'chip', t('pairButton'));
  show.type = 'button';
  show.addEventListener('click', () => void pairing.show().catch(showError));
  const section = el('section', 'pairing');
  section.append(el('h2', undefined, t('pairHeading')), el('p', undefined, t('pairBody')), show);
  return section;
}

/** Ends the live subscriptions and listeners of what is shown now. */
let stopShown: (() => void) | null = null;

/** Lays out the page for `who`; again, in place, whenever the admin changes the person's roles or settings. */
function show(who: Me): void {
  setLocale(who.locale);
  document.title = t('title');
  document.getElementById('title')!.textContent = t('title');
  document.getElementById('greeting')!.textContent = greeting(who.person.name);

  const readOnly = who.viewAs !== null;
  // Settings are free-form JSON the admin edits per person; read them defensively.
  const simple = who.settings.simpleMode === true;
  document.body.classList.toggle('simple', simple);
  const stops: (() => void)[] = [];
  const sections: Node[] = [];
  if (readOnly) sections.push(el('p', 'notice', t('viewAs', { admin: who.viewAs!.adminName, name: who.person.name })));
  if (can('admin') && !readOnly) sections.push(householdTile());
  const groups = groupsOf(who.permissions);
  document.getElementById('dot')!.hidden = groups.length === 0;
  document.getElementById('summary')!.textContent = '';
  if (groups.length === 0) sections.push(el('p', 'notice', t('noAccess')));
  else {
    const board = deviceBoard(who, groups, readOnly);
    stops.push(board.stop);
    sections.push(board.box);
  }
  main.replaceChildren(...sections);

  // Pairing codes sign in an installed app on iPhone that starts signed out. The admin pairs from
  // the admin section, and nobody can create one while the admin views as them.
  if (!readOnly && !can('admin') && install.platform() === 'ios-safari') main.append(pairingSection());
  const end: Node[] = [];
  // Not while the admin views the app as someone: installing is that person's own choice.
  if (!readOnly) end.push(installLine(stops));
  if (groups.length) end.push(notificationsSwitch(readOnly));
  // Simple mode leaves out sign-out, so a shared tablet or a less confident person can't lose the session by accident.
  if (!readOnly && !simple) {
    const out = el('button', 'link', t('signOut'));
    out.type = 'button';
    out.addEventListener('click', () => void signOut().catch(showError));
    end.push(out);
  }
  footer.replaceChildren(...end);
  // Stopped after the new board subscribed, so a group both boards show is replayed from what the
  // page already holds instead of waiting for the server.
  stopShown?.();
  stopShown = () => {
    for (const stop of stops) stop();
  };
}

async function start() {
  onAppChange();
  let who: Me;
  try {
    who = await me();
  } catch (err) {
    main.replaceChildren(el('p', 'notice', errorText(err)));
    return;
  }
  show(who);
  // A role given while the app is open (also to someone who had none, with nothing to subscribe to
  // yet) shows its devices without a reload.
  onMeChange(show);
  document.body.dataset.ready = 'true';
  if (who.viewAs === null) {
    offerInstall();
    setTimeout(install.onChange(offerInstall), OFFER_WINDOW_MS);
  }
}

void start();
