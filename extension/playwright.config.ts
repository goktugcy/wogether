import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 35_000,
  webServer: {
    command: '../scripts/test-server.sh',
    url: 'http://127.0.0.1:8787/api/watch',
    timeout: 120_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
});
