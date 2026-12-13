import { expect, test } from "@playwright/test";
import { E2E } from "./support";

// 里程碑 11 PR A：「醫療」預設算醫藥及生育費 → 新記一筆自動算進；可以選家人；單筆改成「不算」就不算；用到的對象刪不掉
test("報稅標記：類別預設、記一筆算進、選家人、改成不算、對象刪除", async ({ page }) => {
  const suffix = Date.now().toString().slice(-6);
  const memo = `${E2E} 看醫生 ${suffix}`;
  const person = `${E2E}爸${suffix.slice(-3)}`;
  const escaped = (s: string) => s.replace(/[[\]]/g, "\\$&");

  // 類別頁：新帳本的「醫療」預設是醫藥及生育費
  await page.goto("/categories");
  await expect(page.getByText("報稅・醫藥及生育費").first()).toBeVisible();

  // 設定頁：新增一位家人
  await page.goto("/settings");
  const card = page.locator("#tax-people");
  await expect(card.getByText("本人", { exact: true })).toBeVisible();
  await card.getByLabel("名字").fill(person);
  await card.getByRole("button", { name: "新增", exact: true }).click();
  await expect(page.getByText(`已新增「${person}」`)).toBeVisible();
  await expect(card.getByText(person, { exact: true })).toBeVisible();

  // 記一筆醫療：自動算進醫藥及生育費，是誰的選家人
  await page.goto("/today");
  await page.getByRole("button", { name: "記一筆", exact: true }).first().click();
  const sheet = page.getByRole("dialog", { name: "記一筆" });
  await sheet.getByLabel("金額").fill("450");
  await sheet.getByRole("combobox", { name: "付款帳戶" }).click();
  await page.getByRole("option", { name: /^現金/ }).click();
  await sheet.getByRole("combobox", { name: "類別" }).click();
  await page.getByRole("option", { name: "醫療", exact: true }).click();
  await expect(sheet.getByText("這筆會算進「醫藥及生育費」")).toBeVisible();
  await sheet.getByRole("combobox", { name: "是誰的" }).click();
  await page.getByRole("option", { name: `${person}（家人）` }).click();
  await sheet.getByLabel("備註").fill(memo);
  await sheet.getByRole("button", { name: "儲存", exact: true }).click();
  await expect(page.getByText("已記一筆")).toBeVisible();
  await expect(sheet).toBeHidden();

  // 交易清單：有「報稅」標籤
  await page.goto("/transactions");
  await expect(page.getByRole("button", { name: /醫療 −\$450・報稅/ }).filter({ hasText: memo })).toBeVisible();

  // 用到的對象刪不掉
  await page.goto("/settings");
  await page.locator("#tax-people").getByRole("button", { name: `刪除「${person}」` }).click();
  await expect(page.getByText(`已經有交易算在「${person}」身上，不能刪除；可以改名`)).toBeVisible();

  // 編輯：讀回原本的設定，改成「不算」
  await page.goto("/transactions");
  await page.getByText(memo).click();
  const editSheet = page.getByRole("dialog", { name: "編輯交易" });
  await expect(editSheet.getByRole("combobox", { name: "是誰的" })).toContainText(person);
  await editSheet.getByRole("combobox", { name: "項目", exact: true }).click();
  await page.getByRole("option", { name: "不算", exact: true }).click();
  await expect(editSheet.getByText("這筆不算進報稅")).toBeVisible();
  await editSheet.getByRole("button", { name: "儲存", exact: true }).click();
  await expect(page.getByText("已更新交易")).toBeVisible();
  const row = page.getByRole("button", { name: new RegExp(`醫療 −\\$450$`) }).filter({ hasText: memo });
  await expect(row).toBeVisible();

  // 刪掉交易後，對象就刪得掉
  await page.getByText(memo).click();
  await page.getByRole("dialog", { name: "編輯交易" }).getByRole("button", { name: "刪除", exact: true }).click();
  await page.getByRole("dialog", { name: "刪除這筆交易？" }).getByRole("button", { name: "刪除", exact: true }).click();
  await expect(page.getByText("已刪除交易")).toBeVisible();
  await expect(page.getByText(new RegExp(escaped(memo)))).toHaveCount(0);

  await page.goto("/settings");
  await page.locator("#tax-people").getByRole("button", { name: `刪除「${person}」` }).click();
  await expect(page.getByText(`已刪除「${person}」`)).toBeVisible();
  await expect(page.locator("#tax-people").getByText(person, { exact: true })).toHaveCount(0);
});
