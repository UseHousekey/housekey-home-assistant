import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

interface Comparison {
  problems: string[];
  notes: string[];
}
const script = '../scripts/check-template.mjs';
const { compareTemplate, caretCovers } = (await import(script)) as {
  compareTemplate(template: string, starter: string, peer?: string): Comparison;
  caretCovers(range: string, wanted: string): boolean;
};

let root: string;
const starter = () => join(root, 'starter');
const template = () => join(root, 'template');

function write(file: string, content: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
}

const app = (name: string, description: string, devDependencies: Record<string, string>, dependencies: Record<string, string> = {}) => ({
  name,
  version: '0.0.0',
  private: true,
  description,
  dependencies: { '@housekey/client': '*', ...dependencies },
  devDependencies,
});

const starterApp = (vite: string) => app('full-house-app', 'Full house.', { '@types/three': '0.187.0', vite }, { three: '0.187.0' });

function instance(core: string, extra: Record<string, string> = {}) {
  return { name: 'my-housekey', dependencies: { '@housekey/core': core, ...extra }, devDependencies: { '@housekey/build': core, vitest: '4.0.0' } };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'check-template-'));
  write(join(starter(), 'package.json'), instance('^0.1.0'));
  write(join(starter(), 'README.md'), 'starter');
  write(join(starter(), 'apps/full-house/package.json'), starterApp('8.4.4'));
  write(
    join(starter(), 'apps/full-house/vite.config.ts'),
    "export default {\n  base: '/apps/full-house/',\n  // Three.js is a separate chunk of about 600 KB.\n  chunkSizeWarningLimit: 800,\n  // The licences of the bundled packages.\n  license: { fileName: 'licenses.md' },\n};\n",
  );
  write(join(starter(), 'apps/full-house/tsconfig.json'), '// TypeScript settings for the Full house app.\n{ "include": ["src", "vite.config.ts"] }\n');
  write(join(template(), 'package.json'), instance('^0.1.0', { '@housekey/home-assistant': '^0.1.0' }));
  write(join(template(), 'README.md'), 'template');
  write(join(template(), 'test/instance.test.ts'), 'test');
  write(join(template(), 'apps/home/package.json'), app('home-app', 'The home app.', { '@housekey/home-assistant': '*', vite: '8.4.4' }));
  write(join(template(), 'apps/home/vite.config.ts'), "export default {\n  base: '/apps/home/',\n};\n");
  write(join(template(), 'apps/home/tsconfig.json'), '// TypeScript settings for the home example.\n{ "include": ["src", "test", "vite.config.ts"] }\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('check-template', () => {
  it('accepts the intended differences', () => {
    expect(compareTemplate(template(), starter(), '^0.1.0')).toEqual({ problems: [], notes: [] });
  });

  it("follows the starter app's package.json, so a new vite in the starter reaches the home app", () => {
    write(join(starter(), 'apps/full-house/package.json'), starterApp('8.5.0'));
    expect(compareTemplate(template(), starter(), '^0.1.0').problems).toEqual(["apps/home/package.json: differs from the starter's apps/full-house/package.json"]);
  });

  it("follows the starter app's Vite configuration, apart from its own build lines", () => {
    write(join(starter(), 'apps/full-house/vite.config.ts'), "export default {\n  base: '/apps/full-house/',\n  server: { port: 5174 },\n  chunkSizeWarningLimit: 800,\n};\n");
    expect(compareTemplate(template(), starter(), '^0.1.0').problems).toEqual(["apps/home/vite.config.ts: differs from the starter's apps/full-house/vite.config.ts"]);
  });

  it('fails when a file it compares with the starter app is missing', () => {
    rmSync(join(template(), 'apps/home/vite.config.ts'));
    expect(compareTemplate(template(), starter(), '^0.1.0').problems).toEqual([
      "apps/home/vite.config.ts: compared with the starter's apps/full-house/vite.config.ts, but template/ has no apps/home/vite.config.ts",
    ]);
  });

  it('sees a new test file in the starter', () => {
    write(join(starter(), 'test/worker.test.ts'), 'test');
    expect(compareTemplate(template(), starter(), '^0.1.0').problems).toEqual(['test/worker.test.ts: in the starter, missing in template/']);
  });

  it('waits for the module release when the starter moved to a Housekey the peer range does not cover yet', () => {
    write(join(starter(), 'package.json'), instance('^0.2.0'));
    const waiting = compareTemplate(template(), starter(), '^0.1.0');
    expect(waiting.problems).toEqual([]);
    expect(waiting.notes).toEqual([expect.stringContaining('outside this module\'s peer range ^0.1.0. Bring it over in the module release that widens the peer range')]);
    expect(compareTemplate(template(), starter(), '^0.1.0 || ^0.2.0').problems).toEqual(['package.json: differs from the starter beyond the intended change']);
    write(join(starter(), 'package.json'), { ...instance('^0.2.0'), devDependencies: { '@housekey/build': '^0.2.0', vitest: '4.1.0' } });
    expect(compareTemplate(template(), starter(), '^0.1.0').problems).toEqual(['package.json: differs from the starter beyond the intended change']);
  });

  it('reads caret ranges as npm does before 1.0', () => {
    expect(caretCovers('^0.1.0', '^0.1.3')).toBe(true);
    expect(caretCovers('^0.1.0', '^0.2.0')).toBe(false);
    expect(caretCovers('^0.1.0 || ^0.2.0', '^0.2.0')).toBe(true);
    expect(caretCovers('^1.2.0', '^1.4.0')).toBe(true);
    expect(caretCovers('^1.2.0', '^2.0.0')).toBe(false);
  });
});
