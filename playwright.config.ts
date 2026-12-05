import { loadEnvConfig } from "@next/env";
import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright E2E（里程碑 6 PR D）
 *
 * 在 CI 連 `supabase start` 起的本機 Supabase（資料由 supabase/seed.sql 建立），每個 PR 都跑。
 * 預設拒絕連遠端資料庫（見 e2e/support.ts）；帳號用 DEV_TEST_EMAIL／DEV_TEST_PASSWORD。
 * 測試建立的資料一律以 `[E2E]` 開頭，setup 先清一次殘留、teardown 跑完再清。
 */
loadEnvConfig(process.cwd());

const PORT = Number(process.env.E2E_PORT ?? 3000);
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  // 同一個測試帳號，平行跑會互相干擾（例如本月額度、總覽數字）
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // CI 用 next dev，第一次開每一頁要編譯，給久一點；不重試，偶發失敗要看得到
  timeout: process.env.CI ? 120_000 : 60_000,
  expect: { timeout: process.env.CI ? 30_000 : 15_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  outputDir: "test-results",
  use: {
    baseURL,
    locale: "zh-TW",
    timezoneId: "Asia/Taipei",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "setup", testMatch: /global\.setup\.ts/, teardown: "teardown" },
    { name: "teardown", testMatch: /global\.teardown\.ts/ },
    {
      name: "chromium",
      testMatch: /.*\.spec\.ts/,
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"], storageState: "e2e/.auth/user.json" },
    },
  ],
  webServer: {
    command: `node scripts/copy-zxing-wasm.mjs && npx next dev --port ${PORT}`,
    url: baseURL,
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
