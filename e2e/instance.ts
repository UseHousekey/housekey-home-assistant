import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';

/** Where the instance runs: wrangler dev (default) or the Node server (`HK_E2E_TARGET=node`). */
export const TARGET: 'cloudflare' | 'node' = process.env.HK_E2E_TARGET === 'node' ? 'node' : 'cloudflare';

/** The copy of the template under test, built by `npm run test:template`. */
export const SITE = resolve(process.env.HK_TEMPLATE_SITE ?? fail('HK_TEMPLATE_SITE is not set: run the end-to-end tests through npm run test:template'));

function fail(message: string): never {
  throw new Error(message);
}

export interface Server {
  child: ChildProcess;
  output: string[];
}

export function freePort(): Promise<number> {
  return new Promise((done, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, 'localhost', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? done(address.port) : reject(new Error('no port'))));
    });
  });
}

/** Starts the instance on `http://localhost:<port>` with its data in `persistTo` and `secrets` as its environment. */
export async function startServer(port: number, persistTo: string, secrets: Record<string, string>): Promise<Server> {
  const output: string[] = [];
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };
  const child =
    TARGET === 'cloudflare'
      ? spawn(
          process.execPath,
          [join(SITE, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--port', String(port), '--persist-to', persistTo, ...Object.entries(secrets).flatMap(([name, value]) => ['--var', `${name}:${value}`]), '--show-interactive-dev-session=false', '--log-level', 'warn'],
          { cwd: SITE, env, stdio: ['ignore', 'pipe', 'pipe'] },
        )
      : spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(SITE, 'dist/server/server.mjs')], {
          cwd: SITE,
          env: { ...env, ...secrets, HOUSEKEY_INSECURE_LOCAL: '1', PUBLIC_ORIGIN: '', PORT: String(port), DATABASE_PATH: join(persistTo, 'housekey.db'), LOCALE: 'en' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
  const keep = (data: Buffer) => {
    output.push(String(data));
    if (process.env.HK_E2E_DEBUG) process.stdout.write(data);
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  const server = { child, output };
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) fail(`the ${TARGET} server stopped:\n${output.join('')}`);
    try {
      if ((await fetch(`http://localhost:${port}/_hk/hk.css`)).ok) return server;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  await stopServer(server);
  fail(`the ${TARGET} server did not start on port ${port}:\n${output.join('')}`);
}

/** Stops the server (for wrangler dev also its workerd children). */
export async function stopServer({ child }: Server): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 200));
}
