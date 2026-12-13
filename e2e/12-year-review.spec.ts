import { expect, test } from "@playwright/test";

/**
 * 年度回顧（里程碑 12）：2027 年起才有，所以在 2028 年以前，CI 只能驗「2026 年不出」。
 * 翻頁內容由 year-review-model 的單元測試與人工驗收（模擬日期）涵蓋，見 docs/milestone-12.md。
 */
test("年度回顧：報表頁選 2026 年時沒有年度回顧", async ({ page }) => {
  await page.goto("/reports?tab=income&preset=year&from=2026-01-01&to=2026-12-31");
  await expect(page.getByRole("tab", { name: "損益表" })).toBeVisible();
  await expect(page).toHaveURL(/preset=year/);
  await expect(page.getByRole("region", { name: /年度回顧$/ })).toHaveCount(0);
});
