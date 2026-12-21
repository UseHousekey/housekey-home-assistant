import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

export interface FakeEntity {
  id: string;
  labels?: string[];
  device?: string;
  area?: string;
  /** `config` or `diagnostic`. */
  category?: string;
  hidden?: boolean;
}

export interface FakeDevice {
  id: string;
  labels?: string[];
  area?: string;
}

export interface FakeState {
  state: string;
  attributes?: Record<string, unknown>;
  /** Seconds since the epoch. */
  lastChanged?: number;
}

export interface ServiceCall {
  domain: string;
  service: string;
  body: Record<string, unknown>;
  authorization: string | undefined;
}

interface Client {
  socket: WebSocket;
  signedIn: boolean;
  /** Every `subscribe_entities` until `unsubscribe_events`, as Home Assistant keeps them. */
  states: Map<number, Set<string>>;
  events: Map<number, string>;
}

/**
 * A Home Assistant for tests: the WebSocket API (auth, the three registries, `subscribe_entities` with
 * its compressed events, `subscribe_events` for registry changes, `ping`) and the REST service endpoint.
 */
export class FakeHomeAssistant {
  readonly token = 'fake-ha-token-6b1f0c2e9d8a4f7b';
  entities: FakeEntity[] = [];
  devices: FakeDevice[] = [];
  areas: { id: string; name: string }[] = [];
  readonly states = new Map<string, FakeState>();
  /** Commands that answer `unauthorized`, as for a user without admin rights. */
  readonly refused = new Set<string>();
  /** Commands whose next answer waits this many milliseconds. */
  readonly delayOnce = new Map<string, number>();
  /** Send no first event after `subscribe_entities`, as when Home Assistant is too busy. */
  withholdStates = false;
  /** Answer `auth_invalid` to every sign-in. */
  refuseToken = false;
  /** The REST answer: a status, optionally after a delay. */
  serviceAnswer: (call: ServiceCall) => { status: number; delayMs?: number; headers?: Record<string, string> } = () => ({ status: 200 });
  readonly calls: ServiceCall[] = [];
  /** Every WebSocket message a client sent, auth included. */
  readonly received: Record<string, unknown>[] = [];
  connections = 0;
  private readonly clients = new Set<Client>();
  private server!: Server;
  private wss!: WebSocketServer;
  url = '';

  constructor(private readonly prefix = '') {}

  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.rest(req, res));
    this.wss = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (req, socket, head) => {
      if (req.url !== `${this.prefix}/api/websocket`) {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}${this.prefix}`;
    return this;
  }

  async stop(): Promise<void> {
    for (const client of this.clients) client.socket.terminate();
    this.wss.close();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Signed-in connections that are open. */
  get open(): number {
    return [...this.clients].filter((c) => c.signedIn).length;
  }

  /** Closes every connection, as a restart of Home Assistant does. */
  dropConnections(): void {
    for (const client of this.clients) client.socket.close(1001);
  }

  /** The entity ids of every `subscribe_entities` of the open connections that wasn't ended. */
  subscribedIds(): string[][] {
    return [...this.clients].flatMap((c) => [...c.states.values()].map((entities) => [...entities].sort()));
  }

  setState(id: string, state: FakeState): void {
    const before = this.states.get(id);
    const now = Date.now() / 1000;
    const next = { ...state, lastChanged: state.lastChanged ?? (before && before.state === state.state ? before.lastChanged : now) };
    this.states.set(id, next);
    for (const [client, subscription] of this.subscriptionsOf(id)) {
      if (!before) {
        this.send(client, { id: subscription, type: 'event', event: { a: { [id]: compressed(next) } } });
        continue;
      }
      const plus: Record<string, unknown> = {};
      if (before.state !== next.state) plus.s = next.state;
      if (before.lastChanged !== next.lastChanged) plus.lc = next.lastChanged;
      else plus.lu = now;
      const attributes: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(next.attributes ?? {})) if (JSON.stringify(before.attributes?.[key]) !== JSON.stringify(value)) attributes[key] = value;
      if (Object.keys(attributes).length) plus.a = attributes;
      const removed = Object.keys(before.attributes ?? {}).filter((key) => !(key in (next.attributes ?? {})));
      this.send(client, { id: subscription, type: 'event', event: { c: { [id]: { '+': plus, ...(removed.length ? { '-': { a: removed } } : {}) } } } });
    }
  }

  removeState(id: string): void {
    this.states.delete(id);
    for (const [client, subscription] of this.subscriptionsOf(id)) this.send(client, { id: subscription, type: 'event', event: { r: [id] } });
  }

  private subscriptionsOf(entity: string): [Client, number][] {
    return [...this.clients].flatMap((client) => [...client.states].filter(([, ids]) => ids.has(entity)).map(([id]): [Client, number] => [client, id]));
  }

  /** Sends a registry event to every connection subscribed to it. */
  registryChanged(type: 'entity_registry_updated' | 'device_registry_updated' | 'area_registry_updated' = 'entity_registry_updated'): void {
    for (const client of this.clients) {
      for (const [id, eventType] of client.events) {
        if (eventType === type) this.send(client, { id, type: 'event', event: { event_type: type, data: { action: 'update' } } });
      }
    }
  }

  private send(client: Client, message: unknown): void {
    client.socket.send(JSON.stringify(message));
  }

  private accept(socket: WebSocket): void {
    this.connections++;
    const client: Client = { socket, signedIn: false, states: new Map(), events: new Map() };
    this.clients.add(client);
    socket.on('close', () => this.clients.delete(client));
    this.send(client, { type: 'auth_required', ha_version: '2026.12.0' });
    socket.on('message', (raw) => {
      const message = JSON.parse(String(raw)) as Record<string, unknown>;
      this.received.push(message);
      if (!client.signedIn) {
        if (message.type !== 'auth') return socket.close();
        if (this.refuseToken || message.access_token !== this.token) {
          this.send(client, { type: 'auth_invalid', message: 'Invalid access token or password' });
          return socket.close();
        }
        client.signedIn = true;
        this.send(client, { type: 'auth_ok', ha_version: '2026.12.0' });
        return;
      }
      const delay = this.delayOnce.get(message.type as string);
      this.delayOnce.delete(message.type as string);
      if (delay) setTimeout(() => client.socket.readyState === client.socket.OPEN && this.command(client, message), delay);
      else this.command(client, message);
    });
  }

  private command(client: Client, message: Record<string, unknown>): void {
    const id = message.id as number;
    const type = message.type as string;
    const result = (value: unknown) => this.send(client, { id, type: 'result', success: true, result: value });
    if (this.refused.has(type)) {
      this.send(client, { id, type: 'result', success: false, error: { code: 'unauthorized', message: 'Unauthorized' } });
      return;
    }
    switch (type) {
      case 'ping':
        this.send(client, { id, type: 'pong' });
        return;
      case 'config/entity_registry/list_for_display':
        result({
          entity_categories: { 0: 'config', 1: 'diagnostic' },
          entities: this.entities.map((e) => ({
            ei: e.id,
            ...(e.device ? { di: e.device } : {}),
            ...(e.area ? { ai: e.area } : {}),
            ...(e.labels?.length ? { lb: e.labels } : {}),
            ...(e.category ? { ec: e.category === 'config' ? 0 : 1 } : {}),
            ...(e.hidden ? { hb: true } : {}),
          })),
        });
        return;
      case 'config/device_registry/list':
        result(this.devices.map((d) => ({ id: d.id, area_id: d.area ?? null, labels: d.labels ?? [], name: d.id })));
        return;
      case 'config/area_registry/list':
        result(this.areas.map((a) => ({ area_id: a.id, name: a.name })));
        return;
      case 'subscribe_entities': {
        const entities = new Set(message.entity_ids as string[]);
        client.states.set(id, entities);
        result(null);
        if (this.withholdStates) return;
        const a: Record<string, unknown> = {};
        for (const entity of entities) {
          const state = this.states.get(entity);
          if (state) a[entity] = compressed(state);
        }
        this.send(client, { id, type: 'event', event: { a } });
        return;
      }
      case 'subscribe_events':
        client.events.set(id, message.event_type as string);
        result(null);
        return;
      case 'unsubscribe_events': {
        const subscription = message.subscription as number;
        client.states.delete(subscription);
        client.events.delete(subscription);
        result(null);
        return;
      }
      default:
        this.send(client, { id, type: 'result', success: false, error: { code: 'unknown_command', message: 'Unknown command.' } });
    }
  }

  private async rest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const match = new RegExp(`^${this.prefix}/api/services/([a-z_]+)/([a-z_]+)$`).exec(req.url ?? '');
    if (req.method !== 'POST' || !match) {
      res.writeHead(404).end();
      return;
    }
    let text = '';
    for await (const chunk of req) text += String(chunk);
    const call: ServiceCall = { domain: match[1]!, service: match[2]!, body: JSON.parse(text) as Record<string, unknown>, authorization: req.headers.authorization };
    if (req.headers.authorization !== `Bearer ${this.token}`) {
      res.writeHead(401).end('401: Unauthorized');
      return;
    }
    this.calls.push(call);
    const answer = this.serviceAnswer(call);
    if (answer.delayMs) await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
    if (res.destroyed) return;
    const ok = answer.status >= 200 && answer.status < 300;
    res
      .writeHead(answer.status, { 'Content-Type': ok ? 'application/json' : 'text/plain', ...answer.headers })
      .end(ok ? JSON.stringify([{ entity_id: call.body.entity_id, state: 'on' }]) : `${answer.status}: ${answer.status >= 500 ? 'Internal Server Error' : 'Bad Request'}`);
  }
}

function compressed(state: FakeState): Record<string, unknown> {
  return { s: state.state, a: state.attributes ?? {}, c: '01JFAKECONTEXT', lc: state.lastChanged ?? Date.now() / 1000 };
}
