# Building your own app

With the Home Assistant module, a Housekey app shows your devices and switches them with a few lines of code. Every device looks the same to an app, so any layout works: a wall panel grouped by room, a remote for the living room, a page for Grandma with three big buttons. The example app in the template ([`template/apps/home`](https://github.com/UseHousekey/housekey-home-assistant/tree/main/template/apps/home)) is the working reference: a complete app that does everything this guide describes, to copy from or change.

This guide covers what an app receives, how it calls actions, the secure actions, notifications, and what may be called. At the end is a prompt to give an AI tool that builds the app for you.

An app uses the toolkit `@housekey/client` (or `/_hk/client.js` without a bundler); its [app contract](https://github.com/UseHousekey/housekey/blob/main/docs/app-contract.md) describes the rest of what an app can do.

## The devices: live topics

Each group of the module (`home` by default) is a live topic, `homeassistant.home`. Subscribe to it, and the app gets every labelled entity at once, then every change as it happens, at most once a second per entity:

```ts
import { can, live, me } from '@housekey/client';
import type { HomeAssistantEntity } from '@housekey/home-assistant';

await me();
const entities = new Map<string, HomeAssistantEntity>();

if (can('homeassistant.home')) {
  live.subscribe('homeassistant.home', {
    reset: () => entities.clear(),                   // before the full list, after every (re)connect
    message: (data, key) => {                        // an entity, new or changed
      entities.set(key!, data as HomeAssistantEntity);
      render();
    },
    forget: (key) => {                               // it left the group, or Home Assistant removed it
      entities.delete(key);
      render();
    },
    status: (status) => showConnection(status),      // 'connecting', 'live', 'offline' or 'forbidden'
  });
}
```

The connection is shared by every topic of the page and reconnects by itself. An app with several groups subscribes to each topic the person has the permission for: the groups are the permissions in `(await me()).permissions` that match `^homeassistant\.[a-z][a-z0-9]*$`. An entity in two groups arrives on both. When the admin gives or takes a role while the app is open, `onMeChange(fn)` from `@housekey/client` calls `fn` with the new `me()` within about a second: subscribe to the groups the person gained and stop the ones they lost (the template's home app lays itself out again). Without it, someone who joined before they had a role sees no devices until they open the app again.

**An empty list, or values that don't change** while the status is `live`, usually mean Housekey can't reach Home Assistant (the server log says why); a tap on a control then answers 502 `homeassistant_unavailable`. Show a hint such as "No devices yet" rather than an empty page.

### An entity

```json
{
  "id": "light.kitchen",
  "domain": "light",
  "name": "Kitchen",
  "area": "Kitchen",
  "state": "on",
  "changed": "2026-12-21T18:02:11.000Z",
  "attributes": { "brightness": 180, "supported_color_modes": ["color_temp"], "color_temp_kelvin": 2700 },
  "actions": ["turn_on", "turn_off", "toggle"],
  "secureActions": []
}
```

```ts
interface HomeAssistantEntity {
  id: string;              // Home Assistant's entity id
  domain: string;          // the part before the dot: light, switch, sensor, cover, lock, …
  name: string;            // the friendly name, or the id when it has none
  area: string | null;     // the area of the entity or its device
  state: string;           // Home Assistant's state: "on", "off", "21.5", "locked", "unavailable", …
  changed: string;         // when the state last changed (ISO 8601)
  attributes: Record<string, unknown>;
  actions: string[];       // what anyone in the group may call
  secureActions: string[]; // what needs the group's .secure permission
}
```

The package exports this type, as imported above.

- **`state`** is always a text, as in Home Assistant: a sensor's `"21.5"`, a binary sensor's `"on"`, a cover's `"open"`, `"closed"`, `"opening"`. `"unavailable"` and `"unknown"` mean Home Assistant can't reach the device.
- **`attributes`** are Home Assistant's, so they differ per kind of device. Useful ones: `brightness` (0–255), `color_temp_kelvin`, `rgb_color` and `supported_color_modes` for lights; `current_position` for covers; `temperature`, `current_temperature`, `hvac_modes`, `hvac_action` for climate; `media_title`, `media_artist`, `volume_level`, `is_volume_muted`, `source_list` for media players; `unit_of_measurement` and `device_class` for sensors; `percentage` and `preset_modes` for fans; `options` for selects. Home Assistant's developer tools (Settings → Developer tools → States) show every attribute of a device.
- **Left out**: anything that can carry a credential (`entity_picture`, every name with `token`, `password`, `secret` or `api_key` in it, and addresses with a token or a password in them), so there are no camera or album pictures. An entity is at most 32 KB.
- **`actions` and `secureActions`** list what the module allows for that entity, so an app can show only the buttons that work.

## Calling an action

```ts
import { api } from '@housekey/client';

await api('homeassistant', '/call', { json: { entity: 'light.kitchen', action: 'turn_on', data: { brightness: 200 } } });
await api('homeassistant', '/call', { json: { entity: 'cover.living_room', action: 'set_cover_position', data: { position: 50 } } });
await api('homeassistant', '/call', { json: { entity: 'media_player.kitchen', action: 'volume_set', data: { volume_level: 0.3 } } });
```

`POST /api/homeassistant/call` with `{ "entity", "action", "data"?, "requestId"? }` answers `{ "ok": true }` once Home Assistant has done it. The new state then arrives on the live topic, usually within a second: show the state from the topic, not from the call.

### Secure actions

Unlocking a lock (`unlock`, `open`), disarming an alarm (`alarm_disarm`), opening or closing a cover that lets someone in (device class `garage`, `gate` or `door`), and every action of an entity the owner marked as secure are secure actions. The entity's `secureActions` lists them. They need:

- the group's `.secure` permission (`homeassistant.home.secure`): check `can('homeassistant.home.secure')` before showing the control;
- a `requestId`, made once per action: 8 to 128 letters, digits, `-` or `_`; `crypto.randomUUID()` gives one. If the same request arrives twice (a phone that resends after a bad connection), the second answers 409 `duplicate_request` and does nothing;
- at most 10 per person per minute, together with actions that carry a `code`; all actions together at most 60.

**Retrying.** Send the same `requestId` again when the first attempt got no answer (a network error) or a 502: after a 502 nothing happened, so the same id tries again. After a 504 the action may have happened: show the state from the topic and let the person decide, and use a new `requestId` if they try again. A 409 means an earlier request with this id reached Home Assistant: show the state from the topic, not an error.

```ts
async function unlock(entity: string) {
  const requestId = crypto.randomUUID(); // made once per action; send the same id again when retrying this request
  for (let attempt = 0; ; attempt++) {
    try {
      return await api('homeassistant', '/call', { json: { entity, action: 'unlock', requestId } });
    } catch (error) {
      const retry = error instanceof HousekeyError && (error.status === 0 || error.status === 502) && attempt < 2;
      if (!retry) throw error;
    }
  }
}
```

(`HousekeyError` comes from `@housekey/client`.) Make a secure action hard to do by accident: a slider to unlock, or a confirmation, rather than a single tap.

Every secure action and every action that carried a `code` is logged (the code itself never): `GET /api/homeassistant/log` answers `{ "entries": [{ "at", "person": { "id", "name" } | null, "entity", "action", "result" }] }`, newest first, for people with a `.secure` permission and only for their groups. `person` is `null` once that person was removed. `result` is `ok`, `timeout`, `unreachable`, `token_refused`, `refused` or `failed`.

### Errors

`api()` rejects with a `HousekeyError` with `status`, `code` and often a `reason`:

| status | code | when |
|---|---|---|
| 400 | `invalid_body` | The action or its data isn't allowed. `reason`: `read_only`, `unknown_action`, `unknown_key`, `invalid_value`, `missing_key`, `invalid_data`, `request_id` (a secure action without a valid `requestId`) or `not_an_object`. The message says what is allowed. |
| 403 | `forbidden` | A secure action without the group's `.secure` permission (`reason: secure_permission`); the log without any `.secure` permission. |
| 404 | `unknown_entity` | The entity doesn't exist, isn't labelled, or is in no group of this person. |
| 409 | `duplicate_request` | An earlier request with this `requestId` reached Home Assistant in the last 10 minutes; nothing was done again. Show the state from the topic. |
| 429 | `rate_limited` | More than 60 actions, or 10 secure ones or ones with a `code`, in a minute; `retryAfter` says when to try again. |
| 502 | `homeassistant_unavailable` | Nothing was done: Home Assistant couldn't be reached (`reason: unreachable`), refused the token (`token_refused`), refused the action (`refused`, for example a value the device doesn't support) or couldn't carry it out (`failed`, for example a device that is offline or jammed). A secure action may be sent again with the same `requestId`. |
| 503 | `module_unconfigured` | The module's address or token is not set, or not usable. |
| 504 | `homeassistant_timeout` | Home Assistant didn't answer within 12 seconds; the action may still have happened. |

## What may be called

`data` takes only the keys listed, of the type shown; anything else answers 400. Everything not listed is read only.

| domain | action | data |
|---|---|---|
| `light` | `turn_on` | `brightness` (whole number 0–255), `brightness_pct` (0–100), `color_temp_kelvin` (1000–20000), `rgb_color` ([r, g, b], each 0–255), `hs_color` ([hue 0–360, saturation 0–100]), `effect` (text), `transition` (seconds, 0–300) |
| | `turn_off`, `toggle` | `transition` |
| `switch`, `input_boolean` | `turn_on`, `turn_off`, `toggle` | |
| `fan` | `turn_on` | `percentage` (0–100), `preset_mode` (text) |
| | `turn_off`, `toggle` | |
| | `set_percentage` | `percentage`, required |
| | `oscillate` | `oscillating` (true or false), required |
| | `set_direction` | `direction` (`forward` or `reverse`), required |
| | `set_preset_mode` | `preset_mode`, required |
| `humidifier` | `turn_on`, `turn_off`, `toggle` | |
| | `set_humidity` | `humidity` (0–100), required |
| | `set_mode` | `mode` (text), required |
| `siren` | `turn_on` | `tone` (text), `duration` (seconds, 0–3600), `volume_level` (0–1) |
| | `turn_off`, `toggle` | |
| `cover` | `open_cover`, `close_cover`, `stop_cover`, `open_cover_tilt`, `close_cover_tilt`, `stop_cover_tilt` | |
| | `set_cover_position` | `position` (0–100), required |
| | `set_cover_tilt_position` | `tilt_position` (0–100), required |
| `valve` | `open_valve`, `close_valve` | |
| | `set_valve_position` | `position` (0–100), required |
| `climate` | `set_temperature` | `temperature`, `target_temp_low`, `target_temp_high` (numbers), `hvac_mode` |
| | `set_hvac_mode` | `hvac_mode` (`off`, `heat`, `cool`, `heat_cool`, `auto`, `dry`, `fan_only`), required |
| | `set_preset_mode` | `preset_mode`, required |
| | `set_fan_mode` | `fan_mode` (text; Home Assistant refuses a mode the entity doesn't list in `fan_modes`), required |
| | `set_swing_mode` | `swing_mode` (text; Home Assistant refuses a mode the entity doesn't list in `swing_modes`), required |
| | `set_swing_horizontal_mode` | `swing_horizontal_mode` (text; Home Assistant refuses a mode the entity doesn't list in `swing_horizontal_modes`; Home Assistant 2024.12 or later), required |
| | `turn_on`, `turn_off` | |
| `water_heater` | `set_temperature` | `temperature`, required; `operation_mode` |
| | `set_operation_mode` | `operation_mode`, required |
| | `turn_on`, `turn_off` | |
| `media_player` | `media_play`, `media_pause`, `media_play_pause`, `media_stop`, `media_next_track`, `media_previous_track`, `turn_on`, `turn_off` | |
| | `volume_set` | `volume_level` (0–1), required |
| | `volume_mute` | `is_volume_muted` (true or false), required |
| | `select_source` | `source` (one of the entity's `source_list`), required |
| `lock` | `lock`; **secure:** `unlock`, `open` | `code` (text) |
| `alarm_control_panel` | `alarm_arm_home`, `alarm_arm_away`, `alarm_arm_night`; **secure:** `alarm_disarm` | `code` (text) |
| `scene` | `turn_on` | `transition` |
| `script` | `turn_on` | |
| `button`, `input_button` | `press` | |
| `input_number`, `number` | `set_value` | `value` (number), required |
| `input_select`, `select` | `select_option` | `option` (one of the entity's `options`), required |
| `vacuum` | `start`, `pause`, `stop`, `return_to_base` | |
| `lawn_mower` | `start_mowing`, `pause`, `dock` | |

Texts are 1 to 255 characters (`code` at most 64). A cover with the device class `garage`, `gate` or `door` has every action but `stop_cover` as a secure action; so does a cover whose device class Housekey hasn't seen yet (its state was never received). An entity the owner marked as secure has every action as a secure action. The entity's `actions` and `secureActions` always say which applies.

**Not secure unless the owner marks them:** switches, buttons, scripts and scenes, and covers without such a device class. A relay that opens the garage door is a `switch` to Home Assistant; the module's README explains how the owner marks it as secure.

## Notifications

Home Assistant automations send notifications through Housekey (the module's README shows how). The app only offers the switch to turn them on for this device:

```ts
import { HousekeyError, push, type PushState } from '@housekey/client';

const labels: Record<PushState, string> = {
  on: 'Notifications on',
  off: 'Turn on notifications',
  blocked: 'Notifications are blocked in the settings',
  'install-first': 'Add this app to your home screen to get notifications',
  unsupported: 'This browser has no notifications',
};
button.textContent = labels[await push.state()];

button.onclick = async () => {
  // push.enable() must be the first await in the tap: browsers ask the permission only from a tap.
  try {
    button.textContent = labels[await push.enable()];
  } catch (error) {
    // 'network', 'push_unavailable' or 'view_as_read_only'
    button.textContent = error instanceof HousekeyError ? `Couldn't turn them on (${error.code})` : String(error);
  }
};
```

- **Ask from a tap**, never at start: `push.enable()` shows the browser's permission question.
- **On an iPhone or iPad** notifications work only in the app added to the home screen (Share → Add to Home Screen). `push.state()` is `install-first` in Safari: show how to add the app there.
- **`blocked`** means the person said no; only the browser's or phone's settings can change that. **`off`** means they haven't turned them on, or dismissed the question: offer the switch again.
- A tap on a notification opens its `url` (from the automation) or the start page.
- People get the notifications of the groups they have permission for; `.secure` targets go only to people with the group's `.secure` permission.

## A prompt for an AI tool

Copy this into an AI coding tool, with your own wishes added, and let it build the app in a Housekey instance (the template is a good start: its `apps/home` is an example to follow or replace):

```text
Build a Housekey app that shows my Home Assistant devices, grouped by area.

It is a web app in apps/<name> of a Housekey instance: Vite, TypeScript and plain DOM (no framework),
using @housekey/client. Read docs/build-your-own-app.md of @housekey/home-assistant (in
node_modules/@housekey/home-assistant or at github.com/UseHousekey/housekey-home-assistant) and the
app contract (github.com/UseHousekey/housekey/blob/main/docs/app-contract.md) first.

- Call me() first. The groups are the person's permissions (from (await me()).permissions) that
  match ^homeassistant\.[a-z][a-z0-9]*$; for each, subscribe to the live topic with that name with
  live.subscribe: clear the list on reset, store each entity by its key on message, remove it on
  forget. Show a small dot for the status, and a hint when the list stays empty. With
  onMeChange(fn), lay the page out again for the new me() when the admin changes the person's roles.
- Group the tiles by entity.area ("Other" when null), sorted by name. Show the state with units
  (attributes.unit_of_measurement) and draw controls only for the actions in entity.actions:
  a toggle for on/off devices, a brightness slider for lights (attributes.brightness, 0-255),
  up/stop/down for covers, -/+ for climate (attributes.temperature) with on/off, the mode
  (attributes.hvac_modes) and the fan and swing modes it lists, play/pause and volume for
  media players, a choice of attributes.options for selects, a button for scenes, scripts and buttons, plain values for sensors.
- Call actions with api('homeassistant', '/call', { json: { entity, action, data } }). Don't change
  the tile until the new state arrives on the topic. Show errors (HousekeyError code and message).
- Actions in entity.secureActions (unlock, open a garage door, disarm) only when
  can('homeassistant.<group>.secure'): use a slide-to-confirm control. Make one requestId
  (crypto.randomUUID()) per action and send that same id again only when retrying after a network
  error or a 502. After a 504, show the state from the topic and make a new id if the person tries
  again. A 409 means it already reached Home Assistant: show the state, not an error.
- Add a notifications switch: show await push.state() and handle every value (on, off, blocked,
  install-first, unsupported); call push.enable() as the first await in the tap and catch its
  HousekeyError. For 'install-first' explain how to add the app to the home screen on iPhone.
- Make it work well on a phone and on a wall tablet, with large touch targets and a dark mode.
```
