import { expect, test, type Page } from "@playwright/test";
import { E2E, testClient } from "./support";

const pad = (n: number) => String(n).padStart(2, "0");
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** 用 API 建一筆醫療支出（「醫療」預設算醫藥及生育費），回傳 id 與測試用的連線 */
async function seedMedical(date: string, memo: string) {
  const { supabase, ledgerId } = await testClient();
  const { data: accounts, error } = await supabase.from("accounts").select("id, name, type, subtype, parent_id").eq("ledger_id", ledgerId);
  if (error || !accounts) throw new Error(`讀不到帳戶：${error?.message}`);
  const cash = accounts.find((a) => a.type === "asset" && a.subtype === "cash")?.id;
  const medical = accounts.find((a) => a.type === "expense" && !a.parent_id && a.name === "醫療")?.id;
  if (!cash || !medical) throw new Error("測試帳本沒有「現金」或「醫療」");
  const { data: id, error: saveError } = await supabase.rpc("save_entry", {
    p_entry: { id: null, ledger_id: ledgerId, kind: "expense", entry_date: date, amount: 320, from_account_id: cash, to_account_id: null, category_id: medical, memo },
    p_lines: [
      { account_id: medical, debit: 320, credit: 0 },
      { account_id: cash, debit: 0, credit: 320 },
    ],
  });
  if (saveError || !id) throw new Error(`記帳失敗：${saveError?.message}`);
  const entryId = id as string;
  const files = async () => {
    const { data, error: listError } = await supabase.storage.from("receipts").list(`${ledgerId}/${entryId}`);
    if (listError) throw new Error(`列照片失敗：${listError.message}`);
    return (data ?? []).map((f) => f.name);
  };
  const taxRow = async () => {
    const { data } = await supabase.from("entry_tax").select("receipt_path").eq("entry_id", entryId).maybeSingle();
    return data;
  };
  return { supabase, ledgerId, entryId, files, taxRow };
}

/** 一張「收據照片」：把畫面截成 JPEG，尺寸像手機照片 */
async function photo(page: Page, color: string): Promise<Buffer> {
  const shot = await page.context().newPage();
  await shot.setViewportSize({ width: 900, height: 1200 });
  await shot.setContent(`<body style="margin:0;background:${color};font:64px sans-serif"><p style="padding:80px">收據 ${color}</p></body>`);
  const buffer = await shot.screenshot({ type: "jpeg", quality: 80 });
  await shot.close();
  return buffer;
}

// 里程碑 11 PR C：收據照片。從報稅分頁打開一筆 → 放照片 → 存檔後分頁標「有收據照片」、
// 再打開看得到（簽名網址載得出來）→ 換一張（舊檔刪掉）→ 刪掉照片 → 再放一張後刪交易，照片檔一起刪
test("收據照片：放、看、換、刪；刪交易時照片檔一起刪", async ({ page }) => {
  const suffix = Date.now().toString().slice(-6);
  const today = localToday();
  const memo = `${E2E} 牙醫 ${suffix}`;
  const seed = await seedMedical(today, memo);
  const toasts = page.getByRole("region", { name: /Notifications/ });
  const first = await photo(page, "#f4e1c1");
  const second = await photo(page, "#c1e1f4");

  const line = page.getByRole("button", { name: new RegExp(memo.replace(/[[\]]/g, "\\$&")) });
  const sheet = page.getByRole("dialog", { name: "編輯交易" });
  const receipt = sheet.getByRole("group", { name: "收據照片" });
  const openSheet = async () => {
    await line.click();
    await expect(receipt).toBeVisible();
  };
  const save = async () => {
    await sheet.getByRole("button", { name: "儲存", exact: true }).click();
    await expect(toasts.getByText("已更新交易").last()).toBeVisible();
    await expect(sheet).toBeHidden();
  };

  await page.goto(`/reports?tab=tax&year=${today.slice(0, 4)}`);
  await openSheet();
  await expect(receipt.getByRole("button", { name: "拍照或選照片" })).toBeVisible();
  await receipt.getByLabel("選收據照片").setInputFiles({ name: "receipt.jpg", mimeType: "image/jpeg", buffer: first });
  await expect(receipt.locator('img[alt="收據照片"]')).toBeVisible();
  await expect(receipt.getByText(/按儲存後才會放上去/)).toBeVisible();
  await save();
  await expect.poll(seed.files).toHaveLength(1);
  const [firstName] = await seed.files();

  // 報稅分頁標出有收據；再打開時照片從私人 bucket 的簽名網址載得出來，也能看大圖
  await expect(page.getByRole("button", { name: new RegExp(`${memo.replace(/[[\]]/g, "\\$&")}.*有收據照片`) })).toBeVisible();
  await openSheet();
  const thumb = receipt.locator('img[alt="收據照片"]');
  await expect(thumb).toBeVisible();
  await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(receipt.getByText(/照片會留到 \d+ 年 5 月 31 日/)).toBeVisible();
  await receipt.getByRole("button", { name: "看收據照片大圖" }).click();
  const viewer = page.getByRole("dialog", { name: "收據照片" });
  await expect(viewer.locator('img[alt="收據照片大圖"]')).toBeVisible();
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toBeHidden();

  // 換一張：新檔放上去、舊檔刪掉
  await receipt.getByLabel("選收據照片").setInputFiles({ name: "receipt2.jpg", mimeType: "image/jpeg", buffer: second });
  await save();
  await expect.poll(seed.files).toHaveLength(1);
  await expect.poll(async () => (await seed.files())[0]).not.toBe(firstName);

  // 刪掉照片：跟類別又是本人，那一列整列刪掉，檔案也刪掉
  await openSheet();
  await receipt.getByRole("button", { name: "刪掉照片" }).click();
  await expect(receipt.getByText("照片會在儲存後刪掉。")).toBeVisible();
  await save();
  await expect.poll(seed.files).toHaveLength(0);
  expect(await seed.taxRow()).toBeNull();

  // 再放一張，然後刪交易：照片檔一起刪
  await openSheet();
  await receipt.getByLabel("選收據照片").setInputFiles({ name: "receipt3.jpg", mimeType: "image/jpeg", buffer: first });
  await save();
  await expect.poll(seed.files).toHaveLength(1);
  await openSheet();
  await sheet.getByRole("button", { name: "刪除", exact: true }).click();
  await page.getByRole("dialog", { name: "刪除這筆交易？" }).getByRole("button", { name: "刪除", exact: true }).click();
  await expect(toasts.getByText("已刪除交易").last()).toBeVisible();
  await expect.poll(seed.files).toHaveLength(0);
  await expect
    .poll(async () => (await seed.supabase.from("receipt_trash").select("path").eq("ledger_id", seed.ledgerId)).data?.length)
    .toBe(0);
  await seed.supabase.auth.signOut({ scope: "local" });
});

// 到期刪除：Y 年的收據留到 Y+6 年 5 月 31 日。7 年前那筆的照片，打開平台時（每天最多一次）被刪掉
test("收據照片到期：7 年前那筆的照片，打開平台後被刪掉", async ({ page }) => {
  const suffix = Date.now().toString().slice(-6);
  const oldDate = `${Number(localToday().slice(0, 4)) - 7}-03-01`;
  const seed = await seedMedical(oldDate, `${E2E} 舊收據 ${suffix}`);
  const path = `${seed.ledgerId}/${seed.entryId}/${crypto.randomUUID()}.jpg`;
  const upload = await seed.supabase.storage.from("receipts").upload(path, await photo(page, "#ddd"), { contentType: "image/jpeg" });
  if (upload.error) throw new Error(`上傳失敗：${upload.error.message}`);
  const { error } = await seed.supabase.from("entry_tax").insert({ entry_id: seed.entryId, ledger_id: seed.ledgerId, receipt_path: path });
  if (error) throw new Error(`設定照片失敗：${error.message}`);
  expect(await seed.files()).toHaveLength(1);

  // 今天可能已經檢查過了：清掉紀錄再打開
  await page.goto("/today");
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) if (key.startsWith("financial:receipts-checked:")) localStorage.removeItem(key);
  });
  await page.reload();
  await expect.poll(seed.files).toHaveLength(0);
  expect(await seed.taxRow()).toBeNull();
  await seed.supabase.auth.signOut({ scope: "local" });
});
