import type { HousekeyModule } from '@housekey/core';
import { makeCore, type LiveFrame, type MakeCoreOptions, type TestCore, type TestLiveSocket } from '@housekey/testing';
import { afterEach, vi } from 'vitest';
import { createHomeAssistant, DEFAULT_TIMINGS, type Timings } from '../src/module.js';
import type { HomeAssistantEntity } from '../src/entity.js';
import type { HomeAssistantOptions } from '../src/options.js';
import { FakeHomeAssistant } from './fake-home-assistant.js';

export const NOTIFY_SECRET = 'notify-secret-0123456789abcdef0123456789abcdef';

/** The module's waits, shortened so a test takes milliseconds instead of minutes. */
export const FAST: Timings = {
  ...DEFAULT_TIMINGS,
  connectMs: 2_000,
  commandMs: 2_000,
  coalesceMs: 150,
  debounceMs: 50,
  refusedWaitMs: 400,
  snapshotMs: 1_000,
  callMs: 300,
};

/** A household: a kitchen light, a front door lock, a garage door, a power sensor and an unlabelled switch. */
export function household(ha: FakeHomeAssistant): void {
  ha.areas = [
    { id: 'kitchen', name: 'Kitchen' },
    { id: 'hall', name: 'Hall' },
    { id: 'garage', name: 'Garage' },
  ];
  ha.devices = [{ id: 'dev-door', area: 'hall', labels: ['housekey'] }];
  ha.entities = [
    { id: 'light.kitchen', labels: ['housekey'], area: 'kitchen' },
    { id: 'lock.front_door', device: 'dev-door' },
    { id: 'sensor.front_door_battery', device: 'dev-door', category: 'diagnostic' },
    { id: 'cover.garage_door', labels: ['housekey'], area: 'garage' },
    { id: 'sensor.power', labels: ['housekey'] },
    { id: 'switch.boiler' },
  ];
  ha.states.set('light.kitchen', { state: 'on', attributes: { friendly_name: 'Kitchen', brightness: 180, supported_color_modes: ['color_temp'] }, lastChanged: 1_766_340_131 });
  ha.states.set('lock.front_door', { state: 'locked', attributes: { friendly_name: 'Front door' } });
  ha.states.set('sensor.front_door_battery', { state: '80', attributes: { friendly_name: 'Front door battery' } });
  ha.states.set('cover.garage_door', { state: 'closed', attributes: { friendly_name: 'Garage door', device_class: 'garage' } });
  ha.states.set('sensor.power', { state: '312', attributes: { friendly_name: 'Power', unit_of_measurement: 'W' } });
  ha.states.set('switch.boiler', { state: 'off', attributes: { friendly_name: 'Boiler' } });
}

const started: FakeHomeAssistant[] = [];
const cores: TestCore[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const core of cores.splice(0)) core.live.close();
  for (const ha of started.splice(0)) await ha.stop();
});

export async function fakeHomeAssistant(prefix = ''): Promise<FakeHomeAssistant> {
  const ha = await new FakeHomeAssistant(prefix).start();
  started.push(ha);
  household(ha);
  return ha;
}

export interface Setup {
  core: TestCore;
  ha: FakeHomeAssistant;
  module: HousekeyModule;
}

/** An instance with the module, talking to a fake Home Assistant with the household above. */
export async function setUp(
  options: { options?: HomeAssistantOptions; secrets?: Record<string, string>; core?: MakeCoreOptions; timings?: Partial<Timings>; ha?: FakeHomeAssistant } = {},
): Promise<Setup> {
  const ha = options.ha ?? (await fakeHomeAssistant());
  const module = createHomeAssistant(options.options, { ...FAST, ...options.timings });
  const core = await makeCore({
    modules: [module],
    secrets: { HOMEASSISTANT_URL: ha.url, HOMEASSISTANT_TOKEN: ha.token, HOMEASSISTANT_NOTIFY_SECRET: NOTIFY_SECRET, ...options.secrets },
    ...options.core,
  });
  cores.push(core);
  return { core, ha, module };
}

export type DataFrame = { topic: string; key?: string; data: unknown };
export type ForgetFrame = { topic: string; forget: string };

export const isData = (frame: LiveFrame): frame is DataFrame => typeof frame === 'object' && 'data' in frame;
export const isForget = (frame: LiveFrame): frame is ForgetFrame => typeof frame === 'object' && 'forget' in frame;

/** The entities a socket received for `id`, in order. */
export function received(socket: TestLiveSocket, id: string, topic?: string): HomeAssistantEntity[] {
  return socket.frames.filter(isData).filter((f) => f.key === id && (!topic || f.topic === topic)).map((f) => f.data as HomeAssistantEntity);
}

/** Waits for the next message about `id` after the `count` already received. */
export async function nextEntity(socket: TestLiveSocket, id: string, count = received(socket, id).length, timeoutMs = 3_000): Promise<HomeAssistantEntity> {
  await waitUntil(() => received(socket, id).length > count, timeoutMs, `a message about ${id}`);
  return received(socket, id)[count]!;
}

export async function waitUntil(check: () => boolean, timeoutMs = 3_000, what = 'the condition'): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Records the address of every WebSocket the code opens and every fetch it makes from now on. */
export function watchConnections(): string[] {
  const opened: string[] = [];
  const RealWebSocket = globalThis.WebSocket;
  const realFetch = globalThis.fetch;
  vi.stubGlobal(
    'WebSocket',
    class extends RealWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        opened.push(String(url));
        super(url, protocols);
      }
    },
  );
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    opened.push(input instanceof Request ? input.url : String(input));
    return realFetch(input, init);
  });
  return opened;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function jsonInit(body: unknown, headers: Record<string, string>): RequestInit {
  return { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
