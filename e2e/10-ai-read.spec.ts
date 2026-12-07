import { expect, test, type Page } from "@playwright/test";

/**
 * 讀截圖（里程碑 9 PR B）：CI 用假結果模式（AI_READ_FAKE=1），不呼叫 Anthropic。
 * 假結果見 src/lib/ai/read-fake.ts：第 1 張發票列表 3 筆、第 2 張刷卡紀錄 3 筆（早餐店跟第 1 張重疊、含一筆退款）、第 3 張讀不出來。
 * 測試帳號要在 AI_READ_ALLOWED_USER_IDS 裡（CI 的 e2e 工作有設）。
 */

const SHOTS = process.env.E2E_SCREENSHOTS;

// 1×1 的 PNG：假結果模式不看內容，只要瀏覽器解得開、縮圖轉 JPEG 成功
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");
const files = [1, 2, 3].map((n) => ({ name: `截圖${n}.png`, mimeType: "image/png", buffer: PNG }));

const FAMILY = "12/01 [E2E]全家便利商店 $85";
const BENTO = "12/02 [E2E]測試便當店 $120";
const BREAKFAST = "12/03 [E2E]測試早餐店 $45";
const STORE = "12/04 [E2E]測試百貨 $1,280";
const REFUND = "12/05 [E2E]測試百貨 $300";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

async function readThree(page: Page) {
  await page.getByLabel("從相簿選截圖").setInputFiles(files);
  await expect(page.getByRole("list", { name: "選好的截圖" }).getByRole("img")).toHaveCount(3);
  await page.getByRole("button", { name: "開始讀取（3 張）" }).click();
  const progress = page.getByRole("region", { name: "讀取進度" });
  await expect(progress.getByRole("listitem").nth(0)).toContainText("發票列表・讀到 3 筆");
  await expect(progress.getByRole("listitem").nth(1)).toContainText("刷卡紀錄・讀到 3 筆");
  await expect(progress.getByRole("listitem").nth(2)).toContainText("測試用：這張讀不出交易");
  // 兩張重疊的早餐店合併成一筆：3 + 3 - 1
  await expect(page.getByRole("heading", { name: "讀到 5 筆" })).toBeVisible();
}

const box = (page: Page, label: string) => page.getByRole("checkbox", { name: `選取 ${label}` });
const row = (page: Page, label: string) => page.getByRole("listitem").filter({ has: box(page, label) });

test("讀 3 張截圖 → 取消一筆、改店名 → 放進待確認匣並確認 → 同一批再讀全部標成重複", async ({ page }) => {
  const toasts = page.getByRole("region", { name: /Notifications/ });

  await page.goto("/inbox");
  await page.getByRole("link", { name: "讀截圖" }).click();
  await expect(page).toHaveURL(/\/inbox\/read$/);

  // 第一次使用：說明截圖送去哪裡、保留多久
  await expect(page.getByText("第一次使用前請看一下")).toBeVisible();
  await expect(page.getByText(/30 天內刪除/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/ai-read-consent.png`, fullPage: true });
  await page.getByRole("button", { name: "知道了，開始讀截圖" }).click();

  await readThree(page);

  // 預設：支出都勾、退款不能勾
  for (const label of [FAMILY, BENTO, BREAKFAST, STORE]) await expect(box(page, label)).toBeChecked();
  await expect(box(page, REFUND)).toBeDisabled();
  await expect(row(page, REFUND)).toContainText("退款");
  await expect(row(page, FAMILY)).toContainText("發票 ZZ90000001");
  await row(page, FAMILY).getByText("品項 1 項").click();
  await expect(row(page, FAMILY)).toContainText("拿鐵");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/ai-read-review.png`, fullPage: true });

  // 取消百貨那筆、改便當店的店名；金額改錯時不能送出
  await box(page, STORE).uncheck();
  await page.getByLabel(`${BENTO} 的店名`).fill("[E2E]便當店（改）");
  await page.getByLabel(`${BREAKFAST} 的金額`).fill("0");
  await expect(row(page, BREAKFAST)).toContainText("金額要大於 0");
  await expect(page.getByRole("button", { name: "放進待確認匣（3 筆）" })).toBeDisabled();
  await page.getByLabel(`${BREAKFAST} 的金額`).fill("45");
  await page.getByRole("button", { name: "放進待確認匣（3 筆）" }).click();
  await expect(toasts.getByText("已放進待確認匣 3 筆")).toBeVisible();
  await expect(page).toHaveURL(/\/inbox$/);

  const familyRow = page.getByRole("listitem").filter({ hasText: "ZZ90000001" });
  await expect(familyRow).toContainText("截圖讀取");
  await expect(familyRow).toContainText("−$85");
  await expect(page.getByRole("listitem").filter({ hasText: "ZZ90000002" })).toContainText("[E2E]便當店（改）");
  await expect(page.getByRole("listitem").filter({ hasText: "[E2E]測試早餐店" })).toContainText("−$45");
  await expect(page.getByRole("listitem").filter({ hasText: "[E2E]測試百貨" })).toHaveCount(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/ai-read-inbox.png`, fullPage: true });

  // 確認一筆入帳（跟其他來源一樣的流程）
  await familyRow.getByRole("button", { name: "確認「[E2E]全家便利商店」" }).click();
  const confirm = page.getByRole("dialog", { name: "確認「[E2E]全家便利商店」" });
  await confirm.getByRole("combobox", { name: "付款帳戶" }).click();
  await page.getByRole("option", { name: /^現金/ }).click();
  await confirm.getByRole("combobox", { name: "類別" }).click();
  await page.getByRole("option", { name: "交通", exact: true }).click();
  await confirm.getByRole("button", { name: "確認入帳" }).click();
  await expect(toasts.getByText("已入帳")).toBeVisible();
  await expect(familyRow).toHaveCount(0);

  // 同一批再讀一次：說明不再出現；放進去過的都標成重複，沒放的百貨照常勾
  await page.goto("/inbox/read");
  await expect(page.getByLabel("從相簿選截圖")).toBeAttached();
  await expect(page.getByText("第一次使用前請看一下")).toHaveCount(0);
  await readThree(page);
  await expect(box(page, FAMILY)).toBeDisabled();
  await expect(row(page, FAMILY)).toContainText("已在待確認匣");
  await expect(box(page, BENTO)).toBeDisabled();
  await expect(row(page, BENTO)).toContainText("已在待確認匣");
  await expect(box(page, BREAKFAST)).not.toBeChecked();
  await expect(box(page, BREAKFAST)).toBeEnabled();
  await expect(row(page, BREAKFAST)).toContainText("可能重複");
  await expect(box(page, STORE)).toBeChecked();
  await expect(page.getByRole("button", { name: "放進待確認匣（1 筆）" })).toBeEnabled();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/ai-read-duplicates.png`, fullPage: true });

  // 設定頁的用量卡：假結果不算錢
  await page.goto("/settings");
  await expect(page.getByText(/^本月 \d+ 張，約 US\$0\.00$/)).toBeVisible();
});
