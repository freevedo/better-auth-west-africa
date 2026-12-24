import { defineConfig } from "@playwright/test";

const url = "http://localhost:3107";

export default defineConfig({
  // Not *.test.ts or *.spec.ts: the library's own `vitest run` would pick those up.
  testMatch: "*.e2e.ts",
  use: { baseURL: url, channel: "chrome" },
  webServer: {
    // Cleared here and not above: Playwright loads this file again in each worker.
    command: "rm -rf .e2e && mkdir .e2e && next dev --hostname localhost --port 3107 > .e2e/server.log 2>&1",
    env: { DATABASE_PATH: ".e2e/auth.sqlite" },
    url: `${url}/api/auth/ok`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
