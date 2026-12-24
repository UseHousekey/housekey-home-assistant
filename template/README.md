# Housekey for your home

This is your own [Housekey](https://github.com/UseHousekey/housekey) with the [Home Assistant module](https://github.com/UseHousekey/housekey-home-assistant): a web app for your household on your own address, where everyone joins with an invite link and sees the lights, doors, heating and music you chose in Home Assistant, live, without a Home Assistant account of their own. Put it on Cloudflare's free plan, or on a machine at home with Docker, next to Home Assistant.

![The home app on a phone: Alice's home with the garage door, the hall and a locked front door in light mode, and the kitchen and living room lights in dark mode](https://github.com/UseHousekey/housekey-home-assistant/raw/main/docs/images/home-app.webp)

> **Status: 0.1, the first public release.** Expect changes before 1.0; the [changelog](https://github.com/UseHousekey/housekey/blob/main/CHANGELOG.md) says what each version changes and what you need to do.

It is the [Housekey starter](https://github.com/UseHousekey/housekey-starter) with the Home Assistant module added and a home app instead of its Full house app:

- `src/modules.ts`: the modules to load, here `homeAssistant()` with one group of devices, `home`;
- `apps/home`: the example home app, yours to change or replace (see [The home app](#the-home-app));
- `.dev.vars.example`, `package.json` (`cloudflare.bindings`) and `compose.example.yaml`: the three Home Assistant secrets, next to Housekey's own settings;
- everything else as in the starter, whose README covers it: `wrangler.jsonc`, `Dockerfile`, updates, backups, phones, recovery and security.

## 1. Prepare Home Assistant

Follow steps 1 and 2 of the [module's README](https://github.com/UseHousekey/housekey-home-assistant#setting-it-up):

1. **A Home Assistant user for Housekey**, without admin rights, and a **long-lived access token** made while signed in as that user.
2. **The label `Housekey`** on every device the household should see. Only labelled devices show up; there is no "share everything" switch. Read [What counts as secure](https://github.com/UseHousekey/housekey-home-assistant#2-label-the-devices-to-share) if a switch or script opens a door.

Then decide where Housekey runs, because that decides the address it uses to reach Home Assistant:

- **On Cloudflare**, Housekey runs in Cloudflare's network and needs an `https://` address of Home Assistant that works from the internet: your Nabu Casa remote address, a Cloudflare Tunnel, or a reverse proxy with a certificate.
- **With Docker next to Home Assistant**, Housekey uses Home Assistant's IP address on your home network, such as `http://192.168.1.20:8123`, and Home Assistant needs no address on the internet. Housekey itself still needs one, for the phones.

[Reaching Home Assistant](https://github.com/UseHousekey/housekey-home-assistant#reaching-home-assistant) has the details.

## 2a. On Cloudflare

You need a free [Cloudflare](https://dash.cloudflare.com/sign-up) account and a GitHub or GitLab account.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/UseHousekey/housekey-home-assistant/tree/main/template)

**Click "Deploy to Cloudflare".** Cloudflare copies this folder into a new repository of yours and sets up the build. In the form:

- keep the suggested database name;
- **SETUP_CODE**: a random code of 16 or more characters from your password manager (see the starter's [Finding the setup code](https://github.com/UseHousekey/housekey-starter#finding-the-setup-code));
- **HOMEASSISTANT_URL**: Home Assistant's `https://` address, only the scheme and host, such as `https://ha.example.com`;
- **HOMEASSISTANT_TOKEN**: the token from step 1;
- **HOMEASSISTANT_NOTIFY_SECRET**: a random value of 32 or more characters, made as step 1 of [Notifications](#notifications) shows (the form doesn't accept it empty). Keep it in your password manager: Home Assistant needs the same value for notifications;
- **LOCALE**: `en`, or `nl` for a Dutch interface;
- turn off **Enable Preview builds** (the starter's [Updating](https://github.com/UseHousekey/housekey-starter#updating) says why).

If Cloudflare asks for access to your GitHub account, it needs **All repositories** to create the copy; limit it to this one repository once the deploy works, as the starter's quick start says.

Then follow the starter's [quick start](https://github.com/UseHousekey/housekey-starter#quick-start) from step 2: wait for the build, do the setup right away, turn on the update check (step 9 there: move `.github/ci.yml` to `.github/workflows/ci.yml`), and continue with [3. Roles and invites](#3-roles-and-invites) below. A secret you left empty or want to change later: `npx wrangler secret put HOMEASSISTANT_TOKEN` in a clone of your repository, or your Worker's **Settings** → **Variables and Secrets** in the dashboard, as type **Secret**.

The connection to Home Assistant runs in Housekey's Durable Object and the device list is refreshed by a job once every 10 minutes; both come with the template, and the button sets them up. The module's README says what they cost on the [free plan](https://github.com/UseHousekey/housekey-home-assistant#free-plan).

## 2b. With Docker next to Home Assistant

On the machine that runs Home Assistant, or another one on the same network. The starter's [Run with Docker](https://github.com/UseHousekey/housekey-starter#run-with-docker) lists what you need (Docker, a domain, ports 80 and 443) and explains the details; the steps for this template are:

1. **Get the code** into a private repository of your own, so you can keep your changes and updates in it. Either make a folder with `npm create @housekey@latest my-home -- --template home-assistant` (needs Node 22.19 or later) and push it to a new private repository on GitHub or GitLab, or use the repository the Deploy button made if you started on Cloudflare. Turn on its update check as step 9 of the starter's [quick start](https://github.com/UseHousekey/housekey-starter#quick-start) says. Then on the machine:
   ```sh
   git clone https://github.com/<you>/my-home
   cd my-home
   cp compose.example.yaml compose.yaml
   ```
   Create a file named `.env` next to it with your domain (the host name only) and the Home Assistant secrets, in single quotes:
   ```
   HOUSEKEY_DOMAIN=family.example.com
   LOCALE=en
   HOMEASSISTANT_URL='http://192.168.1.20:8123'
   HOMEASSISTANT_TOKEN='eyJhbGciOi…'
   ```
   Use Home Assistant's IP address: a name ending in `.local` usually doesn't work inside a Docker container, and `localhost` there means the Housekey container itself. `compose.example.yaml` already passes the three secrets to Housekey.
2. **Start it** with `docker compose up -d --build`, **get the setup code** with `docker compose logs housekey`, and **do the setup right away** at `https://family.example.com`, as steps 2 to 4 of the starter's [Run with Docker](https://github.com/UseHousekey/housekey-starter#run-with-docker) describe.
3. Continue with [3. Roles and invites](#3-roles-and-invites) below.

After changing `.env` later, run `docker compose up -d`.

## 3. Roles and invites

In the admin section, open **Roles** and create two:

- **Family**, with **Home: devices** (`homeassistant.home`): see the labelled devices and use them;
- **Locks and doors**, with **Home: devices** and **Home: locks and doors** (`homeassistant.home.secure`): also unlock, open the garage door and disarm the alarm.

Give yourself a role on your own page, then add people under **People**, tick their role and send them an invite link. They open it on their phone and tap **Join**; the home app opens. The starter's [Phones](https://github.com/UseHousekey/housekey-starter#phones) explains how to put it on the home screen.

**Nothing shows up?** The server log says why (Cloudflare: your Worker → **Observability**; Docker: `docker compose logs housekey`). The module's [When something doesn't work](https://github.com/UseHousekey/housekey-home-assistant#when-something-doesnt-work) lists the usual causes.

## Notifications

Home Assistant automations can send notifications to the phones of the household. Each person turns them on in the home app (**Notifications on this device**); on iPhone and iPad that works in the app on the home screen. If you used the Deploy button, the secret from the form is already set: use the same value in step 3.

1. **Make a secret** of at least 32 random characters, for example 40 characters from your password manager, or with one of:

   ```sh
   openssl rand -hex 32
   ```

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString('x2') }) -join ''
   ```

2. **Set it as `HOMEASSISTANT_NOTIFY_SECRET`**: on Cloudflare with `npx wrangler secret put HOMEASSISTANT_NOTIFY_SECRET` or in the dashboard as a Secret; with Docker in `.env` (in single quotes), then `docker compose up -d`.
3. **Tell Home Assistant** the same secret and Housekey's address, as step 5 of the [module's README](https://github.com/UseHousekey/housekey-home-assistant#5-notifications-optional) shows.

With Docker, Home Assistant calls Housekey's public address from inside your home. If that fails, turn on NAT loopback in the router or add a local DNS entry, as the starter's [Run with Docker](https://github.com/UseHousekey/housekey-starter#run-with-docker) explains under "Works outside, not at home?".

## The home app

`apps/home` is an example app, built with Vite and TypeScript on top of `@housekey/client`, and yours to change:


- tiles grouped by area, live: a switch for lights and switches, a brightness slider, up, stop and down for blinds, warmer and cooler, on and off, the mode and the fan and swing settings for a thermostat or airco, a choice for selects, play, pause and volume for music, buttons for scenes and scripts, and values for sensors;
- locks, garage doors and anything else that lets someone in **slide to open**, only for people with **Home: locks and doors**; a code field for locks and alarms that ask for one, emptied as soon as the code is sent;
- only the controls a device supports, as Home Assistant reports them;
- a dot that shows whether the app is live, a line of text when it isn't for a few seconds, and a switch for notifications on this device;
- light and dark, for phones first, and installable with its own icon: the first time someone opens it in a phone's browser after joining, it offers once, full screen, to add it to the home screen (Chrome's own dialog on Android, the steps on iPhone and iPad), with "Use in the browser" to skip it. After that a quiet line with an **Install** button sits above the notifications switch until the app is installed, also on a computer whose browser can install it;
- `{"simpleMode": true}` in someone's settings (their page in the admin section, **Advanced**) shows one larger column without sensors, without devices the person can't use, and without the sign-out button.

To change how it looks, edit `apps/home/src/style.css`; the tiles are made in `apps/home/src/tiles.ts`. The module's [Building your own app](https://github.com/UseHousekey/housekey-home-assistant/blob/main/docs/build-your-own-app.md) describes what an app receives and may call, and ends with a prompt for an AI tool that builds a different app, such as a wall panel or a page for Grandma with three buttons.

**More groups.** To share some devices with only some people, add a group in `src/modules.ts`, as the module's [Several groups](https://github.com/UseHousekey/housekey-home-assistant#several-groups) shows. The app subscribes to every group the person has, by itself. Its manifest (`apps/home/public/manifest.webmanifest`) names `homeassistant.home` as the permission someone needs; change it there if you rename that group, and update the expected permissions in `test/instance.test.ts`.

## On your computer

You need git and Node 22.19 or later. In a clone of your repository, or a folder from `npm create @housekey@latest my-home -- --template home-assistant`:

```sh
npm install
cp .dev.vars.example .dev.vars      # then fill in HOMEASSISTANT_URL and HOMEASSISTANT_TOKEN
npm run seed:local                  # Alice, Bob and Grandma with the module's permissions; prints invite links
npm run dev                         # builds and starts wrangler dev on http://localhost:8787
```

On your computer Home Assistant's IP address works, such as `http://192.168.1.20:8123`. Open one of the printed invite links and press **Join**: Alice may also use the locks, Bob only the other devices, and Grandma sees the simple layout. `npm test` checks `src/modules.ts` and the app, `npm run typecheck` the types, and `npm run build` and `npm run build:node` build for Cloudflare and for Node.

Everything else (updating, Dependabot, your own modules, several apps, backups, recovery and security) works as in the [starter's README](https://github.com/UseHousekey/housekey-starter#readme). One difference when updating: the Home Assistant module has a version number of its own. A new Housekey minor version (0.2 after 0.1) works once the module supports it, which its [changelog](https://github.com/UseHousekey/housekey-home-assistant/blob/main/CHANGELOG.md) says; until then `npm run update-housekey -- --latest` stops and names the module.

## License

[MIT](LICENSE)
