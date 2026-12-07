import { expect, test } from "@playwright/test";

// 里程碑 8 PR D：今天這一頁對 Supabase 發幾個請求（打開時、資料都出來之後）
// 要排在 99-auth 前面：那邊登出會讓共用的登入狀態失效
test("今天這一頁的 Supabase 請求數", async ({ page }, testInfo) => {
  const supabase = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin;
  const requests: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.origin === supabase) requests.push(`${req.method()} ${url.pathname}`);
  });

  await page.goto("/today");
  await expect(page.getByRole("heading", { name: "今天的交易" })).toBeVisible();
  await page.waitForLoadState("networkidle");

  const summary = [...requests.reduce((m, r) => m.set(r, (m.get(r) ?? 0) + 1), new Map<string, number>())]
    .sort()
    .map(([r, n]) => `${n}× ${r}`)
    .join("\n");
  console.log(`今天這一頁：${requests.length} 個 Supabase 請求\n${summary}`);
  await testInfo.attach("requests", { body: summary, contentType: "text/plain" });
});
