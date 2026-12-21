import { defineModule, type HousekeyModule } from '@housekey/core';
import { refresh, runSource, TIMING, type FeedTiming } from './feed.js';
import { groupPermissions, MODULE_ID, readOptions, type HomeAssistantOptions } from './options.js';
import { CALL_TIMEOUT_MS, routes } from './routes.js';
import { MIGRATIONS } from './store.js';

export interface Timings extends FeedTiming {
  callMs: number;
}

const SECRETS = [
  {
    id: 'HOMEASSISTANT_URL',
    description: {
      en: "Home Assistant's address: only the scheme and host, plus a path if a proxy in front of Home Assistant needs one. On a computer at home use Home Assistant's IP address, such as http://192.168.1.20:8123 (give it a fixed address in your router); names ending in .local usually don't work inside Docker. On Cloudflare use an https:// address reachable from the internet, such as https://ha.example.com or your Nabu Casa address. Plain http:// works only for an address on your home network.",
      nl: 'Het adres van Home Assistant: alleen het schema en de host, plus een pad als een proxy voor Home Assistant dat nodig heeft. Op een computer thuis gebruik je het IP-adres van Home Assistant, zoals http://192.168.1.20:8123 (geef het een vast adres in je router); namen die op .local eindigen werken binnen Docker meestal niet. Op Cloudflare gebruik je een https://-adres dat vanaf internet bereikbaar is, zoals https://ha.example.com of je Nabu Casa-adres. Gewoon http:// werkt alleen voor een adres in je thuisnetwerk.',
    },
  },
  {
    id: 'HOMEASSISTANT_TOKEN',
    description: {
      en: 'A long-lived access token of a Home Assistant user without admin rights, made for Housekey: sign in to Home Assistant as that user, open the profile, tab Security, "Long-lived access tokens".',
      nl: 'Een langlevend toegangstoken van een Home Assistant-gebruiker zonder beheerdersrechten, voor Housekey: log in Home Assistant in als die gebruiker, open het profiel, tabblad Beveiliging, "Langlevende toegangstokens".',
    },
  },
  {
    id: 'HOMEASSISTANT_NOTIFY_SECRET',
    optional: true,
    description: {
      en: 'Only for notifications from Home Assistant automations: a random value of at least 32 characters (openssl rand -hex 32 makes one, or let your password manager make a password of 40 characters), which Home Assistant sends as "Authorization: Bearer <value>". Everything else works without it.',
      nl: 'Alleen voor meldingen uit Home Assistant-automatiseringen: een willekeurige waarde van minstens 32 tekens (openssl rand -hex 32 maakt er een, of laat je wachtwoordbeheerder een wachtwoord van 40 tekens maken), die Home Assistant meestuurt als "Authorization: Bearer <waarde>". Al het andere werkt zonder.',
    },
  },
] as const;

/** Builds the module; `timings` lets tests shorten the waits. */
export function createHomeAssistant(options: HomeAssistantOptions | undefined, timings: Timings): HousekeyModule {
  const groups = readOptions(options);
  const warned = new Set<string>();
  return defineModule({
    id: MODULE_ID,
    name: 'Home Assistant',
    permissions: groups.flatMap(groupPermissions),
    secrets: SECRETS,
    migrations: MIGRATIONS,
    live: {
      topics: groups.map((g) => ({ id: g.topic, permission: g.permission, description: `The devices of group ${g.id}, kept by entity id.` })),
      source: (ctx) => runSource(ctx, groups, timings, warned),
    },
    jobs: [{ id: 'refresh', every: 10, run: (ctx) => refresh(ctx, groups, timings, warned) }],
    routes: (r) => routes(r, groups, timings.callMs),
  });
}

export const DEFAULT_TIMINGS: Timings = { ...TIMING, callMs: CALL_TIMEOUT_MS };
