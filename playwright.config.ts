import { defineConfig, devices } from '@playwright/test';

// E2E_PORT lets several working copies run their browser tests side by side, each against its
// own development server. Default 3000.
const port = process.env.E2E_PORT ?? '3000';
const appUrl = `http://localhost:${port}`;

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
  use: { baseURL: appUrl, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev',
    url: `${appUrl}/api/health`,
    env: { PORT: port, APP_URL: appUrl },
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
