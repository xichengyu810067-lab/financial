import { expect, test } from "@playwright/test";

/** 瀏覽器用台北時間（playwright.config 的 timezoneId），這裡也用台北時間算月份，月初月底才不會差一個月 */
function taipeiMonth(delta: number): { key: string; monthNo: number } {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit" })
    .format(new Date())
    .split("-")
    .map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return { key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, monthNo: d.getUTCMonth() + 1 };
}

test("月底回顧卡：過去月份的月章節頁頂端有明信片，本月沒有", async ({ page }) => {
  const prev = taipeiMonth(-1);
  await page.goto(`/months/${prev.key}`);
  const card = page.getByRole("region", { name: `${prev.monthNo} 月回顧` });
  await expect(card).toBeVisible();
  await expect(card).toContainText("親愛的自己");
  await expect(card).toContainText(/這個月/);
  await expect(card).toContainText(/的你$/);

  await page.goto("/month");
  await expect(page.getByRole("region", { name: "這個月還能花" })).toBeVisible();
  await expect(page.getByRole("region", { name: /月回顧$/ })).toHaveCount(0);
});
