import { pathHint, type Connection } from './config.js';

/** Home Assistant answered `auth_invalid`: the token was revoked, mistyped or belongs to another instance. */
export class TokenRefused extends Error {}

/** A command Home Assistant answered with `success: false`, such as `unauthorized` for a non-admin user. */
export class CommandFailed extends Error {
  constructor(
    readonly command: string,
    readonly code: string,
  ) {
    super(`Home Assistant refused ${command} (${code})`);
  }
}

export interface Timing {
  /** Most time for opening the connection and signing in. */
  connectMs: number;
  /** Most time a command may take. */
  commandMs: number;
  /** Time between pings; a ping without an answer by the next one closes the connection. */
  pingMs: number;
}

type Message = { id?: number; type?: string; success?: boolean; result?: unknown; error?: { code?: unknown }; event?: unknown; message?: unknown };

interface Pending {
  command: string;
  resolve(result: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * One signed-in connection to Home Assistant's WebSocket API, with the global `WebSocket`. The token
 * is only ever sent in the `auth` message.
 */
export class HomeAssistantSocket {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Map<number, (event: unknown) => void>();
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private awaitingPong = false;
  private closedReason: string | null = null;
  readonly closed: Promise<string>;
  private resolveClosed!: (reason: string) => void;

  private constructor(
    private readonly socket: WebSocket,
    private readonly timing: Timing,
  ) {
    this.closed = new Promise((resolve) => {
      this.resolveClosed = resolve;
    });
  }

  /** Opens the connection and signs in; rejects with `TokenRefused` on `auth_invalid`. */
  static open(connection: Connection, timing: Timing, signal: AbortSignal): Promise<HomeAssistantSocket> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error('stopped'));
        return;
      }
      let socket: WebSocket;
      try {
        socket = new WebSocket(connection.websocket);
      } catch (error) {
        reject(new Error(`could not open a connection to Home Assistant: ${(error as Error).message}`));
        return;
      }
      const ha = new HomeAssistantSocket(socket, timing);
      let settled = false;
      const finish = (error: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (error) {
          ha.close(error.message);
          reject(error);
        } else {
          ha.startPings();
          resolve(ha);
        }
      };
      const onAbort = () => finish(new Error('stopped'));
      signal.addEventListener('abort', onAbort);
      const timer = setTimeout(() => finish(new Error(`Home Assistant did not answer within ${Math.round(timing.connectMs / 1000)} seconds`)), timing.connectMs);
      socket.addEventListener('message', (event) => {
        const message = parse(event.data);
        if (!message) return;
        if (!settled) {
          if (message.type === 'auth_required') socket.send(JSON.stringify({ type: 'auth', access_token: connection.token }));
          else if (message.type === 'auth_ok') finish(null);
          else if (message.type === 'auth_invalid') finish(new TokenRefused('Home Assistant refused the token'));
          return;
        }
        ha.receive(message);
      });
      socket.addEventListener('close', (event) => {
        ha.closedBy(`the connection to Home Assistant closed (${event.code})`);
        finish(new Error(`the connection to Home Assistant closed before signing in (${event.code})${pathHint(connection)}`));
      });
      socket.addEventListener('error', () => {
        ha.closedBy('the connection to Home Assistant failed');
        finish(new Error(`could not connect to Home Assistant${pathHint(connection)}`));
      });
    });
  }

  /** Sends a command and resolves with its `result`. */
  command(type: string, fields: Record<string, unknown> = {}): Promise<unknown> {
    if (this.closedReason !== null) return Promise.reject(new Error(this.closedReason));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Home Assistant did not answer ${type} within ${Math.round(this.timing.commandMs / 1000)} seconds`));
      }, this.timing.commandMs);
      this.pending.set(id, { command: type, resolve, reject, timer });
      this.socket.send(JSON.stringify({ ...fields, id, type }));
    });
  }

  /** Starts a subscription; `onEvent` gets each event's `event` field. Resolves with the subscription id. */
  async subscribe(type: string, fields: Record<string, unknown>, onEvent: (event: unknown) => void): Promise<number> {
    const id = this.nextId;
    this.listeners.set(id, onEvent);
    try {
      await this.command(type, fields);
    } catch (error) {
      this.listeners.delete(id);
      throw error;
    }
    return id;
  }

  /** Ends a subscription; events that still arrive for it are ignored. */
  unsubscribe(id: number): void {
    if (!this.listeners.delete(id) || this.closedReason !== null) return;
    this.command('unsubscribe_events', { subscription: id }).catch(() => {});
  }

  close(reason = 'closed'): void {
    this.closedBy(reason);
    try {
      this.socket.close(1000);
    } catch {
      // Already closing.
    }
  }

  private closedBy(reason: string): void {
    if (this.closedReason !== null) return;
    this.closedReason = reason;
    clearInterval(this.pingTimer);
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      this.pending.delete(id);
    }
    this.listeners.clear();
    this.resolveClosed(reason);
  }

  private startPings(): void {
    this.pingTimer = setInterval(() => {
      if (this.awaitingPong) {
        this.close('Home Assistant stopped answering pings');
        return;
      }
      this.awaitingPong = true;
      this.command('ping').then(
        () => {
          this.awaitingPong = false;
        },
        () => {},
      );
    }, this.timing.pingMs);
  }

  private receive(message: Message): void {
    if (typeof message.id !== 'number') return;
    if (message.type === 'event') {
      const listener = this.listeners.get(message.id);
      try {
        listener?.(message.event);
      } catch (error) {
        // A listener runs outside any promise: an exception here would stop a Node server.
        console.error(`homeassistant: could not handle an event from Home Assistant: ${(error as Error).message}`);
      }
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.type === 'pong' || (message.type === 'result' && message.success === true)) pending.resolve(message.result);
    else pending.reject(new CommandFailed(pending.command, typeof message.error?.code === 'string' ? message.error.code : 'unknown_error'));
  }
}

function parse(data: unknown): Message | null {
  if (typeof data !== 'string') return null;
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Message) : null;
  } catch {
    return null;
  }
}
