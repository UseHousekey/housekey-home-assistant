// Checks this repository's release archive the way `npm create @housekey@latest -- --template
// home-assistant` reads it: @housekey/create's own archive reader goes over every entry of
// `git archive <ref>` (links, unsafe or Windows-reserved names, .git and node_modules folders, size and
// entry limits), then takes template/ out of it.
//
//   npm run check:archive [-- <ref>]      the ref defaults to HEAD; only committed files count
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const ref = process.argv[2] ?? 'HEAD';
const require = createRequire(import.meta.url);
// @housekey/create exports no API; its reader is loaded from the installed package's own files, so this
// check uses exactly the code a published version runs.
const create = dirname(require.resolve('@housekey/create/package.json'));
const { readTarGz, stripTopFolder, subfolder, LIMITS } = await import(pathToFileURL(join(create, 'dist', 'tar.js')).href);
const { version } = require('@housekey/create/package.json');

let tar;
try {
  // GitHub's archives put everything in one top folder, as the prefix does here.
  tar = execFileSync('git', ['archive', '--format=tar', '--prefix=housekey-home-assistant-check/', ref], { maxBuffer: 1024 * 1024 * 1024 });
} catch {
  console.error(`git archive ${ref} failed: is this a git repository with that commit?`);
  process.exit(1);
}
const archive = gzipSync(tar);
try {
  const entries = stripTopFolder(readTarGz(archive));
  const files = entries.filter((entry) => entry.type === 'file');
  const size = files.reduce((sum, entry) => sum + entry.data.length, 0);
  console.log(
    `The archive of ${ref} passes the reader of @housekey/create ${version}: ${entries.length} of ${LIMITS.maxEntries} entries, ` +
      `${(archive.length / 1024 / 1024).toFixed(2)} of ${LIMITS.maxArchiveBytes / 1024 / 1024} MiB packed, ${(size / 1024 / 1024).toFixed(2)} of ${LIMITS.maxTotalBytes / 1024 / 1024} MiB unpacked.`,
  );
  if (!entries.some((entry) => entry.path.startsWith('template/'))) {
    console.warn('There is no template/ folder yet, so `--template home-assistant` would find nothing to copy.');
  } else {
    const template = subfolder(entries, 'template', 'the Home Assistant template');
    for (const file of ['package.json', 'wrangler.jsonc']) {
      if (!template.some((entry) => entry.path === file && entry.type === 'file')) throw new Error(`template/${file} is missing; @housekey/create refuses a template without it.`);
    }
    console.log(`template/ has ${template.length} entries.`);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
