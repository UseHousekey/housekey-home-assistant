// Makes a copy of template/ the way an owner gets it and checks that it works: `npm create` with
// `--template <this template>`, install, type check, tests, both builds, a dry-run deploy, the
// end-to-end tests of the home app against a fake Home Assistant on wrangler dev and on the Node
// server, and the Docker image.
//
//   npm run test:template -- [--housekey <framework clone>] [--skip-e2e] [--skip-docker] [--screenshots <folder>] [--keep]
//
// This module comes from `npm pack` of this repository. The @housekey packages come from a registry
// this script serves on the loopback address: with --housekey, packed from that clone of
// UseHousekey/housekey (as long as the framework is not on npm, or to test against an unreleased
// change); without it, every other @housekey package is passed through from registry.npmjs.org.
// Everything else comes from the usual registry, so this needs the network.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const NPMJS = 'https://registry.npmjs.org/';

function fail(message) {
  throw Object.assign(new Error(message), { expected: true });
}

function log(message) {
  console.log(`\ntest-template: ${message}`);
}

/** npm without a shell; on Windows through its own script, since `npm` is a .cmd file there. */
function npmCommand() {
  const fromNpm = process.env.npm_execpath;
  if (fromNpm && /npm-cli\.[cm]?js$/.test(fromNpm)) return [process.execPath, fromNpm];
  const beside = join(dirname(process.execPath), process.platform === 'win32' ? '' : '../lib', 'node_modules/npm/bin/npm-cli.js');
  if (existsSync(beside)) return [process.execPath, beside];
  return ['npm'];
}

/** Runs a command without blocking: the test registry answers from this process. */
function run(command, args, { cwd, env = {}, capture = false } = {}) {
  const [file, ...pre] = command === 'npm' ? npmCommand() : [command];
  const shown = `${command} ${args.join(' ')}`;
  console.log(`> ${shown}${cwd ? `   (in ${cwd})` : ''}`);
  const child = spawn(file, [...pre, ...args], {
    cwd,
    env: { ...process.env, npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false', WRANGLER_SEND_METRICS: 'false', ...env },
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (d) => (stdout += d));
  child.stderr?.on('data', (d) => (stderr += d));
  return new Promise((done, reject) => {
    child.on('error', (error) => reject(Object.assign(new Error(`${shown} could not start: ${error.message}`), { expected: true })));
    child.on('close', (status) => {
      if (status !== 0) reject(Object.assign(new Error(`${shown} failed (exit ${status})${capture ? `:\n${stdout}\n${stderr}` : ''}`), { expected: true }));
      else done({ stdout, stderr });
    });
  });
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const sha = (algorithm, data, encoding) => createHash(algorithm).update(data).digest(encoding);

function parseArgs(argv) {
  const options = { housekey: undefined, e2e: true, docker: true, keep: false, screenshots: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--housekey') options.housekey = argv[++i] ?? fail('--housekey needs a folder');
    else if (arg === '--screenshots') options.screenshots = argv[++i] ?? fail('--screenshots needs a folder');
    else if (arg === '--skip-e2e') options.e2e = false;
    else if (arg === '--skip-docker') options.docker = false;
    else if (arg === '--keep') options.keep = true;
    else fail(`unknown argument ${arg}\nusage: npm run test:template -- [--housekey <framework clone>] [--skip-e2e] [--skip-docker] [--screenshots <folder>] [--keep]`);
  }
  return options;
}

/**
 * An npm registry for the @housekey scope on the loopback address: packed tarballs from memory, and
 * packages it doesn't have passed through from registry.npmjs.org.
 */
function startRegistry() {
  const packages = new Map();
  const tarballs = new Map();
  const handler = async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://registry').pathname);
    const tarball = tarballs.get(path);
    if (tarball) return res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': tarball.length }).end(tarball);
    const name = path.slice(1);
    const packument = packages.get(name);
    if (packument) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(packument));
    if (!name.startsWith('@housekey/')) return res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"not found"}');
    try {
      const upstream = await fetch(`${NPMJS}${name.replace('/', '%2f')}`, { headers: { Accept: 'application/json' } });
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' }).end(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      res.writeHead(502).end();
    }
  };
  const servers = [createServer((req, res) => void handler(req, res))];
  return new Promise((started) => {
    servers[0].listen(0, '127.0.0.1', () => {
      const { port } = servers[0].address();
      const url = `http://127.0.0.1:${port}/`;
      started({
        url,
        port,
        close: () => Promise.all(servers.map((server) => new Promise((done) => server.close(done)))),
        add(manifest, data) {
          const file = `/${manifest.name}/-/${manifest.name.split('/')[1]}-${manifest.version}.tgz`;
          tarballs.set(file, data);
          const packument = packages.get(manifest.name) ?? { name: manifest.name, 'dist-tags': {}, versions: {}, time: {} };
          packument.versions[manifest.version] = {
            ...manifest,
            _id: `${manifest.name}@${manifest.version}`,
            dist: { tarball: `${url}${file.slice(1)}`, shasum: sha('sha1', data, 'hex'), integrity: `sha512-${sha('sha512', data, 'base64')}` },
          };
          packument['dist-tags'].latest = manifest.version;
          packument.time[manifest.version] = new Date().toISOString();
          packages.set(manifest.name, packument);
        },
      });
    });
  });
}

/** The manifest inside a packed tarball, read with the archive reader of the installed @housekey/create. */
async function manifestOf(file) {
  const create = dirname(createRequire(join(root, 'package.json')).resolve('@housekey/create/package.json'));
  const { readTarGz } = await import(pathToFileURL(join(create, 'dist/tar.js')).href);
  return JSON.parse(readTarGz(readFileSync(file)).find((entry) => entry.path === 'package/package.json').data.toString('utf8'));
}

function listFiles(base) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.push(relative(base, path).split(sep).join('/'));
    }
  };
  walk(base);
  return out.sort();
}

/** src/modules.ts for the end-to-end tests: the template's group, and a second one for the garden. */
const E2E_MODULES = `import { homeAssistant } from '@housekey/home-assistant';

export const modules = [
  homeAssistant({ groups: { home: { label: 'housekey', name: 'Home' }, garden: { label: 'garden', name: 'Garden' } } }),
];
`;

async function templateFiles() {
  const { stdout } = await run('git', ['-c', 'core.fsmonitor=false', '-C', join(root, 'template'), 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '.'], { capture: true });
  return stdout.split('\0').filter((file) => file && existsSync(join(root, 'template', file))).sort();
}

async function docker(site, work, registry) {
  log('Docker: build the image, check health, user and a clean stop, and the compose file');
  const context = join(work, 'docker-context');
  cpSync(site, context, { recursive: true, filter: (path) => !/[\\/](?:node_modules|dist|\.wrangler|\.data|generated)$/.test(path) });
  // The image's build stage reaches the test registry on the host: Docker Desktop through its host
  // name for it, Linux through the host's network.
  const linux = process.platform === 'linux';
  const dockerRegistry = linux ? registry.url : registry.url.replace('127.0.0.1', 'host.docker.internal');
  for (const file of ['package-lock.json', '.npmrc']) writeFileSync(join(context, file), readFileSync(join(context, file), 'utf8').replaceAll(registry.url, dockerRegistry));
  const tag = `housekey-template-test:${process.pid}-${Date.now()}`;
  const container = `housekey-template-test-${process.pid}`;
  const hostGateway = linux ? ['--network', 'host'] : [];
  try {
    await run('docker', ['build', '--pull', ...hostGateway, '-t', tag, context]);
    await run('docker', ['run', '-d', '--name', container, '-e', 'PUBLIC_ORIGIN=https://housekey.example', '-e', 'HOMEASSISTANT_URL=http://192.168.1.20:8123', '-e', 'HOMEASSISTANT_TOKEN=not-a-real-token', tag], { capture: true });
    let status = '';
    for (let i = 0; i < 60 && status !== 'healthy'; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      status = (await run('docker', ['inspect', '-f', '{{.State.Health.Status}}', container], { capture: true })).stdout.trim();
      if (status === 'unhealthy') break;
    }
    const logs = await run('docker', ['logs', container], { capture: true });
    if (status !== 'healthy') fail(`the container is ${status || 'not healthy'}:\n${logs.stdout}${logs.stderr}`);
    if (/not-a-real-token/.test(logs.stdout + logs.stderr)) fail('the container log shows the Home Assistant token');
    const uid = (await run('docker', ['exec', container, 'node', '-e', 'console.log(process.getuid())'], { capture: true })).stdout.trim();
    if (uid === '0' || uid === '') fail(`the server runs as uid ${uid || 'unknown'}, not as a normal user`);
    await run('docker', ['stop', container], { capture: true });
    const exit = (await run('docker', ['inspect', '-f', '{{.State.ExitCode}}', container], { capture: true })).stdout.trim();
    if (exit !== '0') fail(`the container stopped with exit code ${exit}, not 0`);
    await run('docker', ['compose', '-f', 'compose.example.yaml', 'config', '-q'], { cwd: site, env: { HOUSEKEY_DOMAIN: 'housekey.example' } });
    console.log(`Docker ok: healthy, uid ${uid}, exit 0 on stop, compose.example.yaml valid`);
  } finally {
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
    spawnSync('docker', ['rmi', '-f', tag], { stdio: 'ignore' });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.docker && spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore' }).status !== 0) fail('Docker is not available; start it, or run with --skip-docker');
  const started = Date.now();
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'housekey-template-test-')));
  const cleanups = [];
  let passed = false;
  try {
    log(`working in ${work}`);
    const packs = join(work, 'packs');
    mkdirSync(packs);
    const files = [];
    if (options.housekey) {
      const framework = resolve(options.housekey);
      log(`building and packing the packages of ${framework}`);
      await run(process.execPath, [join(framework, 'scripts/build-packages.mjs')]);
      await run(process.execPath, [join(framework, 'scripts/release.mjs'), 'pack', packs]);
      files.push(...readFileSync(join(packs, 'publish-order.txt'), 'utf8').trim().split('\n').map((line) => line.split(' ')[0]));
    }
    log('building and packing this module');
    await run('npm', ['run', 'build'], { cwd: root });
    const [packed] = JSON.parse((await run('npm', ['pack', '--json', '--pack-destination', packs], { cwd: root, capture: true })).stdout);
    files.push(packed.filename);

    const registry = await startRegistry();
    cleanups.push(() => registry.close());
    const manifests = [];
    for (const file of files) {
      const manifest = await manifestOf(join(packs, file));
      registry.add(manifest, readFileSync(join(packs, file)));
      manifests.push(manifest);
    }
    log(`test registry on ${registry.url} with ${manifests.map((m) => `${m.name}@${m.version}`).join(', ')}${options.housekey ? '' : '; other @housekey packages from npm'}`);
    const npmrc = `@housekey:registry=${registry.url}\n`;
    const scopeEnv = { 'npm_config_@housekey:registry': registry.url };

    log('creating the instance with @housekey/create from template/');
    const create = manifests.find((m) => m.name === '@housekey/create');
    const createEnv = { ...scopeEnv, npm_config_cache: join(work, 'npm-cache-create'), npm_config_yes: 'true' };
    writeFileSync(join(work, '.npmrc'), npmrc);
    await run('npm', ['create', `@housekey${create ? `@${create.version}` : '@latest'}`, 'site', '--', '--template', join(root, 'template'), '--no-install', '--no-git'], { cwd: work, env: createEnv });
    const site = join(work, 'site');
    const expected = await templateFiles();
    const got = listFiles(site);
    if (JSON.stringify(got) !== JSON.stringify(expected)) fail(`the created copy doesn't hold the template's files:\n  copy: ${got.join(' ')}\n  template: ${expected.join(' ')}`);
    if (readJson(join(site, 'package.json')).name !== 'site') fail('@housekey/create did not set the package name');
    writeFileSync(join(site, '.npmrc'), npmrc);

    log('npm install');
    await run('npm', ['install'], { cwd: site, env: scopeEnv });
    const installed = (name) => (existsSync(join(site, 'node_modules', name, 'package.json')) ? readJson(join(site, 'node_modules', name, 'package.json')).version : undefined);
    if (!installed('@housekey/home-assistant')) fail('@housekey/home-assistant is not installed in the copy');
    // @housekey/create is packed too, but an instance doesn't install it.
    for (const manifest of manifests) {
      const found = installed(manifest.name);
      if (found !== undefined && found !== manifest.version) fail(`${manifest.name} is ${found} in the copy, expected the packed ${manifest.version}`);
    }
    const lock = readFileSync(join(site, 'package-lock.json'), 'utf8');
    for (const path of [root, root.replaceAll('\\', '/'), root.replaceAll('\\', '\\\\')]) if (lock.includes(path)) fail(`package-lock.json mentions ${path}`);
    console.log(`install ok: ${manifests.map((m) => `${m.name}@${m.version}`).join(', ')} from the test registry`);

    log('type check, tests, Cloudflare build and dry-run deploy, Node build');
    await run('npm', ['run', 'typecheck'], { cwd: site });
    await run('npm', ['test'], { cwd: site });
    await run('npm', ['run', 'build'], { cwd: site });
    await run(process.execPath, [join(site, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run'], { cwd: site });
    await run('npm', ['run', 'build:node'], { cwd: site });

    if (options.docker) await docker(site, work, registry);
    else log('Docker skipped (--skip-docker)');

    if (options.e2e) {
      log('end-to-end tests of the home app, with a second group of devices: wrangler dev, then the Node server');
      // Shared devices and a device of only one group need two groups; the copy above was checked as the owner gets it.
      writeFileSync(join(site, 'src/modules.ts'), E2E_MODULES);
      await run('npm', ['run', 'build'], { cwd: site });
      await run('npm', ['run', 'build:node'], { cwd: site });
      const playwright = join(root, 'node_modules/@playwright/test/cli.js');
      const env = { HK_TEMPLATE_SITE: site, ...(options.screenshots ? { HK_E2E_SCREENSHOT_DIR: resolve(options.screenshots) } : {}) };
      await run(process.execPath, [playwright, 'test', '--config', 'e2e/playwright.config.ts'], { cwd: root, env: { ...env, HK_E2E_TARGET: 'cloudflare' } });
      await run(process.execPath, [playwright, 'test', '--config', 'e2e/playwright.config.ts'], { cwd: root, env: { ...env, HK_E2E_TARGET: 'node' } });
    } else log('end-to-end tests skipped (--skip-e2e)');

    passed = true;
    log(`passed in ${Math.round((Date.now() - started) / 1000)} s`);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
    if (options.keep || !passed) console.log(`test-template: the copy is kept in ${work}`);
    else {
      try {
        rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      } catch (error) {
        console.log(`test-template: could not remove ${work} (${error.message})`);
      }
    }
  }
}

main().catch((error) => {
  console.error(`\ntest-template: ${error.expected ? error.message : error.stack}`);
  process.exit(1);
});
