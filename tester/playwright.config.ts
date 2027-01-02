import { defineConfig } from '@playwright/test';

/**
 * calm:  each test has its own incident, so they run side by side.
 * storm: breaks the shared simulator or network for everyone, so strictly one at a time.
 * run.mjs starts them one after the other.
 */
export default defineConfig({
  testDir: 'tests',
  outputDir: 'test-results',
  timeout: 75_000,
  expect: { timeout: 8_000 },
  // A problem is reported only if it happens again in a brand new incident.
  retries: 1,
  forbidOnly: true,
  reporter: [['list'], ['./lib/reporter.ts']],
  use: {
    channel: 'chrome',
    baseURL: process.env.APP_URL ?? 'http://localhost:4010',
    actionTimeout: 8_000,
    trace: 'off',
    launchOptions: {
      args: [
        '--autoplay-policy=no-user-gesture-required',
        // A screen recorder can hold the graphics chip's video unit. Chrome then hangs for 10 s on any video call.
        '--disable-accelerated-video-decode',
        '--disable-accelerated-video-encode',
      ],
    },
  },
  projects: [
    { name: 'calm', testDir: 'tests/calm', fullyParallel: true },
    { name: 'storm', testDir: 'tests/storm', workers: 1 },
    { name: 'generated', testDir: 'tests/generated' },
  ],
});
