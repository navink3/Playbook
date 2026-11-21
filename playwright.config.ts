import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  // The development server compiles each screen on its first visit, which can take many seconds.
  timeout: 90_000,
  fullyParallel: false,
  // One test at a time: the development server rebuilds and reloads open pages when another test
  // opens a screen for the first time, which breaks a test in the middle of a step.
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: process.env.APP_URL ?? 'http://localhost:3000', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:3000/api/health',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
