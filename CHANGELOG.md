# Changelog

All notable changes to `@housekey/home-assistant` are listed here. The module has its own version number, independent of Housekey's; each entry says which Housekey versions it works with when that changes.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0, a new minor version (0.x.0) may contain breaking changes; a patch version (0.x.y) never does. A version that needs something from you beyond installing it says so under "What you need to do".

## [Unreleased]

## [0.1.0] - 2026-12-24

The first release, for Housekey 0.1.

### Added

- **Devices chosen with a label.** Devices and entities with the label `housekey` in Home Assistant appear in the family's apps, live, with their state, attributes, area and name. Several groups, each with its own label, permissions and live topic, are set in `src/modules.ts`. Attributes that can carry a credential are never sent to a browser.
- **Actions** through `POST /api/homeassistant/call`, limited to a list of actions and data per kind of device (for climate also the swing modes, `set_swing_mode` and `set_swing_horizontal_mode`). Unlocking, opening garage doors and gates, disarming the alarm and every action of an entity a group marks as `secure` need a separate permission per group and a `requestId` for each action, and are logged (`GET /api/homeassistant/log`), as are actions that carry a code. Each person may do 60 actions a minute, of which 10 secure ones or ones with a code.
- **Notifications** from Home Assistant automations through `POST /api/homeassistant/notify`, protected by the optional secret `HOMEASSISTANT_NOTIFY_SECRET`, to a group, the people who may unlock, or everyone with a device the notification is about.
- **One connection to Home Assistant** while someone has the app open, with the token kept on the server, and a job that refreshes the list of labelled devices every 10 minutes.
- **The template** in `template/`: a complete Housekey instance with this module and an example home app (devices by area, live, with controls per kind of device: a thermostat or airco with its target, on and off, mode, fan and swing in one tile, selects to choose from; slide to unlock, notifications; a one-time offer to add it to the home screen and a quiet Install line after that; a role given or taken while the app is open shows within about a second, also for someone who had none), for `npm create @housekey@latest my-home -- --template home-assistant` and its own Deploy to Cloudflare button. A guide for building your own app.

[unreleased]: https://github.com/UseHousekey/housekey-home-assistant/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/UseHousekey/housekey-home-assistant/releases/tag/v0.1.0
