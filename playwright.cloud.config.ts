import { defineConfig, devices } from "@playwright/test";

/**
 * Class accounts end to end, against the local Firebase emulators. Run with `npm run test:e2e:cloud` after
 * `npm run build:e2e-cloud`: the script starts the emulators first and stops them afterwards.
 *
 * The site is the emulator build (NEXT_PUBLIC_FIREBASE_EMULATORS=1), served on a port of its own. Locally, build it
 * into a folder of its own too (NEXT_DIST_DIR=.next-cloud for both commands), so the regular build stays as it is.
 */
const PORT = Number(process.env.E2E_CLOUD_PORT || 3100);

export default defineConfig({
  testDir: "e2e-cloud",
  timeout: 120_000,
  expect: { timeout: 20_000 },
  // One at a time: every test starts by clearing the emulators, which all the tests share.
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  reporter: "list",
  use: {
    // 127.0.0.1, never localhost: the emulators don't listen on ::1 everywhere.
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {},
  },
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `http://127.0.0.1:${PORT}`,
    // The same settings as the build, so the server's pages and the browser agree that accounts are on. The empty
    // Firebase settings beat any real ones in .env.local, which the server would read: here, only the demo project
    // the emulators start with is right (config.ts fills it in).
    env: {
      NEXT_PUBLIC_FIREBASE_EMULATORS: "1",
      NEXT_PUBLIC_FIREBASE_API_KEY: "",
      NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "",
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: "",
      NEXT_PUBLIC_FIREBASE_APP_ID: "",
      NEXT_DIST_DIR: process.env.NEXT_DIST_DIR || ".next",
    },
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
