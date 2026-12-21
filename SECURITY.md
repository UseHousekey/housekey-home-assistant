# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub's **Report a vulnerability** button on the [Security tab](https://github.com/UseHousekey/housekey-home-assistant/security) of this repository, not in a public issue or pull request. A problem in Housekey itself goes to [Housekey's own repository](https://github.com/UseHousekey/housekey/security); if you are not sure which it is, either is fine.

This module follows [Housekey's security policy](https://github.com/UseHousekey/housekey/blob/main/SECURITY.md): what a useful report contains, when you get an answer and how fixes are released.

## Supported versions

Only the latest release of `@housekey/home-assistant` gets security fixes, as a new version on npm with a `Security` entry in the [changelog](CHANGELOG.md).

## Scope

The module holds a Home Assistant access token, so the things that matter most are: the token reaching a browser, a log line, a notification or another address; an app reaching devices or actions outside the person's groups and the list of allowed actions; the secure actions (unlocking, opening, disarming) without their permission or twice for one request; and the notify route without its secret. The template in `template/` is covered too.
