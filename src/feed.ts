import type { HkDb, JobContext, LiveSourceContext } from '@housekey/core';
import { readConfig, type Connection } from './config.js';
import { applyDiff, deviceClassOf, entityMessage, type CompressedState, type EntityInfo } from './entity.js';
import type { Group } from './options.js';
import { readMapping } from './registry.js';
import { CommandFailed, HomeAssistantSocket, TokenRefused, type Timing } from './socket.js';
import { forgetOldRequests, storeMapping } from './store.js';

export interface FeedTiming extends Timing {
  /** Least time between two messages about one entity. */
  coalesceMs: number;
  /** Wait after a registry change before reading the registries again. */
  debounceMs: number;
  /** Wait after Home Assistant refused the token, before the source returns. */
  refusedWaitMs: number;
  /** Most time to wait for the first states after subscribing. */
  snapshotMs: number;
}

export const TIMING: FeedTiming = {
  connectMs: 15_000,
  commandMs: 30_000,
  pingMs: 30_000,
  coalesceMs: 1_000,
  debounceMs: 2_000,
  refusedWaitMs: 5 * 60_000,
  snapshotMs: 10_000,
};

const REGISTRY_EVENTS = ['entity_registry_updated', 'device_registry_updated', 'area_registry_updated'];
const REFUSED = 'homeassistant: Home Assistant refused the token. Make a new long-lived access token for the Housekey user in Home Assistant and set HOMEASSISTANT_TOKEN to it.';

/** Resolves after `ms`, or at once when `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

type StatesEvent = { a?: Record<string, unknown>; c?: Record<string, unknown>; r?: unknown };

function asState(value: unknown): CompressedState | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as Record<string, unknown>;
  if (typeof s.s !== 'string') return null;
  const attributes = typeof s.a === 'object' && s.a !== null && !Array.isArray(s.a) ? (s.a as Record<string, unknown>) : {};
  return { s: s.s, a: attributes, lc: typeof s.lc === 'number' ? s.lc : Number.NaN, ...(typeof s.lu === 'number' ? { lu: s.lu } : {}) };
}

/**
 * Subscribes to the states of exactly `ids` and waits for the first event, which holds all of them.
 * Later changes update the same map and are reported through `changed` and `removed`. Throws when the
 * first event doesn't come within `snapshotMs`: without it every cover would look like an entrance.
 */
async function subscribeStates(
  ha: HomeAssistantSocket,
  ids: readonly string[],
  timing: FeedTiming,
  signal: AbortSignal,
  on: { changed(id: string): void; removed(id: string): void } = { changed() {}, removed() {} },
): Promise<{ subscription: number | null; states: Map<string, CompressedState> }> {
  const states = new Map<string, CompressedState>();
  if (ids.length === 0) return { subscription: null, states };
  const wanted = new Set(ids);
  let first!: () => void;
  const firstEvent = new Promise<void>((resolve) => {
    first = resolve;
  });
  const subscription = await ha.subscribe('subscribe_entities', { entity_ids: ids }, (raw) => {
    const event = (typeof raw === 'object' && raw !== null ? raw : {}) as StatesEvent;
    for (const [id, value] of Object.entries(event.a ?? {})) {
      const state = asState(value);
      if (!wanted.has(id) || !state) continue;
      states.set(id, state);
      on.changed(id);
    }
    for (const [id, diff] of Object.entries(event.c ?? {})) {
      const current = states.get(id);
      if (!current || typeof diff !== 'object' || diff === null) continue;
      states.set(id, applyDiff(current, diff as Parameters<typeof applyDiff>[1]));
      on.changed(id);
    }
    for (const id of Array.isArray(event.r) ? event.r : []) {
      if (typeof id === 'string' && states.delete(id)) on.removed(id);
    }
    first();
  });
  const timeout = new AbortController();
  const arrived = await Promise.race([firstEvent.then(() => true), sleep(timing.snapshotMs, AbortSignal.any([signal, timeout.signal])).then(() => false)]);
  timeout.abort();
  if (!arrived) {
    ha.unsubscribe(subscription);
    throw new Error(`Home Assistant sent no states within ${Math.round(timing.snapshotMs / 1000)} seconds`);
  }
  return { subscription, states };
}

/** Stores the mapping with the device classes seen in `states`. */
async function storeAll(db: HkDb, mapping: Map<string, EntityInfo>, states: Map<string, CompressedState>): Promise<void> {
  await storeMapping(
    db,
    [...mapping].map(([id, info]) => ({ id, groups: info.groups, domain: id.slice(0, id.indexOf('.')), deviceClass: deviceClassOf(states.get(id)) })),
  );
}

/** Publishes the labelled entities while the source runs. */
class Feed {
  private mapping = new Map<string, EntityInfo>();
  private states = new Map<string, CompressedState>();
  private subscription: number | null = null;
  private readonly lastSent = new Map<string, number>();
  private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly trimmedOnce = new Set<string>();
  private resyncTimer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<void> = Promise.resolve();
  private queued = false;
  private stopped = false;

  constructor(
    private readonly ctx: LiveSourceContext,
    private readonly groups: readonly Group[],
    private readonly token: string,
    private readonly timing: FeedTiming,
    private readonly warned: Set<string>,
  ) {}

  /**
   * Reads the registries, subscribes to the mapped entities and publishes them; on a later run also
   * forgets what left a group. Runs after the sync before it, so an older read can never overwrite a
   * newer one; a sync asked for while another waits to start is that same one.
   */
  sync(ha: HomeAssistantSocket): Promise<void> {
    if (this.queued) return this.queue;
    this.queued = true;
    this.queue = this.queue
      .catch(() => {})
      .then(() => {
        this.queued = false;
        return this.stopped ? undefined : this.syncNow(ha);
      });
    return this.queue;
  }

  private async syncNow(ha: HomeAssistantSocket): Promise<void> {
    const mapping = await readMapping(ha, this.groups, this.warned);
    const ids = [...mapping.keys()];
    if (this.subscription !== null) ha.unsubscribe(this.subscription);
    this.subscription = null;
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
    let current: Map<string, CompressedState> | null = null;
    const { subscription, states } = await subscribeStates(ha, ids, this.timing, this.ctx.signal, {
      changed: (id) => {
        if (this.states === current) this.changed(id);
      },
      removed: (id) => {
        if (this.states === current) this.forget(id, this.mapping.get(id)?.groups ?? []);
      },
    });
    current = states;
    this.subscription = subscription;
    await storeAll(this.ctx.db, mapping, states);
    if (this.stopped) return;
    this.mapping = mapping;
    this.states = states;
    for (const group of this.groups) {
      for (const key of this.ctx.kept(group.topic)) {
        if (!mapping.get(key)?.groups.includes(group.id) || !states.has(key)) this.ctx.forget(group.topic, key);
      }
    }
    for (const id of ids) this.publish(id);
  }

  /** A registry changed: read everything again 2 seconds after the last change. */
  registryChanged(ha: HomeAssistantSocket): void {
    if (this.stopped) return;
    clearTimeout(this.resyncTimer);
    this.resyncTimer = setTimeout(() => {
      this.sync(ha).catch((error: unknown) => {
        if (!this.stopped) ha.close(`reading the registries again failed: ${(error as Error).message}`);
      });
    }, this.timing.debounceMs);
  }

  /** At most one message per entity per `coalesceMs`: the latest state wins. */
  private changed(id: string): void {
    if (this.waiting.has(id)) return;
    const wait = (this.lastSent.get(id) ?? -Infinity) + this.timing.coalesceMs - Date.now();
    if (wait <= 0) {
      this.publish(id);
      return;
    }
    this.waiting.set(
      id,
      setTimeout(() => {
        this.waiting.delete(id);
        this.publish(id);
      }, wait),
    );
  }

  private publish(id: string): void {
    if (this.stopped) return;
    const info = this.mapping.get(id);
    if (!info) return;
    const state = this.states.get(id);
    if (!state) {
      this.forget(id, info.groups);
      return;
    }
    const { entity, trimmed } = entityMessage(id, info, state, this.token);
    if (trimmed.length > 0 && !this.trimmedOnce.has(id)) {
      this.trimmedOnce.add(id);
      console.warn(`homeassistant: ${id} is larger than 32 KB; left out its attributes ${trimmed.join(', ')}`);
    }
    for (const group of info.groups) this.ctx.publish(`homeassistant.${group}`, entity, { key: id });
    this.lastSent.set(id, Date.now());
  }

  private forget(id: string, groups: readonly string[]): void {
    clearTimeout(this.waiting.get(id));
    this.waiting.delete(id);
    for (const group of groups) this.ctx.forget(`homeassistant.${group}`, id);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.resyncTimer);
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
  }
}

async function open(config: Connection, timing: FeedTiming, signal: AbortSignal): Promise<HomeAssistantSocket | 'refused'> {
  try {
    return await HomeAssistantSocket.open(config, timing, signal);
  } catch (error) {
    if (error instanceof TokenRefused) return 'refused';
    throw error;
  }
}

/** The live source: one connection to Home Assistant while someone has a topic open. */
export async function runSource(ctx: LiveSourceContext, groups: readonly Group[], timing: FeedTiming, warned: Set<string>): Promise<void> {
  const config = readConfig(ctx.secrets);
  if ('problem' in config) {
    console.error(`homeassistant: ${config.problem}. Live updates stay off until it is fixed.`);
    await new Promise((resolve) => (ctx.signal.aborted ? resolve(undefined) : ctx.signal.addEventListener('abort', resolve)));
    return;
  }
  let ha: HomeAssistantSocket | 'refused';
  try {
    ha = await open(config, timing, ctx.signal);
  } catch (error) {
    if (ctx.signal.aborted) return;
    throw error;
  }
  if (ha === 'refused') {
    console.error(`${REFUSED} Trying again in ${Math.round(timing.refusedWaitMs / 60_000)} minutes.`);
    await sleep(timing.refusedWaitMs, ctx.signal);
    return;
  }
  const socket = ha;
  const feed = new Feed(ctx, groups, config.token, timing, warned);
  const onAbort = () => socket.close('stopped');
  ctx.signal.addEventListener('abort', onAbort);
  try {
    for (const type of REGISTRY_EVENTS) {
      try {
        await socket.subscribe('subscribe_events', { event_type: type }, () => feed.registryChanged(socket));
      } catch (error) {
        if (!(error instanceof CommandFailed)) throw error;
        if (!warned.has(type)) {
          warned.add(type);
          console.warn(`homeassistant: Home Assistant refused to report ${type} (${error.code}); changes to labels show within 10 minutes instead`);
        }
      }
    }
    await feed.sync(socket);
    const reason = await socket.closed;
    if (!ctx.signal.aborted) throw new Error(reason);
  } catch (error) {
    if (!ctx.signal.aborted) throw error;
  } finally {
    ctx.signal.removeEventListener('abort', onAbort);
    feed.stop();
    socket.close();
  }
}

/**
 * The refresh job: reads the registries over a short connection and stores the mapping, so the mapping
 * that guards actions stays fresh while nobody has a topic open.
 */
export async function refresh(ctx: JobContext, groups: readonly Group[], timing: FeedTiming, warned: Set<string>): Promise<void> {
  await forgetOldRequests(ctx.db, ctx.now);
  const config = readConfig(ctx.secrets);
  if ('problem' in config) {
    console.error(`homeassistant: ${config.problem}.`);
    return;
  }
  const ha = await open(config, timing, ctx.signal);
  if (ha === 'refused') {
    console.error(REFUSED);
    return;
  }
  const onAbort = () => ha.close('stopped');
  ctx.signal.addEventListener('abort', onAbort);
  try {
    const mapping = await readMapping(ha, groups, warned);
    const { states } = await subscribeStates(ha, [...mapping.keys()], timing, ctx.signal);
    await storeAll(ctx.db, mapping, states);
  } finally {
    ctx.signal.removeEventListener('abort', onAbort);
    ha.close();
  }
}
