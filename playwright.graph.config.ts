import { defineConfig } from "@playwright/test";

/**
 * Graph browser checks. The spec starts scripts/serve-export.mjs against the
 * already-built static export in out/ on a free loopback port, so this config
 * selects only graph.spec.ts and keeps its own report and screenshots.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: /graph\.spec\.ts/,
  outputDir: "./output/graph-e2e",
  reporter: [
    ["line"],
    ["json", { outputFile: "output/graph-e2e/report.json" }],
  ],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:52731",
    browserName: "chromium",
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
});
