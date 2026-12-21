// Installs the Housekey framework packages from a local clone of UseHousekey/housekey instead of npm,
// for working on this module before (or between) framework releases:
//
//   npm run use-local-housekey -- <path to the framework clone>
//
// It builds the framework's packages, packs the ones this repository uses with `npm pack`, and
// installs the tarballs with `--no-save`, so package.json keeps its registry ranges and no
// package-lock.json pointing at local files is written. Run it again after every `npm install`.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const PACKAGES = ['@housekey/core', '@housekey/node', '@housekey/admin-ui', '@housekey/build', '@housekey/testing', '@housekey/create'];

function fail(message) {
  console.error(message);
  process.exit(1);
}

function npm(args, cwd) {
  // Through npm run, npm_execpath is npm's own script, which avoids a shell; npm alone is a .cmd file on Windows.
  const cli = process.env.npm_execpath;
  const [command, full] = cli && cli.endsWith('.js') ? [process.execPath, [cli, ...args]] : ['npm', args];
  const result = spawnSync(command, full, { cwd, stdio: ['ignore', 'pipe', 'inherit'], shell: command === 'npm' && process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) fail(`npm ${args[0]} failed in ${cwd}`);
  return result.stdout.toString('utf8');
}

const framework = process.argv[2];
if (!framework) fail('Usage: npm run use-local-housekey -- <path to a clone of UseHousekey/housekey>');
const root = resolve(framework);
const manifest = join(root, 'package.json');
if (!existsSync(manifest) || JSON.parse(readFileSync(manifest, 'utf8')).name !== 'housekey') fail(`${root} is not a clone of UseHousekey/housekey`);
if (!existsSync(join(root, 'node_modules'))) fail(`Run npm install in ${root} first.`);

console.log(`Building the packages in ${root}...`);
npm(['run', 'build:packages'], root);
const out = mkdtempSync(join(tmpdir(), 'housekey-packs-'));
try {
  const packed = Object.values(JSON.parse(npm(['pack', '--json', '--pack-destination', out, ...PACKAGES.map((name) => `--workspace=${name}`)], root)));
  const tarballs = packed.map((entry) => join(out, entry.filename));
  console.log(`Installing ${packed.map((entry) => `${entry.name}@${entry.version}`).join(', ')}...`);
  npm(['install', '--no-save', '--no-audit', '--no-fund', ...tarballs], process.cwd());
} finally {
  rmSync(out, { recursive: true, force: true });
}
console.log('Done. package.json is unchanged; run this again after npm install.');
