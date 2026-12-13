import { expect, test } from "@playwright/test";

/**
 * 年度回顧（里程碑 12）：2027 年起才有，所以在 2028 年以前，CI 只能驗「2026 年不出」與設定頁調順序。
 * 翻頁內容由 year-review-model 的單元測試與人工驗收（模擬日期）涵蓋，見 docs/milestone-12.md。
 */
test("年度回顧：報表頁選 2026 年時沒有年度回顧", async ({ page }) => {
  await page.goto("/reports?tab=income&preset=year&from=2026-01-01&to=2026-12-31");
  await expect(page.getByRole("tab", { name: "損益表" })).toBeVisible();
  await expect(page).toHaveURL(/preset=year/);
  await expect(page.getByRole("region", { name: /年度回顧$/ })).toHaveCount(0);
});

test("年度回顧：設定頁調順序會存在帳號，重新整理後還在，也能恢復預設", async ({ page }) => {
  await page.goto("/settings");
  const card = page.locator("#year-review");
  await expect(card.getByText(/打開時先看到：\s*親愛的自己/)).toBeVisible();
  await expect(card.getByRole("button", { name: "把「親愛的自己」往上移" })).toBeDisabled();
  await expect(card.getByRole("button", { name: "把「12 個月的相簿」往下移" })).toBeDisabled();

  // 相簿往上四次，變成第一張（每按一下就存）
  const up = card.getByRole("button", { name: "把「12 個月的相簿」往上移" });
  for (let place = 4; place >= 1; place--) {
    await up.click();
    await expect(card.getByRole("status")).toHaveText(`「12 個月的相簿」現在是第 ${place} 張・已儲存`);
  }
  await expect(card.getByText(/打開時先看到：\s*12 個月的相簿/)).toBeVisible();
  await expect(up).toBeDisabled();
  await expect(card.getByRole("listitem").first()).toContainText("12 個月的相簿");

  await page.reload();
  await expect(card.getByText(/打開時先看到：\s*12 個月的相簿/)).toBeVisible();
  await expect(card.getByRole("listitem").first()).toContainText("12 個月的相簿");

  await card.getByRole("button", { name: "恢復預設順序" }).click();
  await expect(card.getByRole("status")).toHaveText("已恢復預設順序・已儲存");
  await expect(card.getByText(/打開時先看到：\s*親愛的自己/)).toBeVisible();
  await expect(card.getByRole("button", { name: "恢復預設順序" })).toBeDisabled();
  await page.reload();
  await expect(card.getByText(/打開時先看到：\s*親愛的自己/)).toBeVisible();
});
