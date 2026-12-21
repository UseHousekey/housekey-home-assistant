import { isLocalAddress } from '@housekey/core';

export interface Connection {
  /** `https://ha.example.com` or with a path prefix (`https://example.com/ha`), without a trailing slash. */
  base: string;
  /** The WebSocket API: `wss://…/api/websocket` (`ws://` for plain http). */
  websocket: string;
  token: string;
}

export type Config = Connection | { problem: string };

/** A home network name: plain http to it can't leave the local network unless local DNS sends it elsewhere. */
function isHomeName(hostname: string): boolean {
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.local$/i.test(hostname);
}

/**
 * Reads `HOMEASSISTANT_URL` and `HOMEASSISTANT_TOKEN`. Problems never repeat the address, which may
 * carry a user name and password.
 */
export function readConfig(secrets: Readonly<Record<string, string | undefined>>): Config {
  const raw = (secrets.HOMEASSISTANT_URL ?? '').trim();
  const token = (secrets.HOMEASSISTANT_TOKEN ?? '').trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { problem: 'HOMEASSISTANT_URL is not a valid address; use the address you open Home Assistant with, such as https://ha.example.com' };
  }
  const scheme = { 'https:': 'https:', 'wss:': 'https:', 'http:': 'http:', 'ws:': 'http:' }[url.protocol];
  if (!scheme) return { problem: 'HOMEASSISTANT_URL must start with https:// (or http:// for an address on your home network)' };
  if (url.username || url.password) return { problem: 'HOMEASSISTANT_URL must not contain a user name or password' };
  if (url.search || url.hash || raw.includes('?') || raw.includes('#')) return { problem: 'HOMEASSISTANT_URL must not contain a ? or #' };
  if (scheme === 'http:' && !isLocalAddress(url.hostname) && !isHomeName(url.hostname)) {
    return {
      problem:
        'HOMEASSISTANT_URL uses plain http:// for an address outside your home network, which would send the token unencrypted; use https://, or on a home network Home Assistant\'s IP address, such as http://192.168.1.20:8123',
    };
  }
  if (!token) return { problem: 'HOMEASSISTANT_TOKEN is empty' };
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api(\/websocket)?$/, '');
  const origin = `${scheme}//${url.host}`;
  return {
    base: `${origin}${path}`,
    websocket: `${scheme === 'https:' ? 'wss:' : 'ws:'}//${url.host}${path}/api/websocket`,
    token,
  };
}

/**
 * A hint for a failed connection when the address has a path: owners often paste a page's address, such
 * as https://ha.example.com/lovelace/0, while Home Assistant only needs the scheme and host.
 */
export function pathHint(connection: Connection): string {
  const path = new URL(connection.base).pathname.replace(/\/+$/, '');
  return path ? `; HOMEASSISTANT_URL ends in ${path}: leave that out unless a proxy in front of Home Assistant needs it` : '';
}

/** The host for log lines: never the path, user or token. */
export function hostOf(connection: Connection): string {
  return new URL(connection.base).host;
}
