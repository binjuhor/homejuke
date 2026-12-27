import { defineConfig, devices } from '@playwright/test';
import { account, sessionOf } from './e2e/log-in';

// Runs against the silent test stack in the my-mdp repo: e2e/compose.yml.
export default defineConfig({
  testDir: 'e2e',
  outputDir: `${process.env.HOMEJUKE_E2E_OUTPUT ?? 'test-results'}/failures`,
  // Every test drives the same player. The stack can run several times, each with its own --shard.
  workers: 1,
  timeout: 20_000,
  use: {
    baseURL: process.env.HOMEJUKE_E2E_URL ?? 'http://127.0.0.1:18085',
    ...devices['Desktop Chrome'],
    storageState: sessionOf(account),
    screenshot: 'only-on-failure',
  },
  globalSetup: './e2e/log-in.ts',
});
