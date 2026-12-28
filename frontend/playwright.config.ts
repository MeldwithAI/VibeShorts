import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  timeout: 90000,
  expect: { timeout: 20000 },
  fullyParallel: false,
  workers: 1,
  outputDir: "../.cache/browser-results",
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
    channel: process.env.VIBESHORTS_BROWSER_CHANNEL || "chrome",
  },
  webServer: [
    {
      command: "npm run build && PORT=3100 node scripts/serve-static.mjs",
      url: "http://127.0.0.1:3100",
      timeout: 120000,
      reuseExistingServer: false,
    },
  ],
});
