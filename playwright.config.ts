import { defineConfig, devices } from '@playwright/test';

// Runs against the silent test stack in the my-mdp repo: e2e/compose.yml.
export default defineConfig({
  testDir: 'e2e',
  // Every test drives the same player.
  workers: 1,
  timeout: 20_000,
  use: {
    baseURL: process.env.HOMEJUKE_E2E_URL ?? 'http://127.0.0.1:18085',
    ...devices['Desktop Chrome'],
    storageState: 'test-results/session.json',
    screenshot: 'only-on-failure',
  },
  globalSetup: './e2e/log-in.ts',
});
