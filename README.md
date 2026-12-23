# Housekey for Home Assistant

`@housekey/home-assistant` is a [Housekey](https://github.com/UseHousekey/housekey) module that brings your Home Assistant devices into your family's own apps. You choose the devices in Home Assistant with a label; everyone you invite to Housekey sees them live, can switch them, and gets notifications from your automations, without a Home Assistant account of their own.

- **Live state** of every labelled device, with its attributes (brightness, temperatures, what's playing, battery levels), its area and its name.
- **Actions**: lights, switches, covers, climate, media players, locks, alarms, scenes, scripts and more, through a fixed list of what may be done per kind of device.
- **Secure actions** (unlocking, opening a garage door or gate, disarming the alarm, and any device you mark as secure) need a separate permission, are protected against accidental repeats and are logged.
- **Notifications** from Home Assistant automations to the phones and computers of the right people.

![The template's home app on a phone: Alice's home with the garage door, the hall and a locked front door in light mode, and the kitchen and living room lights in dark mode](docs/images/home-app.webp)

The quickest start is the **template** in [`template/`](template/), a complete Housekey instance with this module and an example home app; its README walks through it. The home app ([`template/apps/home`](template/apps/home)) is the working reference for an app of your own; [Building your own app](docs/build-your-own-app.md) describes the API.

## Compared with the Home Assistant app

**How the Home Assistant app connects.** You enter your Home Assistant address, then sign in on Home Assistant's own login page with a Home Assistant user name and password. Every family member needs their own Home Assistant account, and sees Home Assistant's interface with everything their account can reach.

**How Housekey connects.** You give Housekey the address and one access token, once. Family members sign in to Housekey with an invite link, never get a Home Assistant account, and only see the devices you labelled for them, in an app made for your household: a wall panel, a remote for the living room, a page for Grandma with three buttons.

**What this module covers**, enough to replace the Home Assistant app for daily use:

- live state with attributes;
- the actions in [the list below](#what-apps-can-do);
- areas and names;
- notifications from automations.

**What it doesn't do:**

- history and graphs, and the logbook;
- camera images (a camera shows its state, not its picture);
- the companion app's phone sensors (location, battery);
- voice;
- maps;
- energy;
- configuring Home Assistant: that stays in Home Assistant, on purpose.

## Setting it up

You need Home Assistant 2024.4 or later (labels came in that version), an administrator account on it, and a Housekey instance with this module (the template is one).

### 1. A Home Assistant user for Housekey

Housekey talks to Home Assistant as a user of its own, so you can see what it does and switch it off without affecting anyone else.

1. In Home Assistant, go to **Settings → People** and choose **Add person**. Name it **Housekey** and turn on **Allow login**. Choose a user name and a password, and keep **Administrator** off. Turn on **Can only log in from the local network** if Housekey runs at home (Docker next to Home Assistant); leave it off for Cloudflare. This also makes an entity `person.housekey`, which does no harm. (With **Advanced mode** on in your profile, **Settings → People → Users** works too.)
2. Sign out, and sign in as **Housekey** with that user name and password.
3. Open the profile (click the name at the bottom left), tab **Security**, and under **Long-lived access tokens** choose **Create token**. Name it "Housekey" and copy the token: Home Assistant shows it only once.
4. Sign out, and sign in as yourself again.

The token gives whoever has it everything the Housekey user may do in Home Assistant. Housekey keeps it on the server: it never reaches a browser, a log line or a notification.

### 2. Label the devices to share

1. In Home Assistant, go to **Settings → Areas, labels & zones → Labels** and create a label named **Housekey**. Its id is `housekey`.
2. Put the label on the devices to share (**Settings → Devices & services → Devices**, select several and choose **Add label**), or on single entities.

A label on a device shares its main entities, not its configuration and diagnostic entities (such as a restart button or a signal strength); put the label on such an entity itself to share it. Labelling is a deliberate choice per device: there is no "share everything" switch.

Changes to labels reach open apps within a few seconds, and everything else within 10 minutes.

**Climate devices.** The template's home app shows an airco or thermostat as one tile: the target temperature with warmer and cooler, a switch to turn it off and on, its mode (heat, cool, dry and so on, as far as the device has them), and its fan and swing settings when the device has them. A label on the device also shares its other main entities, such as its energy use and indoor and outdoor temperature, each as a tile of its own; the fan speed and swing selects some integrations add are changeable tiles too. If you only want the one tile, put the label on the climate entity alone instead of on the device.

**Sharing a location.** A `person` or `device_tracker` entity shows where someone is. Labelling one shares that person's location with everyone in the group, so only do that with their agreement.

**What counts as secure.** Housekey knows which actions let someone in by the kind of device: unlocking a lock, disarming the alarm, and opening or moving a cover whose device class is garage, gate or door (or not known yet). **A switch, button, script or scene that opens a door, unlocks or disarms is not secure by itself**, and neither is a cover without such a device class: everyone in the group can use it. Many garage doors and gates are a relay switch or a button in Home Assistant. For each such device, do one of these:

- mark it as secure in the group's options, so every action of it needs the secure permission, a `requestId` and is logged:

  ```ts
  homeAssistant({
    groups: { home: { label: 'housekey', name: 'Home', secure: ['switch.garage_relay', 'script.open_front_door'] } },
  });
  ```

- put it in a separate group for the people who may use it;
- or make it a cover with device class `garage` (or a lock) with a template in Home Assistant.

### 3. Housekey

Start from the template, on Cloudflare with its button:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/UseHousekey/housekey-home-assistant/tree/main/template)

or on your computer with `npm create @housekey@latest my-home -- --template home-assistant`; the [template's README](template/README.md) covers both, and Docker. It asks for three secrets:

| secret | what to set |
|---|---|
| `HOMEASSISTANT_URL` | Home Assistant's address, only the scheme and host: at home its IP address, such as `http://192.168.1.20:8123`; on Cloudflare an https address such as `https://ha.example.com` or your Nabu Casa address (see [Reaching Home Assistant](#reaching-home-assistant)). |
| `HOMEASSISTANT_TOKEN` | The token from step 1. |
| `HOMEASSISTANT_NOTIFY_SECRET` | Optional, for notifications (step 5): a random value of at least 32 characters: `openssl rand -hex 32` makes one, or let your password manager make a password of 40 characters. |

To add the module to an instance you already have instead:

```sh
npm install @housekey/home-assistant
```

```ts
// src/modules.ts
import { homeAssistant } from '@housekey/home-assistant';

export const modules = [
  homeAssistant(), // the same as { groups: { home: { label: 'housekey', name: 'Home' } } }
];
```

and set the three secrets as your instance's README describes (`.dev.vars` for `wrangler dev`, `npx wrangler secret put HOMEASSISTANT_TOKEN` on Cloudflare, `.env` with Docker). With Docker, a value in `.env` only reaches Housekey through a line per secret under `environment:` in `compose.yaml`:

```yaml
      HOMEASSISTANT_URL: ${HOMEASSISTANT_URL:-}
      HOMEASSISTANT_TOKEN: ${HOMEASSISTANT_TOKEN:-}
      HOMEASSISTANT_NOTIFY_SECRET: ${HOMEASSISTANT_NOTIFY_SECRET:-}
```

For Cloudflare, add their names to `.dev.vars.example`, and an entry per secret to `cloudflare.bindings` in `package.json`, so the Deploy form asks for them:

```json
"HOMEASSISTANT_URL": { "description": "Home Assistant's https address, such as https://ha.example.com" }
```

### 4. The admin section

Finish Housekey's setup, then under **Roles** give a role **Home: devices** (`homeassistant.home`) to everyone who should see and use the devices, and **Home: locks and doors** (`homeassistant.home.secure`) to those who may also unlock, open the garage door and disarm the alarm. A role needs both: **Home: locks and doors** alone gives no devices, though it does get the notifications sent to `home.secure`. Then send the invites.

### 5. Notifications (optional)

With `HOMEASSISTANT_NOTIFY_SECRET` set, Home Assistant automations can send notifications to the family's devices. Each person turns notifications on in the app, on each device. On an iPhone or iPad that works only in the app added to the home screen.

Add this to Home Assistant's `configuration.yaml` and restart Home Assistant:

```yaml
notify:
  - name: housekey
    platform: rest
    resource: https://home.example.com/api/homeassistant/notify
    method: POST_JSON
    headers:
      Authorization: !secret housekey_notify
    title_param_name: title
    target_param_name: target
```

and to `secrets.yaml`, with the same value as `HOMEASSISTANT_NOTIFY_SECRET`:

```yaml
housekey_notify: "Bearer 5f0c…the secret…"
```

`method: POST_JSON` sends the message as JSON (`Content-Type: application/json`), which Housekey needs. An automation then notifies like any other notify action:

```yaml
action: notify.housekey
data:
  title: Front door
  message: The front door has been open for 10 minutes.
  target: home
```

- **`target`** is a group id (`home`) for everyone with that group's devices permission, or `home.secure` for those who may also unlock. Without a target, everyone with any Home Assistant permission gets it. These `notify` lines send only the first target of a list; for several groups in one notification, use the `rest_command` below.
- **A newer notification with the same title replaces the older one** on the device, so a repeated alarm doesn't pile up. Give each automation its own title, so "the washing machine is done" doesn't replace "the back door is open". Without a title, notifications with the same message replace each other.
- **A typo shows up in Home Assistant's log:** an unknown target answers 400.

**If the `notify` lines don't work** with your Home Assistant version, or to say which device a notification is about, use a `rest_command` instead:

```yaml
rest_command:
  housekey_notify:
    url: https://home.example.com/api/homeassistant/notify
    method: post
    content_type: application/json
    headers:
      Authorization: !secret housekey_notify
    payload: >-
      {{ {"message": message, "title": title | default(""), "target": target | default([]),
          "data": {"entity": entity | default(""), "url": url | default("")}} | tojson }}
```

```yaml
action: rest_command.housekey_notify
data:
  title: Front door
  message: The front door has been open for 10 minutes.
  entity: lock.front_door
```

With `entity`, the notification goes to everyone in a group with that device, and replaces earlier notifications about the same device. `url` is a page of your Housekey that a tap opens, such as `/apps/home/`.

**What Home Assistant's log shows** when Housekey refuses a notification (look for the status code in the error):

| status | meaning |
|---|---|
| 400 | The body is wrong; Housekey's answer says why in its `reason`, such as `unknown_target` or `unknown_entity`. |
| 401 | The `Authorization` header is missing, or its secret is not the one Housekey has. |
| 415 | The request isn't JSON: use `method: POST_JSON`, or `content_type: application/json` in a `rest_command`. |
| 429 | Home Assistant's address sent 10 wrong secrets within 10 minutes. Housekey then refuses every notification from that address, even with the right secret, until the 10 minutes are over. A single automation with an old secret is enough to cause this, so after changing the secret, change it everywhere at once. |
| 503 | `HOMEASSISTANT_NOTIFY_SECRET` is not set in Housekey, or shorter than 32 characters. |

## Reaching Home Assistant

- **On Cloudflare**, Housekey runs in Cloudflare's network, so Home Assistant needs an HTTPS address on port 443 that is reachable from the internet: your Nabu Casa remote address (`https://….ui.nabu.casa`), a [Cloudflare Tunnel](https://www.home-assistant.io/integrations/cloudflare/) (free) or a reverse proxy with a certificate.
- **On Docker next to Home Assistant**, Home Assistant's IP address works and nothing is exposed to the internet: `http://192.168.1.20:8123`. Give Home Assistant a fixed address in your router, so it doesn't change. Names ending in `.local`, such as `homeassistant.local`, usually don't work inside a Docker container (it can't look them up), and `localhost` there means the Housekey container itself. Notifications need Home Assistant to reach Housekey, which it does on the same network.
- **Plain `http://` only on the home network.** Housekey accepts `http://` only for private addresses (`192.168.x.x`, `10.x.x.x`, `172.16.x.x` to `172.31.x.x`) and `.local` names, so the token never crosses the internet unencrypted. A name such as `http://homeassistant` without `.local` is refused; use its address instead.
- **Only the scheme and host**, plus a path if a proxy needs one: `https://example.com/ha` works when a proxy serves Home Assistant under `/ha`. An address copied from the browser often ends in a page, such as `/lovelace/0`; leave that out.

## Several groups

Each group has its own label, its own permissions and its own live topic. A device can be in several groups.

```ts
homeAssistant({
  groups: {
    home: { label: 'housekey', name: 'Home' },
    garden: { label: 'housekey_garden', name: { en: 'Garden', nl: 'Tuin' } },
    porch: { entities: ['light.porch'], name: 'Porch' }, // without a label
    garage: { entities: ['switch.garage_relay'], secure: ['switch.garage_relay'], name: 'Garage' },
  },
});
```

- **`label`** takes the devices and entities with that label, **`entities`** adds entity ids without a label, and **`secure`** lists entity ids whose every action is secure (see [What counts as secure](#2-label-the-devices-to-share)). An entity that one group marks as secure is secure in every group it is in.

- **Group ids** are a lower-case letter followed by at most 15 lower-case letters or digits; at most 16 groups.
- **Label ids** are Home Assistant's own: the label "Housekey garden" has the id `housekey_garden`. Home Assistant shows it in the label's settings.
- **Per group `g`**: the permissions `homeassistant.g` (see and use its devices, and get its notifications) and `homeassistant.g.secure` (the secure actions; needs `homeassistant.g` too), and the live topic `homeassistant.g`.
- **Groups are fixed in code**, because Housekey's permissions are fixed when it starts; the devices in a group change in Home Assistant, without a deploy.

Wrong options stop the instance at startup with a message naming each problem.

## What apps can do

Apps get each labelled entity on the group's live topic and call actions with `POST /api/homeassistant/call`. [Building your own app](docs/build-your-own-app.md) has the details and the full list. In short:

| kind | actions | secure |
|---|---|---|
| lights, switches, fans, humidifiers, sirens | on, off, toggle, brightness, colour, speed, … | |
| covers, valves | open, close, stop, position, tilt | covers that are garage doors, gates or doors, or whose device class isn't known yet: everything but stop |
| climate, water heaters | temperature, mode, preset, fan mode, swing mode, on, off | |
| media players | play, pause, stop, next, previous, volume, mute, source, on, off | |
| locks | lock | unlock, open |
| alarm panels | arm home, away, night | disarm |
| scenes, scripts, buttons, numbers, selects, vacuums, lawn mowers | turn on, press, set value, select option, start, pause, stop, dock | |
| sensors, binary sensors, weather, sun, people, device trackers, updates, events, cameras and anything else | read only | |
| anything in a group's `secure` list | | every action |

**Secure actions** need the group's `.secure` permission and a `requestId` per action, so a resent request does nothing a second time. Each person may do 60 actions a minute, of which 10 secure ones or ones that carry a code (such as arming the alarm with its code, so nobody can try codes until one works). Every secure action and every action with a code is written to a log of the latest 1,000 (never the code itself), which people with a `.secure` permission see at `GET /api/homeassistant/log`, for their groups.

## Free plan

On Cloudflare's free plan, the connection to Home Assistant lives in Housekey's Durable Object, which is billed for the time it is awake: while someone has the app open, plus a minute. Phones close the connection when the app goes to the background, so a household uses a small part of the daily allowance. **A wall tablet that never closes the app** keeps it awake all day: about 11,000 of the 13,000 GB-s a day the free plan includes. That fits, only just; with two such tablets, or other Workers on the same account using Durable Objects, consider the paid plan, or let the tablet's screen saver close the app.

A job also refreshes the list of labelled devices every 10 minutes. It runs in Housekey's existing once-a-minute tick, so it adds no requests.

## Revoking access

- **The token:** in Home Assistant, sign in as the Housekey user, delete the token under **Security**, make a new one and set `HOMEASSISTANT_TOKEN` to it (Cloudflare: `npx wrangler secret put HOMEASSISTANT_TOKEN`; Docker: change `.env` and run `docker compose up -d`). Deleting the token alone switches Housekey's access off at once.
- **The notify secret:** make a new value and set it in Housekey and in Home Assistant's `secrets.yaml` at the same time (see 429 above).
- **A person:** take their role away in Housekey's admin section, or disable them.

## When something doesn't work

**An empty app, or values that don't change**, usually mean Housekey can't reach Home Assistant; a tap on a control then answers `homeassistant_unavailable`. The server log (Cloudflare: Workers & Pages → your Worker → Observability, or `npx wrangler tail`; Docker: `docker compose logs housekey`) says why, in lines starting with `homeassistant:` or `housekey: module homeassistant:`. Common ones:

- **"Home Assistant refused the token"**: the token was deleted, mistyped or belongs to another Home Assistant. Make a new one (step 1). Housekey tries again after 5 minutes, and the refresh job every 10 minutes.
- **"HOMEASSISTANT_URL uses plain http:// for an address outside your home network"**: see [Reaching Home Assistant](#reaching-home-assistant).
- **"could not connect to Home Assistant"** or **"could not open a connection to Home Assistant"**: the address is wrong, or not reachable from where Housekey runs. With Docker, use Home Assistant's IP address rather than a `.local` name. When the address has a path, the line names it; leave it out unless a proxy needs it.
- **"Home Assistant did not answer within 15 seconds"**: the address reaches something that isn't Home Assistant's WebSocket API, or Home Assistant is very busy.
- **"Home Assistant answered 500 to unlock on lock.front_door"**: Home Assistant couldn't carry out the action, for example because the device is offline or jammed; Home Assistant's own log says why.
- **"Home Assistant refused config/device_registry/list"**: the Housekey user may not read the device registry, so labels on devices are not seen. Put the labels on the entities instead.
- **A device doesn't show**: check that it has the label (or its device does, and it is not a configuration or diagnostic entity) and that the person's role has the group's permission.

## For module and app authors

- Module id `homeassistant`; routes under `/api/homeassistant/`; tables `homeassistant_entity` (which entities are in which groups, refreshed from the registries), `homeassistant_request` (recent actions per person, for the limits and `requestId`s, kept 10 minutes) and `homeassistant_action` (the log of secure actions and actions with a code); a job `refresh` every 10 minutes.
- The live source holds one WebSocket connection to Home Assistant while someone has a topic open. It subscribes to exactly the labelled entities, sends at most one message per entity per second, and reads the registries again 2 seconds after they change.
- Attributes that can carry a credential are never published: `entity_picture` and every attribute whose name contains `token`, `password`, `passwd`, `secret`, `api_key` or `apikey` (at any depth), and texts that look like an address with a token or a user name and password in it. An entity is at most 32 KB; its largest attributes are left out above that.
- The `HomeAssistantEntity`, `HomeAssistantGroup` and `HomeAssistantOptions` types and the `ALLOWLIST` are exported.

Contributing and releases: [CONTRIBUTING.md](CONTRIBUTING.md). Security problems: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
