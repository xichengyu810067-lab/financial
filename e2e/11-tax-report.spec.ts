import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { E2E, testClient } from "./support";

const pad = (n: number) => String(n).padStart(2, "0");
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// 里程碑 11 PR B：報表頁「報稅」分頁。資料用 API 先建好（醫療一筆本人的、保險一筆家人的 2.5 萬），
// 驗分組、保險每人 2.4 萬的上限提示、點一筆開編輯、下載的 CSV 有 BOM 而且中文正常
test("報稅分頁：依項目與人分組、保險上限提示、點開編輯、下載 CSV", async ({ page }) => {
  const suffix = Date.now().toString().slice(-6);
  const today = localToday();
  const year = today.slice(0, 4);
  const person = `${E2E}媽${suffix.slice(-3)}`;
  const visitMemo = `${E2E} 看診 ${suffix}`;
  const insuranceMemo = `${E2E} 媽媽保險 ${suffix}`;

  const { supabase, ledgerId } = await testClient();
  const { data: accounts, error } = await supabase.from("accounts").select("id, name, type, subtype, parent_id").eq("ledger_id", ledgerId);
  if (error || !accounts) throw new Error(`讀不到帳戶：${error?.message}`);
  type Row = (typeof accounts)[number];
  const find = (pick: (a: Row) => boolean, label: string) => {
    const found = accounts.find(pick);
    if (!found) throw new Error(`測試帳本沒有「${label}」`);
    return found.id;
  };
  const cash = find((a) => a.type === "asset" && a.subtype === "cash", "現金");
  const medical = find((a) => a.type === "expense" && !a.parent_id && a.name === "醫療", "醫療");
  const insurance = find((a) => a.type === "expense" && !a.parent_id && a.name === "保險", "保險");

  const { data: added, error: personError } = await supabase
    .from("tax_people")
    .insert({ ledger_id: ledgerId, name: person, relation: "family", sort_order: 99 })
    .select("id")
    .single();
  if (personError || !added) throw new Error(`新增報稅對象失敗：${personError?.message}`);

  const expense = async (category: string, amount: number, memo: string) => {
    const { data: id, error: saveError } = await supabase.rpc("save_entry", {
      p_entry: { id: null, ledger_id: ledgerId, kind: "expense", entry_date: today, amount, from_account_id: cash, to_account_id: null, category_id: category, memo },
      p_lines: [
        { account_id: category, debit: amount, credit: 0 },
        { account_id: cash, debit: 0, credit: amount },
      ],
    });
    if (saveError || !id) throw new Error(`記帳失敗：${saveError?.message}`);
    return id as string;
  };
  await expense(medical, 450, visitMemo);
  const insuranceId = await expense(insurance, 25000, insuranceMemo);
  const { error: taxError } = await supabase.from("entry_tax").insert({ entry_id: insuranceId, ledger_id: ledgerId, kind: null, person_id: added.id });
  if (taxError) throw new Error(`設定報稅對象失敗：${taxError.message}`);
  // 只登出這個 API 連線；預設的 global 會撤銷這個帳號所有登入，瀏覽器也會被登出，後面的測試全被導回登入頁
  await supabase.auth.signOut({ scope: "local" });

  await page.goto(`/reports?tab=tax&year=${year}`);
  await expect(page.getByRole("tab", { name: "報稅" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: `${year} 年的帳` })).toBeVisible();
  await expect(page.getByRole("heading", { name: "划不划算" })).toBeVisible();

  // 醫藥費底下有本人那一筆；保險在家人底下，超過 2.4 萬有提示
  const medicalGroup = page.getByRole("region", { name: "醫藥及生育費" });
  await expect(medicalGroup.getByRole("button", { name: new RegExp(`${visitMemo.replace(/[[\]]/g, "\\$&")} \\$450`) })).toBeVisible();
  const insuranceGroup = page.getByRole("region", { name: "人身保險費" });
  await expect(insuranceGroup.getByText(`${person}的保險費 $25,000，只能算 $24,000`)).toBeVisible();
  await expect(insuranceGroup.getByText(`${person}（家人）`)).toBeVisible();

  // 點一筆開記帳面板
  await insuranceGroup.getByRole("button", { name: new RegExp(insuranceMemo.replace(/[[\]]/g, "\\$&")) }).click();
  const sheet = page.getByRole("dialog", { name: "編輯交易" });
  await expect(sheet.getByRole("combobox", { name: "是誰的" })).toContainText(person);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  // 下載 CSV：UTF-8 BOM，中文與這兩筆都在
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "下載 CSV" }).click()]);
  expect(download.suggestedFilename()).toBe(`報稅清單-${year}.csv`);
  const bytes = await readFile((await download.path())!);
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const csv = bytes.toString("utf8");
  expect(csv).toContain(`醫藥及生育費,本人,${today},醫療,${visitMemo},450,\r\n`);
  expect(csv).toContain(`人身保險費,${person},${today},保險,${insuranceMemo},25000,\r\n`);
});
