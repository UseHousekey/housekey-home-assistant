// Compares template/ with a checkout of the Housekey starter (github.com/UseHousekey/housekey-starter),
// which template/ is a copy of, so a change to the starter is not forgotten here.
//
//   npm run check:template -- <starter folder>      (or set HOUSEKEY_STARTER)
//
// Every file of the starter must be in template/ with the same content, apart from the differences
// listed below on purpose. Files only template/ has must be listed too.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The starter's example app and its module, which the home app replaces. */
const LEFT_OUT = ['apps/full-house/', 'modules/house/'];

/** The starter's app that the home app is compared with. */
const STARTER_APP = 'apps/full-house';

/** Files the template has instead of the starter's, or in addition to them. */
const OWN = [
  'README.md', // written for this setup
  'housekey.apps.json', // apps/home instead of apps/full-house
  'src/modules.ts', // homeAssistant() instead of the house module
  'apps/home/', // the example app
  'test/instance.test.ts', // a test of src/modules.ts
  'package-lock.json', // its own, because it also locks @housekey/home-assistant
  'seed.json', // example people with the module's permissions, for npm run seed:local
];

/** Build lines only the starter's app needs: Three.js's chunk size and the licence file of its bundled packages. */
const STARTER_APP_ONLY = /^\s*(?:\/\/ Three\.js is a separate chunk.*|chunkSizeWarningLimit: .*|\/\/ The licences of the bundled packages.*|license: .*)\n/gm;

/**
 * Files of the home app that must stay like the starter app's; each function takes the home app's
 * and the starter app's content to two texts that must be equal.
 */
const LIKE_STARTER_APP = {
  'vite.config.ts': (text, starterText) => [text.replaceAll('/apps/home/', '/apps/full-house/'), starterText.replace(STARTER_APP_ONLY, '')],
  'tsconfig.json': (text, starterText) => [
    text.replace('the home example', 'the Full house app').replace('"include": ["src", "test", "vite.config.ts"]', '"include": ["src", "vite.config.ts"]'),
    starterText,
  ],
  // The scripts, Vite's version and the client follow the starter's app; the name, description and the
  // other dependencies (Three.js and a font there, the module for the entity types here) are each app's own.
  'package.json': (text, starterText) => {
    const shared = (manifestText) => {
      const { name: _name, description: _description, dependencies = {}, devDependencies = {}, ...rest } = JSON.parse(manifestText);
      return JSON.stringify({ ...rest, client: dependencies['@housekey/client'], vite: devDependencies.vite });
    };
    return [shared(text), shared(starterText)];
  },
};

const HOME_SECRETS = ['HOMEASSISTANT_URL', 'HOMEASSISTANT_TOKEN', 'HOMEASSISTANT_NOTIFY_SECRET'];

/**
 * Files the template changes in a fixed way; each function takes the template's content back to
 * what the starter's must be.
 */
const CHANGED = {
  // The module as a dependency, and its secrets for the Deploy to Cloudflare form.
  'package.json': (text) => {
    const manifest = JSON.parse(text);
    delete manifest.dependencies?.['@housekey/home-assistant'];
    for (const name of HOME_SECRETS) delete manifest.cloudflare?.bindings?.[name];
    return `${JSON.stringify(manifest, null, 2)}\n`;
  },
  // The module's secrets, with comments, added to the starter's lines.
  '.dev.vars.example': withoutAddedLines,
  'compose.example.yaml': withoutAddedLines,
  // The test of src/modules.ts is type-checked too.
  'tsconfig.json': (text) => text.replace('"include": ["src", "test", "modules/*/test"]', '"include": ["src", "modules/*/test"]'),
};

/** Lines the template may add: comments and lines that set one of the module's secrets. */
function added(line) {
  return /^\s*#/.test(line) || HOME_SECRETS.some((name) => line.trimStart().startsWith(`${name}=`) || line.trimStart().startsWith(`${name}:`));
}

/** The template's lines without the ones it may add, as long as the starter's lines come in the same order. */
function withoutAddedLines(text, starterText) {
  const theirs = starterText.split('\n');
  const kept = [];
  let next = 0;
  for (const line of text.split('\n')) {
    if (next < theirs.length && line === theirs[next]) {
      kept.push(line);
      next++;
    } else if (!added(line)) kept.push(line);
  }
  return kept.join('\n');
}

const SKIPPED = new Set(['node_modules', 'dist', '.wrangler', '.vite', '.git']);

/** The files git would commit in `folder`, or every file outside the usual build folders. */
function listFiles(folder) {
  const git = spawnSync('git', ['-c', 'core.fsmonitor=false', '-C', folder, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '.'], { encoding: 'utf8' });
  if (git.status === 0 && spawnSync('git', ['-C', folder, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' }).stdout.trim() === 'true') {
    return git.stdout.split('\0').filter((file) => file && existsSync(join(folder, file))).sort();
  }
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIPPED.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.push(relative(folder, path).replaceAll('\\', '/'));
    }
  };
  walk(folder);
  return out.sort();
}

const read = (file) => readFileSync(file, 'latin1').replace(/\r\n/g, '\n');
const under = (file, prefixes) => prefixes.some((prefix) => (prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix));

/** Whether a caret range such as `^0.2.0` lies within one of the alternatives of `range` (`^0.1.0 || ^0.2.0`). */
export function caretCovers(range, wanted) {
  const parts = (r) => /^\^(\d+)\.(\d+)\.(\d+)$/.exec(r.trim())?.slice(1).map(Number);
  const want = parts(wanted);
  if (!want) return false;
  return range.split('||').some((alternative) => {
    const have = parts(alternative);
    if (!have || have[0] !== want[0]) return false;
    const same = have[0] === 0 ? have[1] === want[1] : true;
    return same && (want[1] > have[1] || (want[1] === have[1] && want[2] >= have[2]));
  });
}

/**
 * When the template's package.json differs from the starter's only in the `@housekey/*` ranges, and
 * the module's peer range doesn't cover the starter's Housekey yet, the template can't follow until a
 * module release widens it: npm would refuse to install. Returns what to say then, else null.
 */
function waitingForModule(text, starterText, peer) {
  const ours = JSON.parse(CHANGED['package.json'](text));
  const theirs = JSON.parse(starterText);
  const core = theirs.dependencies?.['@housekey/core'];
  if (!core || !peer || caretCovers(peer, core)) return null;
  for (const field of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(theirs[field] ?? {})) if (name.startsWith('@housekey/') && ours[field]?.[name] !== undefined) ours[field][name] = theirs[field][name];
  }
  if (JSON.stringify(ours) !== JSON.stringify(theirs)) return null;
  return `package.json: the starter moved to @housekey/core ${core}, outside this module's peer range ${peer}. Bring it over in the module release that widens the peer range (CONTRIBUTING.md, "The template"), not before.`;
}

/**
 * Differences between template/ and the starter, one line each: `problems` must be fixed, `notes` are
 * expected until the next module release. `peer` is the module's peer range for @housekey/core.
 */
export function compareTemplate(templateRoot, starterRoot, peer = modulePeer(templateRoot)) {
  const problems = [];
  const notes = [];
  const ours = new Set(listFiles(templateRoot));
  const theirs = listFiles(starterRoot);
  for (const file of theirs) {
    if (under(file, LEFT_OUT) || under(file, OWN)) continue;
    if (!ours.has(file)) {
      problems.push(`${file}: in the starter, missing in template/`);
      continue;
    }
    const starterText = read(join(starterRoot, file));
    const text = read(join(templateRoot, file));
    const change = CHANGED[file];
    if ((change ? change(text, starterText) : text) === starterText) continue;
    const waiting = file === 'package.json' && waitingForModule(text, starterText, peer);
    if (waiting) notes.push(waiting);
    else problems.push(`${file}: differs from the starter${change ? ' beyond the intended change' : ''}`);
  }
  for (const [file, compare] of Object.entries(LIKE_STARTER_APP)) {
    const app = join(starterRoot, STARTER_APP, file);
    const home = join(templateRoot, 'apps/home', file);
    if (!existsSync(app) || !existsSync(home)) {
      problems.push(`apps/home/${file}: compared with the starter's ${STARTER_APP}/${file}, but ${existsSync(app) ? 'template/ has no apps/home/' + file : `the starter has no ${STARTER_APP}/${file}`}`);
      continue;
    }
    const [left, right] = compare(read(home), read(app));
    if (left !== right) problems.push(`apps/home/${file}: differs from the starter's ${STARTER_APP}/${file}`);
  }
  const starterFiles = new Set(theirs);
  for (const file of ours) {
    if (!starterFiles.has(file) && !under(file, OWN)) problems.push(`${file}: only in template/, and not in the list of its own files`);
  }
  return { problems, notes };
}

function modulePeer(templateRoot) {
  const manifest = join(templateRoot, '..', 'package.json');
  return existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).peerDependencies?.['@housekey/core'] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const starter = process.argv[2] ?? process.env.HOUSEKEY_STARTER;
  if (!starter) {
    console.error('usage: npm run check:template -- <starter folder> (or set HOUSEKEY_STARTER)');
    process.exit(2);
  }
  if (!existsSync(join(starter, 'package.json'))) {
    console.error(`check-template: no package.json in ${resolve(starter)}; pass the folder of a starter checkout`);
    process.exit(2);
  }
  const template = resolve(fileURLToPath(import.meta.url), '../../template');
  const { problems, notes } = compareTemplate(template, resolve(starter));
  for (const note of notes) console.warn(`check-template: ${note}`);
  if (problems.length > 0) {
    console.error(`check-template: template/ differs from the starter:\n${problems.map((p) => `  ${p}`).join('\n')}`);
    console.error('Bring the change over to template/, or add it to the list of intended differences in scripts/check-template.mjs.');
    process.exit(1);
  }
  console.log('check-template: template/ matches the starter, apart from the intended differences');
}
