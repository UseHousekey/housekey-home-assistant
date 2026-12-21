import { defineConfig, devices } from '@playwright/test';

// Full Chromium rather than the headless shell, which refuses notification permissions.
// Run through `npm run test:template`, which builds a copy of the template and sets HK_TEMPLATE_SITE.
export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  reporter: [['list']],
  outputDir: '../test-results',
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  projects: [{ name: process.env.HK_E2E_TARGET === 'node' ? 'chromium-node' : 'chromium', use: { browserName: 'chromium', channel: 'chromium' } }],
});
